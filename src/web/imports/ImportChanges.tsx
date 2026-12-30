import { Decimal } from "decimal.js";
import {
  type BuildGroup,
  type ComparisonSummary,
  ComparisonSummarySchema,
} from "../../shared/insights.js";
import { formatCount } from "../../shared/money.js";
import { useJson } from "../api.js";
import { ErrorPanel, Loading, Money } from "../components.js";
import { ImportDigest } from "../insights/ImportDigest.js";
import { Link } from "../navigation.js";

const Exact = Decimal.clone({ precision: 80 });
const key = (group: BuildGroup) =>
  JSON.stringify([group.account, group.currency]);

/** Exact broker P&L change for a group, or null when either side is unknown. */
function pnlChange(
  before: BuildGroup | undefined,
  after: BuildGroup | undefined,
): string | null {
  if (before?.brokerPnl === null || after?.brokerPnl === null) return null;
  return new Exact(after?.brokerPnl ?? 0)
    .minus(before?.brokerPnl ?? 0)
    .toFixed();
}

/**
 * Splits the changed-execution count into new, removed and existing
 * executions, e.g. "31 new · 12 existing re-evaluated (10 regrouped, 2 with
 * updated source rows)". Zero parts are omitted.
 */
export function changeBreakdown(
  breakdown: ComparisonSummary["breakdown"],
): string {
  const { added, removed, revised, allocation, evidence } = breakdown;
  const existing = revised + allocation + evidence;
  const reasons = [
    allocation > 0 ? `${formatCount(allocation)} regrouped` : null,
    revised > 0 ? `${formatCount(revised)} with corrected values` : null,
    evidence > 0 ? `${formatCount(evidence)} with updated source rows` : null,
  ].filter((reason) => reason !== null);
  return [
    added > 0 ? `${formatCount(added)} new` : null,
    existing > 0
      ? `${formatCount(existing)} existing re-evaluated (${reasons.join(", ")})`
      : null,
    removed > 0 ? `${formatCount(removed)} removed` : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

export function ImportChanges({
  baseline,
  active,
  refresh,
}: {
  baseline: string;
  active: string;
  refresh: () => void;
}) {
  const { status, data, error, reload } = useJson(
    `/api/insights/compare/${encodeURIComponent(baseline)}/summary`,
    ComparisonSummarySchema,
  );
  if (error?.code === "LIFECYCLE_REBUILD_REQUIRED")
    return (
      <p role="status">
        Comparison unavailable. One of these builds lacks lifecycle data. Choose
        a retained build with lifecycle data in{" "}
        <Link to="/maintenance">Maintenance</Link>.
      </p>
    );
  if (error?.status === 404)
    return (
      <p role="status">
        The previous build is no longer available for comparison.
      </p>
    );
  if (
    error?.code === "BUILD_CHANGED" ||
    (data && (data.after.id !== active || data.before.id !== baseline))
  )
    return (
      <ErrorPanel
        message="The active build changed. Refresh to compare against the current build."
        onRetry={refresh}
      />
    );
  if (error)
    return (
      <ErrorPanel
        message="Could not load changes. Your import is complete."
        onRetry={reload}
      />
    );
  if (status === "loading" || !data)
    return <Loading label="Checking changes…" />;
  const before = new Map(data.before.groups.map((g) => [key(g), g]));
  const after = new Map(data.after.groups.map((g) => [key(g), g]));
  return (
    <>
      <section className="import-changes" aria-label="Import changes">
        <h3>Changes since the previous build</h3>
        <p>
          {formatCount(data.changedExecutions)}{" "}
          {data.changedExecutions === 1 ? "execution" : "executions"} changed
        </p>
        {data.changedExecutions > 0 && (
          <p className="muted" data-testid="import-change-breakdown">
            {changeBreakdown(data.breakdown)}. This count covers the whole
            journal, not only the imported file: new data can change how earlier
            executions are grouped or matched.
          </p>
        )}
        <p
          className="build-meta"
          title="Builds are saved snapshots of the journal. This import replaced the first with the second."
        >
          Build {baseline.slice(0, 8)} → {active.slice(0, 8)}
        </p>
        <p>Realized broker P&amp;L change · All dates</p>
        <dl>
          {[...new Set([...before.keys(), ...after.keys()])].map((k) => {
            const a = before.get(k),
              b = after.get(k);
            const group = a ?? b;
            if (!group) return null;
            return (
              <div key={k}>
                <dt>
                  {group.account || "Unknown account"} · {group.currency}
                </dt>
                <dd>
                  <Money
                    value={pnlChange(a, b)}
                    currency={group.currency}
                    delta
                  />
                </dd>
              </div>
            );
          })}
        </dl>
        {[...before.values(), ...after.values()].some(
          (g) => g.brokerPnl === null,
        ) && <p>Missing broker amounts make the change unavailable.</p>}
        <Link
          to={`/maintenance?compare=${encodeURIComponent(baseline)}&expectedBuildId=${encodeURIComponent(active)}`}
        >
          Compare retained builds
        </Link>
      </section>
      <ImportDigest key={active} baseline={baseline} />
    </>
  );
}
