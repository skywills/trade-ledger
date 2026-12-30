import { useId, useState } from "react";
import type {
  CashCategory,
  CategoryTotal,
  CurrencyIncome,
  IncomeCoverage,
  IncomeQuery,
  IncomeResponse,
  IncomeUnderlying,
} from "../../shared/income.js";
import { formatCount } from "../../shared/money.js";
import {
  ErrorPanel,
  Loading,
  Money,
  pnlClass,
  TableScroll,
} from "../components.js";
import { headlineKeys } from "./BreakdownTable.js";
import { AnalyticsChart } from "./Charts.js";
import { useIncome } from "./income-api.js";
import "./income.css";

const LABELS: Readonly<Record<CashCategory, string>> = {
  dividend: "Dividends",
  payment_in_lieu: "Payments in lieu",
  withholding_tax: "Withholding tax",
  interest: "Interest",
  fee: "Fees",
  deposit_withdrawal: "Deposits & withdrawals",
  other: "Unclassified",
};
const INCOME_CARDS = [
  "dividend",
  "payment_in_lieu",
  "withholding_tax",
  "interest",
  "fee",
] as const satisfies readonly CashCategory[];
const HEADLINE_ROWS = 10;

function rowsLabel(count: number): string {
  return `${formatCount(count)} ${count === 1 ? "row" : "rows"}`;
}

function CategoryCard({
  total,
  currency,
}: {
  total: CategoryTotal;
  currency: string;
}) {
  const split = total.credits !== null && total.debits !== null;
  const capital = total.category === "deposit_withdrawal";
  return (
    <div
      className={`dashboard-kpi${capital ? " income-card-capital" : ""}`}
      data-testid={`income-${total.category}`}
    >
      <span className="dashboard-kpi-label">{LABELS[total.category]}</span>
      <strong>
        {total.count ? <Money value={total.total} currency={currency} /> : "—"}
      </strong>
      <span className="dashboard-kpi-detail">
        {total.count ? rowsLabel(total.count) : "None recorded"}
        {split && (
          <>
            {" · in "}
            <Money value={total.credits} currency={currency} />
            {" · out "}
            <Money value={total.debits} currency={currency} />
          </>
        )}
        {capital && " · Not counted as income"}
      </span>
    </div>
  );
}

function MonthTable({ income }: { income: CurrencyIncome }) {
  const title = `Cash activity by month (${income.currency})`;
  const cell = (value: string | null) => (
    <td className={pnlClass(value)}>
      {value === null ? (
        "—"
      ) : (
        <Money value={value} currency={income.currency} />
      )}
    </td>
  );
  return (
    <article className="dashboard-panel">
      <div className="dashboard-panel-heading">
        <h3>Cash activity by month</h3>
        <span className="dashboard-unit">{income.currency}</span>
      </div>
      <TableScroll label={`${title} scroll`}>
        <table className="income-table" aria-label={title}>
          <thead>
            <tr>
              <th scope="col">Month</th>
              {INCOME_CARDS.map((category) => (
                <th scope="col" key={category}>
                  {LABELS[category]}
                </th>
              ))}
              <th scope="col">Net income</th>
              <th scope="col">{LABELS.deposit_withdrawal}</th>
              <th scope="col">{LABELS.other}</th>
            </tr>
          </thead>
          <tbody>
            {income.byMonth.map((month) => (
              <tr key={month.month}>
                <th scope="row">{month.month}</th>
                {cell(month.dividend)}
                {cell(month.payment_in_lieu)}
                {cell(month.withholding_tax)}
                {cell(month.interest)}
                {cell(month.fee)}
                {cell(month.netIncome)}
                {cell(month.deposit_withdrawal)}
                {cell(month.other)}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="dashboard-muted">
        A dash means no rows of that kind in the month. Deposits, withdrawals
        and unclassified rows are listed for reference and are not part of net
        income.
      </p>
    </article>
  );
}

/** Rows shown before expanding: the best and worst by net dividend. */
export function headlineUnderlyings(
  rows: readonly IncomeUnderlying[],
  limit = HEADLINE_ROWS,
): Set<string> | null {
  return headlineKeys(
    rows.map((row) => ({
      key: row.underlying ?? "",
      label: row.underlying ?? "",
      closed: row.count,
      eligible: row.count,
      missing: 0,
      wins: 0,
      losses: 0,
      breakeven: 0,
      pnl: row.net,
      winRatePct: null,
    })),
    limit,
  );
}

function UnderlyingTable({ income }: { income: CurrencyIncome }) {
  const [showAll, setShowAll] = useState(false);
  const tableId = useId();
  const title = `Dividends by underlying (${income.currency})`;
  const rows = income.byUnderlying;
  const headline = headlineUnderlyings(rows);
  const visible =
    headline && !showAll
      ? rows.filter((row) => headline.has(row.underlying ?? ""))
      : rows;
  const money = (value: string | null) =>
    value === null ? "—" : <Money value={value} currency={income.currency} />;
  return (
    <article className="dashboard-panel dashboard-breakdown">
      <div className="dashboard-panel-heading">
        <h3>Dividends by underlying</h3>
        <span className="dashboard-unit">{income.currency}</span>
      </div>
      {rows.length ? (
        <TableScroll label={`${title} scroll`}>
          <table className="income-table" aria-label={title} id={tableId}>
            <thead>
              <tr>
                <th scope="col">Underlying</th>
                <th scope="col">Dividends</th>
                <th scope="col">Withholding tax</th>
                <th scope="col">Net</th>
                <th scope="col">Rows</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.underlying ?? ""}>
                  <th scope="row">{row.underlying ?? "No instrument named"}</th>
                  <td>{money(row.dividends)}</td>
                  <td>{money(row.withholdingTax)}</td>
                  <td className={pnlClass(row.net)}>{money(row.net)}</td>
                  <td>{formatCount(row.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : (
        <p className="dashboard-muted">No dividend rows match these filters.</p>
      )}
      {headline && (
        <div className="dashboard-breakdown-more">
          <span className="dashboard-muted" aria-live="polite">
            {showAll
              ? `Showing all ${rows.length}.`
              : `Showing the ${HEADLINE_ROWS} largest and ${HEADLINE_ROWS} smallest of ${rows.length} by net dividend.`}
          </span>
          <button
            type="button"
            className="dashboard-text-button"
            aria-expanded={showAll}
            aria-controls={tableId}
            onClick={() => setShowAll((all) => !all)}
          >
            {showAll ? "Show fewer" : `Show all ${rows.length}`}
            <span className="sr-only"> in {title}</span>
          </button>
        </div>
      )}
    </article>
  );
}

function CurrencySection({ income }: { income: CurrencyIncome }) {
  const totals = new Map(income.categories.map((c) => [c.category, c]));
  const capital = totals.get("deposit_withdrawal");
  return (
    <section
      className="income-section"
      aria-label={`${income.currency} income`}
    >
      <h3 className="income-currency">{income.currency}</h3>
      <div className="dashboard-kpis income-cards">
        <div
          className="dashboard-kpi dashboard-kpi-primary"
          data-testid="income-net"
        >
          <span className="dashboard-kpi-label">Net income</span>
          <strong>
            <Money value={income.netIncome} currency={income.currency} />
          </strong>
          <span className="dashboard-kpi-detail">
            {income.currency} · dividends, payments in lieu and interest, less
            withholding tax and fees
          </span>
        </div>
        {INCOME_CARDS.map((category) => {
          const total = totals.get(category);
          return total ? (
            <CategoryCard
              key={category}
              total={total}
              currency={income.currency}
            />
          ) : null;
        })}
        {capital && <CategoryCard total={capital} currency={income.currency} />}
      </div>
      <AnalyticsChart
        title="Monthly net income"
        currency={income.currency}
        variant="bar"
        signLabels={["Net income month", "Net cost month"]}
        points={income.byMonth.map((month) => ({
          key: month.month,
          label: month.month,
          value: month.netIncome,
        }))}
      />
      <MonthTable income={income} />
      <UnderlyingTable income={income} />
    </section>
  );
}

function CoverageNote({ coverage }: { coverage: IncomeCoverage }) {
  return (
    <article
      className="dashboard-panel income-coverage"
      data-testid="income-coverage"
    >
      <div className="dashboard-panel-heading">
        <h3>Coverage</h3>
      </div>
      <p>
        {formatCount(coverage.classified)} of {formatCount(coverage.total)}{" "}
        Statement of Funds cash rows are classified. Trade (BUY/SELL) rows and
        matched option settlements are already in your trades and are not listed
        here.
      </p>
      <ul>
        {coverage.other > 0 && (
          <li>
            {rowsLabel(coverage.other)} unclassified and not counted as income:{" "}
            {coverage.otherCodes.map((entry, index) => (
              <span key={entry.code}>
                {index > 0 && ", "}
                <code>{entry.code || "(no code)"}</code> ×
                {formatCount(entry.count)} (
                {entry.meaning ?? "not in IBKR's activity code reference"})
              </span>
            ))}
            .
          </li>
        )}
        {coverage.ambiguous > 0 && (
          <li>
            {rowsLabel(coverage.ambiguous)} ambiguous and left out of every
            total: the same payment appears more than once without a matching
            Transaction ID. Export the Transaction ID field or exclude the
            overlapping import.
          </li>
        )}
        {coverage.invalid > 0 && (
          <li>
            {rowsLabel(coverage.invalid)} left out because the amount, account,
            currency or date could not be read.
          </li>
        )}
        {coverage.restated > 0 && (
          <li>
            {rowsLabel(coverage.restated)} left out as base-currency
            restatements of rows already listed in their own currency.
          </li>
        )}
      </ul>
    </article>
  );
}

/** Presentational income view; exported for rendering without a request. */
export function IncomeView({ data }: { data: IncomeResponse }) {
  if (!data.coverage.total)
    return (
      <article className="dashboard-panel" data-testid="income-empty">
        <p>
          No Statement of Funds cash rows match these filters. Income is
          unavailable until an Activity Flex report that includes the Statement
          of Funds section is imported and a full rebuild has run.
        </p>
      </article>
    );
  return (
    <div className="income" data-testid="income">
      {data.currencies.map((income) => (
        <CurrencySection key={income.currency} income={income} />
      ))}
      {!data.currencies.length && (
        <article className="dashboard-panel">
          <p>
            Income is unavailable: none of the matching rows could be counted.
          </p>
        </article>
      )}
      <CoverageNote coverage={data.coverage} />
    </div>
  );
}

/**
 * Income tab body. `query` takes the dashboard's account, currency and date
 * filters; currencies are never added together.
 */
export function Income({ query }: { query: IncomeQuery }) {
  const remote = useIncome(query);
  if (remote.status === "loading") return <Loading label="Loading income…" />;
  if (!remote.data)
    return (
      <ErrorPanel
        message={remote.error?.message ?? "Unable to load income."}
        onRetry={remote.reload}
      />
    );
  return (
    <div aria-busy={remote.refreshing}>
      <IncomeView data={remote.data} />
    </div>
  );
}
