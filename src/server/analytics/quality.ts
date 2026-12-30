import type { Issue } from "../../shared/domain.js";
import type { Quality } from "../../shared/insights.js";
import { evidence } from "../builds/compare.js";
import { reconciliationFindings } from "../review/reconciliation.js";
import { SPREAD_CANDIDATE } from "../strategies/spread-suggestions.js";
import type { AnalyticsSnapshot } from "./snapshot.js";

/**
 * Review-issue codes that are advisory suggestions (for example a possible
 * multi-leg spread) and not defects in the journal's data.
 */
export const SUGGESTION_ISSUE_CODES: ReadonlySet<string> = new Set([
  SPREAD_CANDIDATE,
]);

export function isSuggestionIssue(issue: Pick<Issue, "code">): boolean {
  return SUGGESTION_ISSUE_CODES.has(issue.code);
}

function flaggedAllocations(
  cycles: NonNullable<AnalyticsSnapshot["projection"]>["lifecycles"],
): Quality["allocations"] {
  const flags = new Map<string, Set<string>>();
  for (const m of cycles?.members ?? []) {
    const reason = m.estimated
      ? "Estimated"
      : m.pnlAttribution === "basis-reconciled"
        ? "Basis reconciled"
        : null;
    if (!reason) continue;
    const reasons = flags.get(m.lifecycleId) ?? new Set<string>();
    reasons.add(reason);
    flags.set(m.lifecycleId, reasons);
  }
  const allocations: Quality["allocations"] = [];
  for (const l of cycles?.lifecycles ?? []) {
    const reasons = flags.get(l.id) ?? new Set<string>();
    if (!l.complete || l.status === "unresolved") reasons.add("Incomplete");
    if (reasons.size)
      allocations.push({
        id: l.id,
        description: l.description,
        reason: [...reasons].join(", "),
      });
  }
  return allocations;
}

/**
 * The Quality panel's findings for one snapshot. Suggestions are left out of
 * `issues`: they are offered on the Review page, not reported as problems.
 */
export function journalQuality(snapshot: AnalyticsSnapshot): Quality {
  const { buildId, stale, ledger, projection } = snapshot;
  const rows = ledger?.executions ?? [];
  const issues = projection?.issues ?? [];
  return {
    buildId,
    stale,
    reconciliations: reconciliationFindings(issues, rows),
    missing: rows.filter((e) => e.brokerPnl === null).map(evidence),
    overlap: rows
      .filter((e) => new Set(e.sources.map((s) => s.importId)).size > 1)
      .map(evidence),
    issues: issues
      .filter((issue) => !isSuggestionIssue(issue))
      .map(({ code, sources }) => ({ code, sources })),
    allocations: flaggedAllocations(projection?.lifecycles),
  };
}
