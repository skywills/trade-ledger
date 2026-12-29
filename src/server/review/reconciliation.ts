import type { Execution, Issue } from "../../shared/domain.js";
import type { ReconciliationFinding } from "../../shared/insights.js";
import { Money } from "../analytics/performance.js";
import { groupReviewIssues } from "./group-issues.js";

export function reconciliationFindings(
  issues: readonly Issue[],
  executions: readonly Execution[],
): ReconciliationFinding[] {
  const findings = groupReviewIssues(
    issues.filter((i) => i.code === "PNL_RECONCILIATION"),
  );
  if (!findings.length) return [];
  const byKey = new Map(executions.map((e) => [e.key, e]));
  return findings.map(({ key, owners, reconciliation: c, sources }) => {
    const shared = { key, owners, sources };
    // groupReviewIssues only assigns owners after validating the evidence.
    if (!c || !owners.length)
      return {
        ...shared,
        currency: null,
        brokerPnl: null,
        reconstructedPnl: null,
        difference: null,
        slices: [],
      };
    return {
      ...shared,
      currency: c.currency,
      brokerPnl: c.brokerPnl,
      reconstructedPnl: c.reconstructedPnl,
      difference: new Money(c.reconstructedPnl).minus(c.brokerPnl).toFixed(),
      slices: c.slices.map((s) => {
        const e = byKey.get(s.executionKey);
        const split = e ? !new Money(s.quantity).eq(e.quantity) : null;
        // Only compare a whole closing fill to the original signed basis.
        // Broker totals are evidence and must not be rewritten by this check.
        const basisCheck =
          e &&
          !split &&
          s.role === "close" &&
          e.action === "close" &&
          e.event === "trade" &&
          e.instrument.assetClass === "OPT" &&
          e.currency === c.currency &&
          e.basis !== null &&
          e.brokerPnl !== null &&
          new Money(s.netCash).eq(e.netCash)
            ? {
                basis: e.basis,
                reported: e.brokerPnl,
                residual: new Money(e.netCash)
                  .plus(e.basis)
                  .minus(e.brokerPnl)
                  .toFixed(),
              }
            : null;
        return {
          ...s,
          basisCheck,
          date: e?.date ?? null,
          symbol: e?.instrument.symbol ?? null,
          account: e?.account ?? null,
          event: e?.event ?? null,
          assetClass: e?.instrument.assetClass ?? null,
          split,
          sources: e?.sources ?? [],
        };
      }),
    };
  });
}
