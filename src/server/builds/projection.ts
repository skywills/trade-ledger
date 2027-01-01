import type {
  Id,
  Issue,
  LedgerSnapshot,
  Projection,
  Strategy,
} from "../../shared/domain.js";
import { AppError } from "../../shared/errors.js";
import { ValuationSnapshotSchema } from "../../shared/lifecycles.js";
import { effectiveDecisions, readDecisions } from "../decisions/read.js";
import {
  findStrategyId,
  type StrategyAnchor,
  strategyAnchorKey,
  strategyId,
} from "../decisions/registry.js";
import { accountLifecycles } from "../lifecycles/accounting.js";
import { planConnections } from "../lifecycles/connection-plan.js";
import {
  projectLifecycles,
  validateMembership,
} from "../lifecycles/project.js";
import { readLifecycleAnchors } from "../lifecycles/repository.js";
import { valueLifecycles } from "../lifecycles/valuation.js";
import type { Store } from "../storage/database.js";
import { accountProjection } from "../strategies/accounting.js";
import { groupStrategies } from "../strategies/grouping.js";
import { spreadSuggestionIssues } from "../strategies/spread-suggestions.js";
/**
 * Replaces provisional anchor-key ids produced by the pure grouping pass with
 * the durable strategy identities resolved from the retained registry. Applied
 * before accounting so issue keys and apportionment ordering use durable ids.
 */
export function remapStrategyIds(
  projection: Projection,
  remap: ReadonlyMap<Id, Id>,
): Projection {
  const idOf = (id: Id): Id => remap.get(id) ?? id;
  return {
    ...projection,
    strategies: projection.strategies.map(
      (strategy): Strategy => ({
        ...strategy,
        id: idOf(strategy.id),
      }),
    ),
    allocations: projection.allocations.map((allocation) => ({
      ...allocation,
      strategyId: idOf(allocation.strategyId),
    })),
    links: projection.links.map((link) => ({
      ...link,
      from: idOf(link.from),
      to: idOf(link.to),
    })),
  };
}

/**
 * Computes a full projection for one ledger at a watermark: pure grouping with
 * a provisional anchor resolver, durable strategy identity resolution, then
 * accounting. Deterministic and store-independent apart from identity lookups.
 */
export async function computeProjection(
  store: Store,
  ledger: LedgerSnapshot,
  watermark: number,
): Promise<Projection> {
  const history = readDecisions(store, watermark);
  const decisions = effectiveDecisions(history);
  const anchors = new Map<string, StrategyAnchor>();
  const resolveId = (account: string, keys: string[]): Id => {
    const anchor = { account, openingKeys: keys };
    // Retained bindings already use durable IDs. Resolve known anchors before
    // grouping so their openings and bound closes share the same draft.
    const existing = findStrategyId(store, anchor);
    if (existing !== null) return existing;
    const key = strategyAnchorKey(anchor);
    anchors.set(key, { account, openingKeys: [...keys] });
    return key;
  };
  let provisional = groupStrategies(ledger, decisions, resolveId);
  // Only presentation merges change the origin grouping inputs. Reuse the
  // pure result otherwise; remapping/accounting create separate projections.
  let origins = decisions.some((d) => d.kind === "group_merge")
    ? groupStrategies(
        ledger,
        decisions.filter((d) => d.kind !== "group_merge"),
        resolveId,
      )
    : provisional;
  const remap = new Map<Id, Id>();
  for (const [key, anchor] of anchors) {
    remap.set(key, await strategyId(store, anchor));
  }
  // A shared execution can allocate a rounding remainder by strategy ID
  // during grouping, before accounting. Repeat that pass with the final
  // IDs so an unchanged rebuild cannot move the remainder to another trade.
  const seen = new Set<string>();
  if (
    remap.size &&
    origins.allocations.some((a) => {
      if (seen.has(a.executionKey)) return true;
      seen.add(a.executionKey);
      return false;
    })
  ) {
    const merged = origins !== provisional;
    provisional = groupStrategies(ledger, decisions, resolveId);
    origins = merged
      ? groupStrategies(
          ledger,
          decisions.filter((d) => d.kind !== "group_merge"),
          resolveId,
        )
      : provisional;
  }
  // Presentation merges may remove self-links; retain original event evidence.
  const originProjection = remapStrategyIds(origins, remap);
  const projection = accountProjection(
    ledger,
    remapStrategyIds(provisional, remap),
  );
  const retained = readLifecycleAnchors(store.db);
  const accounted = accountLifecycles(
    ledger,
    originProjection,
    projectLifecycles(
      ledger,
      projection,
      decisions,
      undefined,
      originProjection,
      retained,
      history,
    ),
  );
  // Recommendations judge the final, accounted positions and keep every other field intact.
  const lifecycles = planConnections({
    ledger,
    projection,
    decisions,
    lifecycles: accounted,
    origins: originProjection,
    retainedAnchors: retained,
    decisionHistory: history,
  });
  const snapshots = decisions
    .filter((d) => d.kind === "lifecycle_valuation")
    .map((d) => ValuationSnapshotSchema.parse(d.payload));
  lifecycles.valuations = valueLifecycles(ledger, lifecycles, snapshots);
  const conservation = validateMembership(
    ledger,
    projection,
    lifecycles.members,
  );
  if (conservation.length)
    throw new AppError(
      "LIFECYCLE_CONSERVATION",
      "Lifecycle memberships do not conserve source allocations.",
      409,
    );
  projection.lifecycles = lifecycles;
  projection.issues.push(...lifecycles.issues);
  // Advisory only: separately ordered legs that together form a spread.
  projection.issues.push(
    ...spreadSuggestionIssues(ledger, projection, decisions),
  );
  return withLedgerIssues(projection, ledger.issues);
}

/**
 * Adds the ledger's own issues (identity/alias/binding conflicts and
 * quarantined evidence) to the projection's review items. The Review surface
 * reads only projection issues, so without this a ledger-level diagnostic such
 * as a contradictory identity binding would be persisted but never shown.
 * Deduplicated by stable key and sorted so the result stays deterministic.
 */
function withLedgerIssues(
  projection: Projection,
  ledgerIssues: readonly Issue[],
): Projection {
  const seen = new Set(projection.issues.map((issue) => issue.key));
  const issues = [...projection.issues];
  for (const issue of ledgerIssues) {
    if (seen.has(issue.key)) continue;
    seen.add(issue.key);
    issues.push(issue);
  }
  issues.sort((left, right) => (left.key < right.key ? -1 : 1));
  return { ...projection, issues };
}
