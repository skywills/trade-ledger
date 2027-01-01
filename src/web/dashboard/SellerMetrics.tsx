import { useId } from "react";
import { formatCount, formatMoney } from "../../shared/money.js";
import type {
  SellerAnalytics,
  SellerBucket,
  SellerCohort,
  SellerSide,
} from "../../shared/options.js";
import { pnlClass, TableScroll } from "../components.js";
import { Link } from "../navigation.js";
import { rate } from "./KpiCards.js";

type Reason = SellerAnalytics["coverage"]["exclusions"][number]["reason"];

const REASONS: Record<Reason, string> = {
  multi_leg:
    "used more than one contract (spreads and other multi-leg strategies)",
  mixed_direction: "both bought and sold to open",
  missing_right: "had no put or call type",
  missing_strike: "had no strike",
  missing_multiplier: "had no contract multiplier",
  no_opening_credit: "received no net premium at open",
};

const plural = (n: number, one: string, many = `${one}s`) =>
  `${formatCount(n)} ${n === 1 ? one : many}`;

function tradeHref(id: string, buildId?: string | null) {
  return `/strategies/${encodeURIComponent(id)}${buildId ? `?expectedBuildId=${encodeURIComponent(buildId)}` : ""}`;
}
function Cohort({
  title,
  group,
  currency,
  buildId,
  description,
}: {
  title: string;
  group: SellerCohort;
  currency: string;
  buildId?: string | null | undefined;
  description: string;
}) {
  const money = (v: string | null) => formatMoney(v, currency);
  return (
    <article className="dashboard-panel">
      <h4>
        {title} · {group.trades}
      </h4>
      <p>{description}</p>
      <p>
        Opening credit {money(group.credit)} · P&amp;L {money(group.pnl)} (
        {group.eligible} known) · Return {rate(group.returnPct)} on{" "}
        {money(group.capital)} ({group.priced} of {group.trades} with known
        capital and P&amp;L)
      </p>
      {group.trades > 0 && (
        <details>
          <summary>View trades</summary>
          <TableScroll label={title}>
            <table aria-label={title}>
              <thead>
                <tr>
                  {["Trade", "Closed", "Credit", "P&L", "Capital"].map(
                    (label) => (
                      <th key={label}>{label}</th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {group.rows.map((r) => (
                  <tr key={`${r.strategyId}-${r.unitId}`}>
                    <td>
                      <Link to={tradeHref(r.strategyId, buildId)}>
                        {r.account} · {r.underlying} · {r.kind}
                      </Link>
                    </td>
                    <td>{r.closed}</td>
                    <td>{money(r.credit)}</td>
                    <td>{money(r.pnl)}</td>
                    <td>{money(r.capital)}</td>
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
function BucketTable({
  buildId,
  title,
  first,
  note,
  rows,
  currency,
  swatches = false,
}: {
  buildId?: string | null | undefined;
  title: string;
  first: string;
  note: string;
  rows: readonly SellerBucket[];
  currency: string;
  swatches?: boolean;
}) {
  const unknown = rows.reduce((n, r) => n + r.trades - r.eligible, 0);
  return (
    <>
      <TableScroll label={`${title} scroll`}>
        <table aria-label={title}>
          <thead>
            <tr>
              <th scope="col">{first}</th>
              <th scope="col">Trades</th>
              <th scope="col">Win rate</th>
              <th scope="col">P&amp;L ({currency})</th>
              <th scope="col">Premium kept</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">
                  {swatches && (
                    <span
                      className={`seller-swatch seller-${r.key}`}
                      aria-hidden="true"
                    />
                  )}
                  {r.label}
                </th>
                <td>
                  {r.members?.length ? (
                    <details>
                      <summary>{formatCount(r.trades)}</summary>
                      <ul>
                        {r.members.map((m) => (
                          <li key={`${m.strategyId}-${m.unitId}`}>
                            <Link to={tradeHref(m.strategyId, buildId)}>
                              {m.label}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : (
                    formatCount(r.trades)
                  )}
                </td>
                <td>{rate(r.winRatePct)}</td>
                <td className={pnlClass(r.pnl)}>
                  {formatMoney(r.pnl, currency)}
                </td>
                <td>{rate(r.capturePct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="dashboard-muted">
        {note}
        {unknown > 0 &&
          ` ${plural(unknown, "trade has", "trades have")} no P&L on the selected basis and ${unknown === 1 ? "is" : "are"} left out of win rate and P&L.`}
      </p>
    </>
  );
}

function OutcomeBar({ rows }: { rows: readonly SellerBucket[] }) {
  const shown = rows.filter((r) => r.trades > 0);
  if (!shown.length) return null;
  return (
    <div
      className="seller-outcome-bar"
      role="img"
      aria-label={`Outcome mix: ${shown.map((r) => `${r.label} ${r.trades}`).join(", ")}`}
    >
      {shown.map((r) => (
        <span
          key={r.key}
          className={`seller-${r.key}`}
          style={{ flexGrow: r.trades }}
          title={`${r.label}: ${r.trades}`}
        />
      ))}
    </div>
  );
}

function SideRow({
  label,
  against,
  side,
  currency,
}: {
  label: string;
  against: string;
  side: SellerSide;
  currency: string;
}) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{formatCount(side.trades)}</td>
      <td>{formatMoney(side.premium, currency)}</td>
      <td>
        {side.base === null
          ? "Unavailable"
          : `${formatMoney(side.base, currency)} ${against}`}
      </td>
      <td>{rate(side.returnPct)}</td>
      <td>{rate(side.annualisedPct)}</td>
    </tr>
  );
}

function sameDayNote(side: SellerSide): string {
  const n = side.sameDay.trades;
  return n
    ? ` ${plural(n, "same-day close")} (${rate(side.sameDay.returnPct)} return) ${n === 1 ? "is" : "are"} left unannualised.`
    : "";
}

function Coverage({ coverage }: { coverage: SellerAnalytics["coverage"] }) {
  const { candidates, included, exclusions } = coverage;
  return (
    <p className="dashboard-muted seller-coverage">
      <strong>
        Covers {formatCount(included)} of {formatCount(candidates)} closed short
        option trades.
      </strong>{" "}
      {exclusions.length > 0 &&
        `Left out: ${exclusions.map((e) => `${formatCount(e.count)} ${REASONS[e.reason]}`).join("; ")}. `}
      The single-leg totals use call notional. Linked covered calls also appear
      below. Do not add their results twice.
    </p>
  );
}

export function SellerMetrics({
  data,
  currency,
}: {
  data: SellerAnalytics;
  currency: string;
}) {
  const heading = useId();
  const money = (v: string | null) => formatMoney(v, currency);
  const { puts, calls, capture, feeDrag } = data;
  const tiles = [
    [
      "Return on collateral",
      rate(puts.returnPct),
      `Net premium received ÷ (strike × multiplier × contracts), across ${plural(puts.trades, "short put")}.`,
    ],
    [
      "Annualised yield",
      rate(puts.annualisedPct),
      `Return on collateral scaled to 365 days by days held, across ${plural(puts.annualisedTrades, "short put")}.${sameDayNote(puts)}`,
    ],
    [
      "Premium capture",
      rate(capture.pct),
      `Kept ${money(capture.kept)} of ${money(capture.collected)} collected, after buybacks.`,
    ],
    [
      "Fee drag",
      rate(feeDrag.pct),
      `Commission and taxes ÷ gross premium, across ${plural(feeDrag.trades, "trade")}.${feeDrag.missing ? ` ${plural(feeDrag.missing, "trade")} without commission or proceeds left out.` : ""}`,
    ],
  ] as const;
  return (
    <section className="seller-metrics" aria-labelledby={heading}>
      <div className="dashboard-panel-heading">
        <h3 id={heading}>Selling options</h3>
        <span className="dashboard-unit">
          {currency} · {plural(data.total.trades, "closed trade")}
        </span>
      </div>
      <div className="dashboard-kpis">
        {tiles.map(([label, value, note]) => (
          <article key={label} className="dashboard-kpi">
            <span className="dashboard-kpi-label">{label}</span>
            <strong>{value}</strong>
            <span className="dashboard-muted">{note}</span>
          </article>
        ))}
      </div>
      {data.total.trades === 0 ? (
        <p>No closed single-leg short options in this selection.</p>
      ) : (
        <>
          <div className="dashboard-two-column">
            <article className="dashboard-panel">
              <h4>Outcome mix</h4>
              <OutcomeBar rows={data.outcomes} />
              <BucketTable
                buildId={data.buildId}
                title="Outcome mix"
                first="How it closed"
                rows={data.outcomes}
                currency={currency}
                swatches
                note="By the closing event. Premium kept is premium collected less buyback cost, as a share of premium collected."
              />
            </article>
            <article className="dashboard-panel">
              <h4>Return by side</h4>
              <TableScroll label="Return by side scroll">
                <table aria-label="Return by side">
                  <thead>
                    <tr>
                      <th scope="col">Side</th>
                      <th scope="col">Trades</th>
                      <th scope="col">Premium</th>
                      <th scope="col">Against</th>
                      <th scope="col">Return</th>
                      <th scope="col">Annualised</th>
                    </tr>
                  </thead>
                  <tbody>
                    <SideRow
                      label="Short puts"
                      against="collateral"
                      side={puts}
                      currency={currency}
                    />
                    <SideRow
                      label="Short calls"
                      against="notional"
                      side={calls}
                      currency={currency}
                    />
                  </tbody>
                </table>
              </TableScroll>
              <p className="dashboard-muted">
                Short puts: return on collateral. Short calls: Premium ÷
                notional (strike × multiplier × contracts), which is not
                collateral. Annualised figures weight each trade by capital and
                days held.{sameDayNote(calls)}
              </p>
            </article>
          </div>
          <div className="dashboard-two-column">
            <article className="dashboard-panel">
              <h4>Days to expiry at open</h4>
              <BucketTable
                buildId={data.buildId}
                title="Days to expiry at open"
                first="Days"
                rows={data.dte}
                currency={currency}
                note="Calendar days from the first opening trade date to expiry."
              />
            </article>
            <article className="dashboard-panel">
              <h4>Day of week opened</h4>
              <BucketTable
                buildId={data.buildId}
                title="Day of week opened"
                first="Day"
                rows={data.weekdays}
                currency={currency}
                note="By the trade date of the first opening fill."
              />
            </article>
          </div>
        </>
      )}
      <Coverage coverage={data.coverage} />
      {data.verticals && (
        <Cohort
          title="Credit verticals"
          buildId={data.buildId}
          currency={currency}
          group={data.verticals}
          description="Closed bull puts and bear calls. Return is realized P&L divided by strike width × multiplier × contracts less opening credit. Unverified protection and assignments have no risk estimate."
        />
      )}
      {data.coveredCalls && (
        <Cohort
          title="Covered calls"
          buildId={data.buildId}
          currency={currency}
          group={data.coveredCalls}
          description="Option P&L only, divided by the allocated purchase cost of linked shares. Requires uninterrupted, unambiguous coverage. Repeated calls can reuse the same shares."
        />
      )}
    </section>
  );
}
