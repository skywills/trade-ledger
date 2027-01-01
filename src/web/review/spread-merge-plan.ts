import { z } from "zod";
import { requestJson } from "../api.js";
import {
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
export interface LegMetadata {
  strategyId: string;
  notes: string | null;
  stopLoss: string | null;
}

const MetadataResponse = z.object({
  buildId: z.string().nullable(),
  watermark: z.number().int().nonnegative(),
  legs: z.array(
    z.object({
      strategyId: z.string(),
      notes: z.string().nullable(),
      stopLoss: z.string().nullable(),
    }),
  ),
});

export async function fetchSuggestionMetadata(
  suggestions: readonly SpreadSuggestionView[],
  signal?: AbortSignal,
) {
  const strategyIds = [...new Set(suggestions.flatMap((s) => s.strategyIds))];
  const result = await requestJson(
    "/api/review/spread-metadata",
    MetadataResponse,
    "POST",
    { strategyIds },
    signal ? { signal } : {},
  );
  const metadata = new Map(result.legs.map((row) => [row.strategyId, row]));
  if (strategyIds.some((id) => !metadata.has(id)))
    throw new Error("Missing spread leg metadata.");
  return { metadata, buildId: result.buildId, watermark: result.watermark };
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

/** The server saves any carried text and the merge in one transaction. */
export function mergeDecisions(
  suggestion: SpreadSuggestionView,
  plan: MergePlan,
  clientRequestId: string,
  perLeg = false,
): SpreadFlowDecision[] {
  const merge: SpreadDecisionBody = mergeDecision(
    suggestion,
    clientRequestId,
    plan.survivorId,
  );
  if (perLeg) {
    merge.payload.legRecords = suggestion.legs.map((leg) => ({
      strategyId: leg.strategyId,
      label: legLabel(leg),
    }));
    return [merge];
  }
  if (plan.noteText !== null) merge.carriedNoteText = plan.noteText;
  return [merge];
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
