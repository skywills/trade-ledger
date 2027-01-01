import { readMergedMembers } from "../decisions/merged-metadata.js";
import { effectiveDecisions, readDecisions } from "../decisions/read.js";
import { findStrategyId, strategyAnchorKey } from "../decisions/registry.js";
import type { Store } from "../storage/database.js";
import { accountProjection } from "../strategies/accounting.js";
import { groupStrategies } from "../strategies/grouping.js";
import type { AnalyticsSnapshot } from "./snapshot.js";

/** Reproduce the build's origin pass at its own decision watermark. This
 * also recovers internal roll events for journals built before this release. */
export function withRollOrigins(
  store: Store,
  snapshot: AnalyticsSnapshot,
): AnalyticsSnapshot {
  const { ledger, projection } = snapshot;
  if (!ledger || !projection) return snapshot;
  const members = readMergedMembers(store, projection);
  if (!members.size) return snapshot;
  const owners = new Map<string, string>();
  for (const [owner, ids] of members)
    for (const id of ids) owners.set(id, owner);
  const decisions = effectiveDecisions(
    readDecisions(store, projection.watermark),
  );
  const original = groupStrategies(
    ledger,
    decisions.filter((d) => d.kind !== "group_merge"),
    (account, openingKeys) => {
      const anchor = { account, openingKeys };
      return findStrategyId(store, anchor) ?? strategyAnchorKey(anchor);
    },
  );
  return {
    ...snapshot,
    rollOrigins: { projection: accountProjection(ledger, original), owners },
  };
}
