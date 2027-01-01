import { Decimal } from "decimal.js";
import { useState } from "react";
import type { Exposure } from "../../shared/exposure.js";
import { formatMoney } from "../../shared/money.js";
import { TableScroll } from "../components.js";
import { enumLabel } from "../labels.js";
import { Link } from "../navigation.js";
import { rate } from "./KpiCards.js";

const D = Decimal.clone({ precision: 80 });
const limits = ["underlying", "week", "budget"] as const;
type Limit = (typeof limits)[number];
const labels = {
  underlying: "Underlying limit (%)",
  week: "Expiry week limit (%)",
  budget: "Assignment cash budget",
};
function read(key: string) {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
function limit(raw: string, key: Limit) {
  if (!/^\d{1,24}(\.\d{1,8})?$/.test(raw)) return null;
  const value = new D(raw);
  return key === "budget" || value.lte(100) ? value : null;
}
const week = (v: string) => (v === "none" ? "Unknown expiry" : v);

export function ExposurePanel({
  data,
  account,
  buildId,
}: {
  data: Exposure;
  account: string | undefined;
  buildId: string | null;
}) {
  const { currency, total, assignments } = data;
  const money = (v: string | null) => formatMoney(v, currency);
  const scope = JSON.stringify(["exposure", currency, account]);
  const [inputs, setInputs] = useState(() => ({
    underlying: read(`${scope}underlying`),
    week: read(`${scope}week`),
    budget: read(`${scope}budget`),
  }));
  const [excluded, setExcluded] = useState<string[]>([]);
  const puts = assignments.filter((r) => r.cash !== "0" || r.added !== "0");
  const calls = assignments.filter((r) => r.calls !== "0");
  const selected = puts.filter((r) => !excluded.includes(r.underlying));
  const holdings = new Map<string, InstanceType<typeof D>>();
  for (const r of assignments) {
    const qty = excluded.includes(r.underlying) ? r.held : r.after;
    if (qty !== null)
      holdings.set(
        r.underlying,
        new D(qty).plus(holdings.get(r.underlying) ?? 0),
      );
  }
  const largest = selected.some((r) => r.after === null)
    ? undefined
    : [...holdings]
        .filter(([, q]) => q.gt(0))
        .sort((a, b) => b[1].cmp(a[1]))[0];
  const cost = selected.some((r) => r.cash === null)
    ? null
    : selected.reduce((s, r) => s.plus(r.cash ?? 0), new D(0));
  const budget = limit(inputs.budget, "budget");
  const alerts: string[] = [];
  for (const key of ["underlying", "week"] as const) {
    const threshold = limit(inputs[key], key);
    if (!threshold) continue;
    for (const row of key === "week" ? data.weeks : data.underlyings)
      if (row.sharePct !== null && new D(row.sharePct).gt(threshold))
        alerts.push(
          `${key === "week" ? `Week of ${week(row.key)}` : row.key} exceeds ${threshold.toFixed()}% (${rate(row.sharePct)}).`,
        );
  }
  if (budget && total.obligation !== null && budget.lt(total.obligation))
    alerts.push(
      `All puts exceed the budget by ${money(new D(total.obligation).minus(budget).toFixed())} ${currency}.`,
    );
  for (const r of calls)
    if (r.shortfall !== null && new D(r.shortfall).gt(0))
      alerts.push(
        `${r.account} · ${r.underlying} needs ${r.shortfall} more shares for calls without recognized spread protection. An uncovered short call can have unlimited loss.`,
      );
  function breakdown(title: string, rows: Exposure["weeks"], byWeek = false) {
    return (
      <TableScroll label={title}>
        <table aria-label={title}>
          <thead>
            <tr>
              <th>{byWeek ? "Week of" : "Underlying"}</th>
              <th>Contracts</th>
              <th>Short premium</th>
              <th>Put obligation</th>
              <th>Share</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">{byWeek ? week(r.key) : r.key}</th>
                <td>{r.contracts}</td>
                <td>{money(r.premium)}</td>
                <td>{money(r.obligation)}</td>
                <td>
                  {r.sharePct === null ? (
                    "—"
                  ) : (
                    <>
                      <meter
                        min="0"
                        max="100"
                        value={r.sharePct}
                        aria-label={r.key}
                      />{" "}
                      {rate(r.sharePct)}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    );
  }
  return (
    <article
      className="dashboard-panel exposure"
      aria-label={`Portfolio exposure ${currency}`}
    >
      <div className="dashboard-panel-heading">
        <h3>Portfolio exposure</h3>
        <span className="dashboard-unit">
          {account ?? "All accounts"} · {currency}
        </span>
      </div>
      <p className="dashboard-muted">
        All recorded holdings for this account selection and currency,
        regardless of contract or date filters. Short puts include spread legs.
        Assignment cash and theoretical losses overlap. Keep these figures
        separate. Estimates exclude live prices and margin.
      </p>
      <div className="dashboard-secondary-kpis">
        <div>
          <span>Option contracts</span>
          <strong>{total.contracts}</strong>
        </div>
        <div>
          <span>Gross put obligation</span>
          <strong>{money(total.obligation)}</strong>
        </div>
        <div>
          <span>Opening short premium</span>
          <strong>{money(total.premium)}</strong>
        </div>
        {calls.length > 0 && (
          <div>
            <span>Share-backed call strike value</span>
            <strong>{money(data.coveredValue)}</strong>
          </div>
        )}
        <div>
          <span>Matched spread loss at expiry</span>
          <strong>
            {data.spreadLoss === null ? "—" : money(data.spreadLoss)}
          </strong>
        </div>
      </div>
      {data.expired +
        data.unresolved +
        data.missingTerms +
        data.unpriced.length >
        0 && (
        <p className="dashboard-warning">
          Check coverage · {data.expired} past-expiry contracts still included ·{" "}
          {data.unresolved} unattributed holdings omitted · {data.missingTerms}{" "}
          contracts with incomplete terms · {data.unpriced.length} long or
          multi-leg strategies without a loss estimate.
        </p>
      )}
      {data.unpriced.length > 0 && (
        <details>
          <summary>Strategies without a loss estimate</summary>
          <ul>
            {data.unpriced.map((r) => (
              <li key={r.id}>
                <Link
                  to={`/strategies/${encodeURIComponent(r.id)}?expectedBuildId=${encodeURIComponent(buildId ?? "")}`}
                >
                  {r.label}
                </Link>{" "}
                · {r.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div aria-live="polite">
        {alerts.length > 0 && (
          <ul className="dashboard-warning">
            {alerts.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        )}
      </div>
      <details>
        <summary>Concentration and warning limits</summary>
        <p className="dashboard-muted">
          Shares of gross put obligations. Leave limits blank to turn them off.
          Settings apply to this account selection and currency for this browser
          tab.
        </p>
        <div className="dashboard-filter-row">
          {limits.map((key) => {
            const invalid = !!inputs[key] && !limit(inputs[key], key);
            return (
              <label key={key}>
                {labels[key]}
                <input
                  inputMode="decimal"
                  value={inputs[key]}
                  aria-invalid={invalid}
                  placeholder="Off"
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    setInputs({ ...inputs, [key]: raw });
                    try {
                      sessionStorage.setItem(scope + key, raw);
                    } catch {
                      /* Keep in memory when storage is disabled. */
                    }
                  }}
                />
                {invalid && (
                  <span>
                    {key === "budget"
                      ? "Enter a nonnegative amount."
                      : "Enter 0 to 100."}
                  </span>
                )}
              </label>
            );
          })}
        </div>
        <h4>By underlying</h4>
        {breakdown("Underlying concentration", data.underlyings)}
        <h4>By expiration week</h4>
        {breakdown("Expiration concentration", data.weeks, true)}
      </details>
      {puts.length > 0 && (
        <details>
          <summary>Assignment simulator</summary>
          <p className="dashboard-muted">
            Assumes physical delivery at the recorded multiplier for every
            selected short put, before any long exercise. Verify settlement and
            adjusted contracts. Entry per new share deducts the short put
            premium only. This scenario leaves the journal unchanged.
          </p>
          <div className="action-row">
            {[...new Set(puts.map((r) => r.underlying))].sort().map((name) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={!excluded.includes(name)}
                  onChange={() =>
                    setExcluded((prev) =>
                      prev.includes(name)
                        ? prev.filter((x) => x !== name)
                        : [...prev, name],
                    )
                  }
                />{" "}
                {name}
              </label>
            ))}
          </div>
          <p role="status">
            Cash required{" "}
            <strong>
              {money(cost?.toFixed() ?? null)} {currency}
            </strong>
            {cost &&
              budget &&
              ` · ${budget.lt(cost) ? "Shortfall" : "Remaining budget"} ${money(budget.minus(cost).abs().toFixed())}`}
          </p>
          {largest && (
            <p>
              Largest position by share count after assignment · {largest[0]} (
              {largest[1].toFixed()} shares)
            </p>
          )}
          <TableScroll label="Assignment scenario">
            <table aria-label="Assignment scenario">
              <thead>
                <tr>
                  {[
                    "Account",
                    "Underlying",
                    "Held",
                    "New shares",
                    "After assignment",
                    "Cash required",
                    "Entry / new share",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {selected
                  .slice()
                  .sort((a, b) => new D(b.after ?? 0).cmp(a.after ?? 0))
                  .map((r) => (
                    <tr key={JSON.stringify([r.account, r.underlying])}>
                      <td>{r.account}</td>
                      <th scope="row">{r.underlying}</th>
                      <td>{r.held}</td>
                      <td>{r.added ?? "—"}</td>
                      <td>{r.after ?? "—"}</td>
                      <td>{money(r.cash)}</td>
                      <td>{money(r.entry)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </TableScroll>
        </details>
      )}
      {calls.length > 0 && (
        <details>
          <summary>Call coverage</summary>
          <p className="dashboard-muted">
            Shares are compared once per account and underlying across all
            expirations. Matched call spreads are excluded. Other hedges and
            broker reservations may change actual coverage.
          </p>
          <p>
            Share-backed strike value · {money(data.coveredValue)} {currency}. A
            total is shown only when shares cover all remaining calls.
          </p>
          <TableScroll label="Call coverage">
            <table aria-label="Call coverage">
              <thead>
                <tr>
                  {[
                    "Account",
                    "Underlying",
                    "Shares held",
                    "Required",
                    "Backed by shares",
                    "Coverage",
                    "Shortfall",
                    "Strike value",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {calls.map((r) => (
                  <tr key={JSON.stringify([r.account, r.underlying])}>
                    <td>{r.account}</td>
                    <th scope="row">{r.underlying}</th>
                    <td>{r.held}</td>
                    <td>{r.calls ?? "—"}</td>
                    <td>{r.covered ?? "—"}</td>
                    <td>{rate(r.coveragePct)}</td>
                    <td>{r.shortfall ?? "—"}</td>
                    <td>{money(r.callStrikeValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </details>
      )}
      {data.strategies.length > 0 && (
        <details>
          <summary>Defined risk by strategy</summary>
          <p className="dashboard-muted">
            Estimates use remaining opening cash and assume intact legs through
            expiration. Early assignment, adjustments and execution costs can
            change the outcome. Standalone long option cost ·{" "}
            {data.longCost === null ? "—" : money(data.longCost)}
          </p>
          <TableScroll label="Defined risk">
            <table aria-label="Defined risk">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Underlying</th>
                  <th>Strategy</th>
                  <th>Theoretical maximum loss</th>
                </tr>
              </thead>
              <tbody>
                {data.strategies.map((r) => (
                  <tr key={r.id}>
                    <td>{r.account}</td>
                    <td>{r.underlying}</td>
                    <td>
                      <Link
                        to={`/strategies/${encodeURIComponent(r.id)}?expectedBuildId=${encodeURIComponent(buildId ?? "")}`}
                      >
                        {enumLabel(r.kind)}
                      </Link>
                    </td>
                    <td>{money(r.loss)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </details>
      )}
    </article>
  );
}
