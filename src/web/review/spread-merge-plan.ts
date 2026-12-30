import { z } from "zod";
import { listEnvelopeSchema } from "../../shared/api.js";
import { request } from "../api.js";
import {
  type CarriedNoteBody,
  legLabel,
  mergeDecision,
  type SpreadDecisionBody,
  type SpreadFlowDecision,
  type SpreadLegView,
  type SpreadSuggestionView,
} from "./spread-api.js";

/**
 * What combining does to the notes and stop prices of the legs. A
 * `group_merge` keeps only the chosen strategy id, and the journal reads a
 * strategy's note and stop price by that id alone, so anything recorded on
 * the other legs would stop being shown. This module finds those records and
 * plans the merge so that none of them is lost silently.
 */
const HISTORY_PAGE_SIZE = 100;

const HistorySchema = listEnvelopeSchema(
  z.object({
    kind: z.string(),
    payload: z.record(z.string(), z.unknown()),
    effective: z.boolean(),
    strategyIds: z.array(z.string()).default([]),
  }),
);

export interface LegMetadata {
  strategyId: string;
  notes: string | null;
  stopLoss: string | null;
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

/**
 * The note and stop price the journal currently shows for one strategy: its
 * newest effective `notes` and `stop_loss` decisions (history is newest first).
 */
export async function fetchLegMetadata(
  strategyId: string,
  signal?: AbortSignal,
): Promise<LegMetadata> {
  let notes: string | null | undefined;
  let stopLoss: string | null | undefined;
  for (let page = 1; ; page += 1) {
    const params = new URLSearchParams({
      strategyId,
      pageSize: String(HISTORY_PAGE_SIZE),
      page: String(page),
    });
    const envelope = await request(
      `/api/decisions?${params}`,
      HistorySchema,
      signal ? { signal } : {},
    );
    for (const entry of envelope.items) {
      const targets =
        entry.payload.strategyId === strategyId ||
        entry.strategyIds.includes(strategyId);
      if (!entry.effective || !targets) continue;
      if (entry.kind === "notes" && notes === undefined)
        notes = nonEmpty(entry.payload.text);
      if (entry.kind === "stop_loss" && stopLoss === undefined)
        stopLoss = nonEmpty(entry.payload.price);
    }
    const seen =
      (envelope.page - 1) * envelope.pageSize + envelope.items.length;
    const done = notes !== undefined && stopLoss !== undefined;
    if (done || envelope.items.length === 0 || seen >= envelope.total)
      return { strategyId, notes: notes ?? null, stopLoss: stopLoss ?? null };
  }
}

/** Metadata for every leg of the suggestions, one strategy at a time. */
export async function fetchSuggestionMetadata(
  suggestions: readonly SpreadSuggestionView[],
  signal?: AbortSignal,
): Promise<Map<string, LegMetadata>> {
  const found = new Map<string, LegMetadata>();
  for (const id of suggestions.flatMap((s) => s.strategyIds)) {
    if (!found.has(id)) found.set(id, await fetchLegMetadata(id, signal));
  }
  return found;
}

export interface LegRecord {
  leg: string;
  value: string;
}

export interface MergePlan {
  key: string;
  /** The strategy id that remains after combining. */
  survivorId: string;
  /** Notes on legs that do not survive; they are copied to the survivor. */
  carriedNotes: LegRecord[];
  /** Stop prices on legs that do not survive; kept as text in the note. */
  droppedStops: LegRecord[];
  /** The survivor's note after combining, or null when nothing is carried. */
  noteText: string | null;
}

function labelOf(suggestion: SpreadSuggestionView, strategyId: string): string {
  const leg: SpreadLegView | undefined = suggestion.legs.find(
    (candidate) => candidate.strategyId === strategyId,
  );
  return leg ? legLabel(leg) : "another leg";
}

/**
 * Chooses the surviving leg and what must be copied onto it. A leg with a
 * stop price survives first (a stop cannot be copied as a stop), then a leg
 * with a note, then the first leg. With one annotated leg nothing moves.
 */
export function planMerge(
  suggestion: SpreadSuggestionView,
  metadata: ReadonlyMap<string, LegMetadata>,
): MergePlan {
  const of = (id: string) => metadata.get(id);
  const ids = suggestion.strategyIds;
  const survivorId =
    ids.find((id) => of(id)?.stopLoss != null) ??
    ids.find((id) => of(id)?.notes != null) ??
    ids[0] ??
    "";
  const others = ids.filter((id) => id !== survivorId);
  const records = (field: "notes" | "stopLoss"): LegRecord[] =>
    others.flatMap((id) => {
      const value = of(id)?.[field] ?? null;
      return value === null ? [] : [{ leg: labelOf(suggestion, id), value }];
    });
  const carriedNotes = records("notes");
  const droppedStops = records("stopLoss");
  const lines = [
    ...(of(survivorId)?.notes != null ? [of(survivorId)?.notes ?? ""] : []),
    ...carriedNotes.map(({ leg, value }) => `From ${leg}: ${value}`),
    ...droppedStops.map(
      ({ leg, value }) => `Stop price before combining (${leg}): ${value}`,
    ),
  ];
  return {
    key: suggestion.key,
    survivorId,
    carriedNotes,
    droppedStops,
    noteText:
      carriedNotes.length + droppedStops.length > 0 ? lines.join("\n\n") : null,
  };
}

/** True when combining would move a note or stop price off its leg. */
export function planNeedsNotice(plan: MergePlan): boolean {
  return plan.noteText !== null;
}

function carriedNote(
  plan: MergePlan,
  text: string,
  clientRequestId: string,
): CarriedNoteBody {
  return {
    kind: "notes",
    clientRequestId,
    author: "user",
    sources: [],
    strategyIds: [plan.survivorId],
    supersedesId: null,
    payload: { strategyId: plan.survivorId, text },
  };
}

/**
 * The decisions that combine one suggestion: the carried note first, so a
 * refusal can never leave a merged trade without it, then the merge. Request
 * ids derive from one base id so a retry repeats the same decisions.
 */
export function mergeDecisions(
  suggestion: SpreadSuggestionView,
  plan: MergePlan,
  clientRequestId: string,
): SpreadFlowDecision[] {
  const merge: SpreadDecisionBody = mergeDecision(
    suggestion,
    clientRequestId,
    plan.survivorId,
  );
  return plan.noteText === null
    ? [merge]
    : [carriedNote(plan, plan.noteText, `${clientRequestId}:note`), merge];
}

export interface ShapeCount {
  underlying: string;
  shape: string;
  count: number;
}

/** Suggestions counted by underlying and shape, in that order. */
export function countByShape(
  suggestions: readonly SpreadSuggestionView[],
): ShapeCount[] {
  const counts = new Map<string, ShapeCount>();
  for (const { underlying, shape } of suggestions) {
    const id = `${underlying}\u0000${shape}`;
    const current = counts.get(id) ?? { underlying, shape, count: 0 };
    counts.set(id, { ...current, count: current.count + 1 });
  }
  return [...counts.values()].sort(
    (left, right) =>
      left.underlying.localeCompare(right.underlying) ||
      left.shape.localeCompare(right.shape),
  );
}
