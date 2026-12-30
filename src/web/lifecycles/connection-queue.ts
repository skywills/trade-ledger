import {
  applyRecommended,
  type BatchIO,
  type ConnectionData,
  type ConnectionSection,
  connectionSections,
} from "./connection-batch.js";
import { type PositionGroup, positionGroups } from "./connection-guidance.js";
import { type ConnectionGroup, connectionGroups } from "./connections.js";

/** Connections revealed per "show more" step. */
export const CONNECTION_STEP = 10;
export const CONNECTIONS_ANCHOR = "connections";

/** "1 connection", "2 connections". Accepts exact decimal strings. */
export function plural(
  count: number | string,
  singular: string,
  pluralForm = `${singular}s`,
): string {
  return `${count} ${Math.abs(Number(count)) === 1 ? singular : pluralForm}`;
}

/** How many connections await review, without ordering or grouping them. */
export function pendingConnectionCount(data: ConnectionData): number {
  const projection = data.lifecycles;
  if (!projection) return 0;
  return connectionGroups(
    projection.suggestions,
    projection.members,
    data.connectionExecutions,
  ).length;
}

export interface QueueSummary {
  total: number;
  /** Distinct lifecycles touched by the pending connections. */
  affected: number;
  underlyings: { key: string; label: string; count: number }[];
}

export function queueSummary(sections: ConnectionSection[]): QueueSummary {
  const groups = sections.flatMap((s) => s.groups);
  const repeated = (underlying: string) =>
    sections.filter((s) => s.underlying === underlying).length > 1;
  return {
    total: groups.length,
    affected: new Set(groups.flatMap((g) => g.affectedIds)).size,
    underlyings: sections.map((s) => ({
      key: s.key,
      label: repeated(s.underlying)
        ? `${s.underlying} (${s.account})`
        : s.underlying,
      count: s.groups.length,
    })),
  };
}

export interface QueueStep {
  visible: { section: ConnectionSection; groups: ConnectionGroup[] }[];
  remaining: number;
}

/**
 * The first `limit` connections, oldest first within each underlying. A focus
 * narrows the queue to one underlying; a focus that no longer exists (its
 * connections were resolved) shows everything again.
 */
export function stepSections(
  sections: ConnectionSection[],
  focus: string | null,
  limit: number,
): QueueStep {
  const focused = sections.filter((s) => s.key === focus);
  const scope = focused.length ? focused : sections;
  const total = scope.reduce((sum, s) => sum + s.groups.length, 0);
  const visible: QueueStep["visible"] = [];
  let left = Math.max(0, limit);
  for (const section of scope) {
    if (left <= 0) break;
    const groups = section.groups.slice(0, left);
    visible.push({ section, groups });
    left -= groups.length;
  }
  return { visible, remaining: total - (Math.max(0, limit) - left) };
}

/** Element id for one underlying's reviews, usable as a URL fragment. */
export function sectionAnchor(section: ConnectionSection): string {
  return [
    CONNECTIONS_ANCHOR,
    section.underlying,
    section.account,
    section.currency,
  ]
    .map(encodeURIComponent)
    .join("-");
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * `#connections` opens the queue; `#connections-XYZ` (or a section's own
 * anchor) opens it on that underlying. Any other fragment is not ours.
 */
export function focusFromHash(
  hash: string,
  sections: ConnectionSection[],
): { key: string | null } | null {
  const id = hash.replace(/^#/, "");
  if (id !== CONNECTIONS_ANCHOR && !id.startsWith(`${CONNECTIONS_ANCHOR}-`))
    return null;
  const underlying = decoded(id.slice(CONNECTIONS_ANCHOR.length + 1));
  const match =
    sections.find((s) => sectionAnchor(s) === id) ??
    sections.find((s) => s.underlying === underlying);
  return { key: match?.key ?? null };
}

export interface Recommended {
  /** Positions whose recommendation can be applied now. */
  ready: PositionGroup[];
  /** Connections that still need an individual decision. */
  waiting: number;
}

export function recommendedPositions(
  sections: ConnectionSection[],
  data: ConnectionData,
): Recommended {
  const positions = sections.flatMap((s) => positionGroups(s, data));
  const size = (p: PositionGroup) =>
    p.applicable.connect.length + p.applicable.separate.length;
  const ready = positions.filter(
    (p) => p.lifecycleId !== null && !p.blockedBy && size(p) > 0,
  );
  const total = sections.reduce((sum, s) => sum + s.groups.length, 0);
  return {
    ready,
    waiting: total - ready.reduce((sum, p) => sum + size(p), 0),
  };
}

export interface RecommendedTotals {
  connect: number;
  separate: number;
  underlyings: number;
  lifecycles: number;
}

export function recommendedTotals(
  positions: PositionGroup[],
): RecommendedTotals {
  const groups = positions.flatMap((p) => [
    ...p.applicable.connect,
    ...p.applicable.separate,
  ]);
  return {
    connect: positions.reduce((n, p) => n + p.applicable.connect.length, 0),
    separate: positions.reduce((n, p) => n + p.applicable.separate.length, 0),
    underlyings: new Set(groups.map((g) => g.underlying)).size,
    lifecycles: new Set(groups.flatMap((g) => g.affectedIds)).size,
  };
}

export function positionUnderlying(position: PositionGroup): string {
  return position.groups[0]?.underlying ?? "";
}

const keys = (groups: ConnectionGroup[]) => groups.map((g) => g.key).join("\n");

/** The confirmed position as it stands in `data`, or null if it changed. */
function unchangedPosition(
  data: ConnectionData,
  confirmed: PositionGroup,
): PositionGroup | null {
  const current = connectionSections(data)
    .flatMap((s) => positionGroups(s, data))
    .find(
      (p) =>
        p.lifecycleId === confirmed.lifecycleId &&
        positionUnderlying(p) === positionUnderlying(confirmed),
    );
  if (!current || current.blockedBy) return null;
  const same =
    keys(current.applicable.connect) === keys(confirmed.applicable.connect) &&
    keys(current.applicable.separate) === keys(confirmed.applicable.separate);
  return same ? current : null;
}

/**
 * Apply every confirmed position through the per-position flow, one at a time,
 * each on the journal state the previous one left. Only what was confirmed is
 * saved: if an earlier step changes a later recommendation, stop there.
 */
export async function applyAllRecommended(
  data: ConnectionData,
  positions: PositionGroup[],
  io?: BatchIO,
  onProgress: (message: string) => void = () => {},
  signal?: AbortSignal,
  applyOne: typeof applyRecommended = applyRecommended,
): Promise<void> {
  let current = data;
  for (const [index, confirmed] of positions.entries()) {
    signal?.throwIfAborted();
    const underlying = positionUnderlying(confirmed);
    const position = unchangedPosition(current, confirmed);
    if (!position)
      throw new Error(
        `The recommendation for ${underlying} changed after the earlier connections were saved. Nothing further was saved. Close this review and review the latest connections.`,
      );
    const prefix = `Position ${index + 1} of ${positions.length} · ${underlying}`;
    current = await applyOne(
      current,
      position,
      io,
      (message) => onProgress(`${prefix}: ${message}`),
      signal,
    );
  }
}
