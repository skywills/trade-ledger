import "./roll-chain.css";
import { formatCount, UNAVAILABLE } from "../../shared/money.js";
import type {
  RollChainSummary as ChainSummary,
  RollOutcome,
} from "../../shared/rolls.js";
import { Money, pnlClass } from "../components.js";
import { rate } from "../dashboard/KpiCards.js";
import { enumLabel } from "../labels.js";
import { type RollChainSummaryQuery, useRollChainSummary } from "./roll-api.js";
import { Fact, LoadError, plural } from "./roll-chain-parts.js";

function OutcomeRow({
  label,
  outcome,
  currency,
}: {
  label: string;
  outcome: RollOutcome;
  currency: string;
}) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{formatCount(outcome.closed)}</td>
      <td>{formatCount(outcome.eligible)}</td>
      <td>{rate(outcome.winRatePct)}</td>
      <td className={pnlClass(outcome.pnl)}>
        <Money value={outcome.pnl} currency={currency} />
      </td>
      <td className={pnlClass(outcome.averagePnl)}>
        <Money value={outcome.averagePnl} currency={currency} />
      </td>
    </tr>
  );
}

/** Analytics summary of all chains, with rolled against unrolled outcomes. */
export function RollChainSummaryView({ summary }: { summary: ChainSummary }) {
  const currency = summary.currency ?? "";
  return (
    <section
      className="roll-chain roll-summary"
      aria-label="Rolled trades"
      data-testid="roll-chain-summary"
    >
      <header className="roll-chain-heading">
        <h3>Rolled trades</h3>
        <p className="roll-muted">
          {[currency, enumLabel(summary.basis)].filter(Boolean).join(" · ")}{" "}
          results
        </p>
      </header>
      {summary.chains === 0 ? (
        <p className="roll-muted">
          No rolled trades in this selection. A roll is a close and an open in
          one order, or two trades joined by a roll correction.
        </p>
      ) : (
        <>
          <dl className="roll-facts">
            <Fact label="Roll chains">
              {formatCount(summary.chains)}
              <small>
                {" "}
                {formatCount(summary.openChains)} open ·{" "}
                {formatCount(summary.closedChains)} closed
                {summary.unresolvedChains
                  ? ` · ${formatCount(summary.unresolvedChains)} need review`
                  : ""}
              </small>
            </Fact>
            <Fact label="Average rolls per chain">
              {summary.averageRolls === null
                ? UNAVAILABLE
                : Number(summary.averageRolls).toFixed(1)}
              <small> longest {formatCount(summary.longestChain)}</small>
            </Fact>
            <Fact label="Net credit from rolling">
              <span className={pnlClass(summary.netCredit)}>
                <Money value={summary.netCredit} currency={currency} delta />
              </span>
              <small>
                {" "}
                {formatCount(summary.rollsPriced)} of{" "}
                {plural(summary.totalRolls, "roll")} priced
              </small>
            </Fact>
          </dl>
          <div className="roll-summary-table">
            <table>
              <caption className="sr-only">
                Outcome of rolled and unrolled closed option trades
              </caption>
              <thead>
                <tr>
                  <th scope="col">Trades</th>
                  <th scope="col">Closed</th>
                  <th scope="col">With result</th>
                  <th scope="col">Win rate</th>
                  <th scope="col">Result</th>
                  <th scope="col">Average</th>
                </tr>
              </thead>
              <tbody>
                <OutcomeRow
                  label="Rolled"
                  outcome={summary.rolled}
                  currency={currency}
                />
                <OutcomeRow
                  label="Not rolled"
                  outcome={summary.unrolled}
                  currency={currency}
                />
              </tbody>
            </table>
          </div>
          <p className="roll-muted">
            A rolled trade is a whole closed chain; trades not rolled are closed
            option trades outside any chain. Rolls inside a combined trade use
            the original legs.
          </p>
        </>
      )}
    </section>
  );
}

/** Fetching wrapper for the analytics summary; pass the dashboard's filters. */
export function RollChainSummary({ query }: { query: RollChainSummaryQuery }) {
  const state = useRollChainSummary(query);
  if (state.status === "error")
    return <LoadError what="rolled trades" onRetry={state.reload} />;
  return state.data ? <RollChainSummaryView summary={state.data} /> : null;
}
