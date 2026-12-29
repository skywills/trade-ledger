import { Decimal } from "decimal.js";
import {
  type BuildGroup,
  ComparisonSummarySchema,
} from "../../shared/insights.js";
import { useJson } from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { Link } from "../navigation.js";

const Exact = Decimal.clone({ precision: 80 });
const key = (group: BuildGroup) =>
  JSON.stringify([group.account, group.currency]);

function pnlChange(
  before: BuildGroup | undefined,
  after: BuildGroup | undefined,
) {
  if (before?.brokerPnl === null || after?.brokerPnl === null)
    return "Unavailable";
  const delta = new Exact(after?.brokerPnl ?? 0).minus(before?.brokerPnl ?? 0);
  return (delta.gt(0) ? "+" : "") + delta.toFixed();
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
    <section className="import-changes" aria-label="Import changes">
      <h3>Changes since the previous build</h3>
      <p>
        {data.changedExecutions}{" "}
        {data.changedExecutions === 1 ? "execution" : "executions"} changed
      </p>
      <p>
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
              <dd>{pnlChange(a, b)}</dd>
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
  );
}
