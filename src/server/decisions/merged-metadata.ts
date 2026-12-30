import type { Id, Projection } from "../../shared/domain.js";
import type { TradeTags } from "../../shared/trade-tags.js";
import { hasAnyLabel } from "../../shared/trade-tags.js";
import type { Store } from "../storage/database.js";
import {
  type Decision,
  effectiveDecisions,
  readDecisions,
  readStrategyMetadata,
  readStrategyTagIndex,
  type StrategyMetadata,
  type StrategyTagIndex,
  type StrategyTags,
} from "./read.js";

/**
 * Read-side view of retained notes, stop prices and tags after a `group_merge`
 * has folded one strategy into another. Nothing is rewritten: undoing the
 * merge gives every strategy its own entries back.
 */

/** Surviving strategy id to the ids combined into it. */
export type MergedMembers = ReadonlyMap<Id, readonly Id[]>;

/**
 * Members per surviving strategy of a projection, following merge chains. Only
 * merges the build knows about count, and an id that is still its own strategy
 * in the build (a pending or incompatible merge) is nobody's member.
 */
export function readMergedMembers(
  store: Store,
  projection: Projection | null,
): MergedMembers {
  const members = new Map<Id, Id[]>();
  if (projection === null) return members;
  const sources = mergeSources(
    effectiveDecisions(readDecisions(store, projection.watermark)),
  );
  if (sources.size === 0) return members;
  const present = new Set(projection.strategies.map((entry) => entry.id));
  for (const survivor of present) {
    const found = new Set<Id>();
    const queue = [survivor];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      for (const source of sources.get(next) ?? []) {
        if (present.has(source) || found.has(source)) continue;
        found.add(source);
        queue.push(source);
      }
    }
    if (found.size > 0) members.set(survivor, [...found].sort());
  }
  return members;
}

/** Chosen strategy id to the ids its merge decisions name. */
function mergeSources(decisions: readonly Decision[]): Map<Id, Id[]> {
  const sources = new Map<Id, Id[]>();
  for (const { kind, payload } of decisions) {
    if (kind !== "group_merge") continue;
    const { chosenStrategyId: chosen, mergedStrategyIds: merged } = payload;
    if (typeof chosen !== "string" || !Array.isArray(merged)) continue;
    const added = merged.filter((id): id is Id => typeof id === "string");
    sources.set(chosen, [...(sources.get(chosen) ?? []), ...added]);
  }
  return sources;
}

/**
 * The labels a surviving strategy shows: the union of its own and its
 * members', leaving out any whose labels a later save already replaced. The
 * setup is the survivor's own when it has one, else the most recent member's.
 */
function unionTags(
  index: StrategyTagIndex,
  survivor: Id,
  members: readonly Id[],
): StrategyTags | undefined {
  const entries = [survivor, ...members].flatMap((id) => {
    const entry = index.get(id);
    return entry === undefined ? [] : [{ id, entry }];
  });
  const replaced = new Set(
    entries.flatMap(({ entry }) =>
      entries
        .filter(
          (other) =>
            entry.absorbedStrategyIds.includes(other.id) &&
            other.entry.sequence < entry.sequence,
        )
        .map((other) => other.id),
    ),
  );
  const live = entries
    .filter(({ id }) => !replaced.has(id))
    .sort((a, b) => b.entry.sequence - a.entry.sequence);
  const own = index.get(survivor);
  const latest = live[0]?.entry ?? own;
  if (latest === undefined) return undefined;
  const distinct = (values: string[]) => [...new Set(values)];
  return {
    // A save from the editor must only ever replace the survivor's decision.
    decisionId: own?.decisionId ?? null,
    sequence: latest.sequence,
    absorbedStrategyIds: own?.absorbedStrategyIds ?? [],
    setup:
      live.find(({ id }) => id === survivor)?.entry.setup ??
      live.find(({ entry }) => entry.setup !== null)?.entry.setup ??
      null,
    mistakes: distinct(
      [...live].reverse().flatMap(({ entry }) => entry.mistakes),
    ),
    tags: distinct([...live].reverse().flatMap(({ entry }) => entry.tags)),
  };
}

/** The tag index with every member's labels folded into its survivor. */
export function foldMergedTags(
  index: StrategyTagIndex,
  members: MergedMembers,
): StrategyTagIndex {
  if (members.size === 0) return index;
  const folded = new Map(index);
  for (const [survivor, ids] of members) {
    const union = unionTags(index, survivor, ids);
    if (union !== undefined) folded.set(survivor, union);
    for (const id of ids) folded.delete(id);
  }
  return folded;
}

/** Tags per strategy of a projection, as of a decision watermark. */
export function readProjectionTagIndex(
  store: Store,
  projection: Projection | null,
  watermark?: number,
): StrategyTagIndex {
  return foldMergedTags(
    readStrategyTagIndex(store, watermark),
    readMergedMembers(store, projection),
  );
}

/** What was recorded on one strategy before it was combined into another. */
export interface MergedEntry extends StrategyMetadata {
  strategyId: Id;
  tags: TradeTags;
}

/** The members of one survivor that carry a note, a stop price or a label. */
export function readMergedEntries(
  store: Store,
  projection: Projection | null,
  survivor: Id,
): MergedEntry[] {
  const ids = readMergedMembers(store, projection).get(survivor) ?? [];
  if (ids.length === 0) return [];
  const index = readStrategyTagIndex(store);
  return ids.flatMap((strategyId) => {
    const metadata = readStrategyMetadata(store, strategyId);
    const entry = index.get(strategyId);
    const tags = {
      setup: entry?.setup ?? null,
      mistakes: entry?.mistakes ?? [],
      tags: entry?.tags ?? [],
    };
    return metadata.notes === null &&
      metadata.stopLoss === null &&
      !hasAnyLabel(tags)
      ? []
      : [{ strategyId, ...metadata, tags }];
  });
}
