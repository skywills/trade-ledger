import type { Id, SourceRef } from "../../shared/domain.js";
import {
  StrategyTagsPayloadSchema,
  type TradeTags,
} from "../../shared/trade-tags.js";
import type { Store } from "../storage/database.js";

export interface Decision {
  id: Id;
  sequence: number;
  kind: string;
  sources: SourceRef[];
  strategyIds: Id[];
  payload: Record<string, unknown>;
  supersedesId: Id | null;
  clientRequestId: string;
  author: string;
  createdAt: string;
}

export interface DecisionRow {
  id: string;
  sequence: number;
  kind: string;
  source_refs_json: string;
  strategy_ids_json: string;
  payload_json: string;
  supersedes_id: string | null;
  client_request_id: string;
  author: string;
  created_at: string;
}

export function readDecisionRow(row: DecisionRow): Decision {
  return {
    id: row.id,
    sequence: row.sequence,
    kind: row.kind,
    sources: JSON.parse(row.source_refs_json) as SourceRef[],
    strategyIds: JSON.parse(row.strategy_ids_json) as Id[],
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    supersedesId: row.supersedes_id,
    clientRequestId: row.client_request_id,
    author: row.author,
    createdAt: row.created_at,
  };
}

/**
 * Returns the high-water mark for the retained decisions table. Zero means
 * no decision has been appended yet; the next append must pass
 * expectedWatermark = 0 to succeed.
 */
export function decisionWatermark(store: Store): number {
  const row = store.db
    .prepare("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM decisions")
    .get() as { sequence: number };
  return row.sequence;
}

/**
 * Reads every retained decision with sequence <= watermark, in append order.
 * The watermark argument lets callers scope the read to a snapshot that was
 * already validated against the same ledger generation.
 */
export function readDecisions(store: Store, watermark: number): Decision[] {
  if (watermark < 0) return [];
  const rows = store.db
    .prepare(
      `SELECT id, sequence, kind, source_refs_json, strategy_ids_json,
              payload_json, supersedes_id, client_request_id, author, created_at
       FROM decisions
       WHERE sequence <= ?
       ORDER BY sequence`,
    )
    .all(watermark) as DecisionRow[];
  return rows.map(readDecisionRow);
}

/**
 * Returns the decisions that have not been superseded by a later decision with
 * matching intent. Supersession is tracked via the decisions.supersedes_id
 * column: a decision whose id appears in anyone else's supersedes_id is
 * filtered out, leaving only the latest non-superseded entry per lineage.
 */
export function effectiveDecisions(decisions: readonly Decision[]): Decision[] {
  const superseded = new Set<Id>();
  for (const decision of decisions) {
    if (decision.supersedesId !== null) superseded.add(decision.supersedesId);
  }
  return decisions.filter((decision) => !superseded.has(decision.id));
}

export interface StrategyMetadata {
  notes: string | null;
  stopLoss: string | null;
}

/**
 * Returns the effective retained metadata for one strategy: the latest
 * nonsuperseded `notes` and `stop_loss` decisions. Metadata is retained in the
 * decisions table and never touched by a rebuild, so this read survives a full
 * normalization without any projection being present.
 */
export function readStrategyMetadata(
  store: Store,
  strategyId: Id,
): StrategyMetadata {
  const decisions = effectiveDecisions(
    readDecisions(store, decisionWatermark(store)),
  );
  const row = indexStrategyMetadata([strategyId], decisions).get(strategyId);
  return { notes: row?.notes ?? null, stopLoss: row?.stopLoss ?? null };
}

/** Scan effective decisions in ascending sequence order once for all requested legs. */
export function indexStrategyMetadata(
  strategyIds: readonly string[],
  decisions: readonly Pick<Decision, "kind" | "payload" | "strategyIds">[],
) {
  const rows = new Map<
    string,
    { strategyId: string; notes: string | null; stopLoss: string | null }
  >();
  for (const strategyId of strategyIds)
    rows.set(strategyId, { strategyId, notes: null, stopLoss: null });
  for (const d of decisions) {
    if (d.kind !== "notes" && d.kind !== "stop_loss") continue;
    for (const id of [...d.strategyIds, d.payload.strategyId]) {
      const row = typeof id === "string" ? rows.get(id) : undefined;
      if (!row) continue;
      if (d.kind === "notes" && typeof d.payload.text === "string")
        row.notes = d.payload.text;
      if (d.kind === "stop_loss" && typeof d.payload.price === "string")
        row.stopLoss = d.payload.price;
    }
  }
  return rows;
}

/** The labels in effect for one strategy and the decision that set them. */
export interface StrategyTags extends TradeTags {
  /** Null for a combined trade whose labels all come from merged members. */
  decisionId: Id | null;
  sequence: number;
  /** Merged strategies whose labels this decision already replaced. */
  absorbedStrategyIds: readonly Id[];
}
export type StrategyTagIndex = ReadonlyMap<Id, StrategyTags>;

/**
 * The effective `strategy_tags` decision of every strategy as of a decision
 * watermark: the latest one that no later decision supersedes. Read in one
 * query so a list or an analytics scope never reads tags per row. A retained
 * payload that no longer validates is skipped rather than guessed at.
 */
export function readStrategyTagIndex(
  store: Store,
  watermark: number = decisionWatermark(store),
): StrategyTagIndex {
  const rows = store.db
    .prepare(
      `SELECT d.id, d.sequence, d.payload_json
       FROM decisions d
       WHERE d.kind = 'strategy_tags'
         AND d.sequence <= ?
         AND NOT EXISTS (
           SELECT 1 FROM decisions later
           WHERE later.supersedes_id = d.id AND later.sequence <= ?
         )
       ORDER BY d.sequence`,
    )
    .all(watermark, watermark) as Array<{
    id: string;
    sequence: number;
    payload_json: string;
  }>;
  const index = new Map<Id, StrategyTags>();
  for (const row of rows) {
    const payload = StrategyTagsPayloadSchema.safeParse(
      JSON.parse(row.payload_json),
    );
    if (!payload.success) continue;
    index.set(payload.data.strategyId, {
      decisionId: row.id,
      sequence: row.sequence,
      absorbedStrategyIds: payload.data.absorbedStrategyIds ?? [],
      setup: payload.data.setup ?? null,
      mistakes: payload.data.mistakes,
      tags: payload.data.tags,
    });
  }
  return index;
}
