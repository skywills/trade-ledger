import { Decimal } from "decimal.js";
import { useEffect, useState } from "react";
import {
  type BuildGroup,
  type Comparison,
  ComparisonSchema,
} from "../../shared/insights.js";
import { formatCount } from "../../shared/money.js";
import { useJson } from "../api.js";
import { ErrorPanel, Loading, Money, TableScroll } from "../components.js";
import { enumLabel } from "../labels.js";
import { Link, useQuery } from "../navigation.js";
import { AgentDraft } from "./AgentDraft.js";
import { Sources } from "./Evidence.js";

const Exact = Decimal.clone({ precision: 80 });
const metrics = {
  executions: "Executions",
  brokerPnl: "Realized broker P&L",
  missing: "Missing broker amounts",
  closed: "Closed lifecycles",
  closedPnl: "Closed lifecycle P&L",
  open: "Open lifecycles",
  unresolved: "Unresolved lifecycles",
  estimated: "With estimates",
} as const;
const MONEY_METRICS: ReadonlySet<keyof typeof metrics> = new Set([
  "brokerPnl",
  "closedPnl",
]);
/** One retained/active cell: money is display-rounded, counts are grouped. */
function cell(
  key: keyof typeof metrics,
  value: string | number | null,
  currency: string,
) {
  if (value === null) return "Unavailable";
  return MONEY_METRICS.has(key) ? (
    <Money value={String(value)} currency={currency} />
  ) : (
    formatCount(value)
  );
}
const groupKey = (g: BuildGroup) => JSON.stringify([g.account, g.currency]);
function GroupTable({
  before,
  after,
}: {
  before?: BuildGroup | undefined;
  after?: BuildGroup | undefined;
}) {
  const group = before ?? after;
  if (!group) return null;
  return (
    <TableScroll label={`${group.account} ${group.currency}`}>
      <table>
        <caption>
          {group.account || "Unknown account"} · {group.currency}
        </caption>
        <thead>
          <tr>
            <th>Measure</th>
            <th>Retained</th>
            <th>Active</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {(Object.keys(metrics) as (keyof typeof metrics)[]).map((key) => {
            const a = before ? before[key] : 0,
              b = after ? after[key] : 0;
            return (
              <tr key={key}>
                <th scope="row">{metrics[key]}</th>
                <td>{cell(key, a, group.currency)}</td>
                <td>{cell(key, b, group.currency)}</td>
                <td>
                  {a === null || b === null ? (
                    "—"
                  ) : MONEY_METRICS.has(key) ? (
                    <Money
                      value={new Exact(b).minus(a).toFixed()}
                      currency={group.currency}
                      delta
                    />
                  ) : (
                    new Exact(b).minus(a).toFixed()
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableScroll>
  );
}
function Fill({ row }: { row: Comparison["changes"][number]["before"] }) {
  if (!row) return <>—</>;
  return (
    <>
      {row.account} · {row.symbol} · {row.date} · {row.currency}
      <br />
      {row.quantity} @ {row.price ?? "—"} · Cash {row.netCash} · P&amp;L{" "}
      {row.brokerPnl ?? "—"}
      <br />
      <Sources rows={row.sources} newTab />
      <details>
        <summary>Allocation details ({row.slices.length})</summary>
        <p>
          {row.key} · {enumLabel(row.event)} · Commission{" "}
          {row.commission ?? "—"} · Taxes {row.taxes ?? "—"}
        </p>
        {row.slices.map((m) => (
          <p key={JSON.stringify(m)}>
            {m.lifecycleId} · {m.strategyId} · {enumLabel(m.role)} {m.quantity}{" "}
            · Cash {m.netCash} · P&amp;L {m.brokerPnl ?? "—"} ·{" "}
            {enumLabel(m.attribution)}
          </p>
        ))}
      </details>
    </>
  );
}
export function Compare({
  id,
  expectedBuildId,
}: {
  id: string;
  expectedBuildId?: string | null;
}) {
  const { data, error, reload } = useJson(
    `/api/insights/compare/${encodeURIComponent(id)}`,
    ComparisonSchema,
  );
  const [limit, setLimit] = useState(50);
  if (error?.code === "LIFECYCLE_REBUILD_REQUIRED")
    return <p role="status">{error.message}</p>;
  if (
    expectedBuildId &&
    (error?.code === "BUILD_CHANGED" ||
      (data && data.after.id !== expectedBuildId))
  )
    return (
      <div role="alert">
        <p>
          The active build changed since this import. The receipt compared
          against build {expectedBuildId.slice(0, 8)}.
        </p>
        <a href={`/maintenance?compare=${encodeURIComponent(id)}`}>
          Refresh comparison with current build
        </a>
      </div>
    );
  if (error) return <ErrorPanel message={error.message} onRetry={reload} />;
  if (!data) return <Loading label="Comparing retained ledgers…" />;
  const { before, after, changes } = data;
  const a = new Map(before.groups.map((g) => [groupKey(g), g])),
    b = new Map(after.groups.map((g) => [groupKey(g), g]));
  return (
    <div className="insights">
      <p className="muted">
        All dates · Broker basis · Missing amounts make totals unavailable. An
        absent account and currency pair contributes zero.
      </p>
      {[before, after].map((x, i) => (
        <p key={x.id}>
          <strong>{i ? "Active" : "Retained"}</strong> · {x.createdAt} · Build{" "}
          {x.id} · Ledger {x.ledgerId} · {x.parser} · {x.algorithm} · Decision{" "}
          {x.watermark}
        </p>
      ))}
      {data.decisions.length > 0 && (
        <details>
          <summary>Decisions between builds ({data.decisions.length})</summary>
          {data.decisions.map((d) => (
            <p key={d.id}>
              <Link to={`/review?decisionId=${encodeURIComponent(d.id)}`}>
                #{d.sequence} · {enumLabel(d.kind)}
              </Link>
            </p>
          ))}
        </details>
      )}
      {[...new Set([...a.keys(), ...b.keys()])].map((key) => (
        <GroupTable key={key} before={a.get(key)} after={b.get(key)} />
      ))}
      {changes.length ? (
        <>
          <h4>Execution changes ({changes.length})</h4>
          <TableScroll label="Changed executions">
            <table>
              <thead>
                <tr>
                  <th>Change</th>
                  <th>Retained</th>
                  <th>Active</th>
                </tr>
              </thead>
              <tbody>
                {changes.slice(0, limit).map((c) => (
                  <tr key={JSON.stringify([c.before?.key, c.after?.key])}>
                    <th scope="row">
                      {enumLabel(c.kind)}
                      <br />
                      {c.fields.join(", ")}
                    </th>
                    <td>
                      <Fill row={c.before} />
                    </td>
                    <td>
                      <Fill row={c.after} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          {changes.length > limit && (
            <button type="button" onClick={() => setLimit(limit + 50)}>
              Show more changes
            </button>
          )}
        </>
      ) : (
        <p>No execution or allocation changes.</p>
      )}
      <AgentDraft
        label="Draft comparison question"
        question="Explain changes in these builds by account and currency. Separate changes in evidence, allocations, and decisions. Do not infer causation from a watermark."
        context={{
          before,
          after,
          decisions: data.decisions.slice(0, 10),
          totalChanges: changes.length,
          firstChanges: changes.slice(0, 10),
        }}
      />
    </div>
  );
}
export function BuildComparison({
  builds,
}: {
  builds: { id: string; createdAt: string; active: number }[];
}) {
  const query = useQuery();
  const past = builds.filter((b) => !b.active);
  const [id, setId] = useState(() => {
    const target = query.get("compare");
    return target === "previous" ? (past[0]?.id ?? "") : (target ?? "");
  });
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("compare")) {
      document.getElementById("compare-builds")?.focus();
      document.getElementById("compare-builds")?.scrollIntoView();
    }
  }, []);
  const expectedBuildId =
    query.get("compare") === id ? query.get("expectedBuildId") : null;
  const available = past.some((b) => b.id === id);
  if (!past.length && !id) return null;
  return (
    <section className="card">
      <h3 id="compare-builds" tabIndex={-1}>
        Compare builds
      </h3>
      {id && !available && (
        <p role="status">The requested comparison is no longer available.</p>
      )}
      <label>
        Compare with active build{" "}
        <select
          value={available ? id : ""}
          disabled={!past.length}
          onChange={(e) => setId(e.target.value)}
        >
          <option value="">Select a build</option>
          {past.map((b) => (
            <option key={b.id} value={b.id}>
              {new Date(b.createdAt).toLocaleString()} · {b.id.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
      {available && (
        <Compare
          key={id + builds.find((b) => b.active)?.id}
          id={id}
          expectedBuildId={expectedBuildId}
        />
      )}
    </section>
  );
}
