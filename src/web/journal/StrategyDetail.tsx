import "./journal.css";
import { type KeyboardEvent, useMemo, useState } from "react";
import { type Execution, StrategyDetailSchema, useJson } from "../api.js";
import {
  BuildBadge,
  ErrorPanel,
  Loading,
  Money,
  TableScroll,
} from "../components.js";
import { enumLabel } from "../labels.js";
import { LifecycleListSchema } from "../lifecycles/api.js";
import { Link, useLocation } from "../navigation.js";
import { DecisionEditor } from "../review/DecisionEditor.js";
import { DecisionHistory } from "../review/DecisionHistory.js";
import { formatTradeTime } from "../transactions/format.js";
import { collectActualExpiries } from "./expiries.js";
import { MergedEntries } from "./MergedEntries.js";
import { RollChain } from "./RollChain.js";
import { StrategyNotes } from "./StrategyNotes.js";
import { StrategyTags } from "./StrategyTags.js";

const TABS = ["Summary", "Allocations", "Lots", "History"] as const;
type Tab = (typeof TABS)[number];

/** A transaction named the way the ledger shows it, not by its storage key. */
function executionLabel(execution: Execution | undefined, key: string): string {
  if (execution === undefined) return key;
  return `${execution.instrument.symbol} · ${formatTradeTime(execution.rawDateTime || execution.date)}`;
}

function sourceTarget(execution: Execution | undefined): string | null {
  const source = execution?.sources[0];
  if (source === undefined) return null;
  return `/imports?import=${encodeURIComponent(source.importId)}&row=${source.rowNumber}`;
}

/** Strategy detail: amounts, ledger allocations, lots and decisions. */
export function StrategyDetail({ id }: { id: string }) {
  const { search } = useLocation();
  const expected = new URLSearchParams(search).get("expectedBuildId");
  const lifecycles = useJson(
    `/api/lifecycles?strategyId=${encodeURIComponent(id)}`,
    LifecycleListSchema,
  );
  const detail = useJson(
    `/api/strategies/${encodeURIComponent(id)}${expected ? `?expectedBuildId=${encodeURIComponent(expected)}` : ""}`,
    StrategyDetailSchema,
  );
  const [tab, setTab] = useState<Tab>("Summary");
  // The corrections editor loads three pickers; fetch them only once opened.
  const [advancedOpened, setAdvancedOpened] = useState(false);

  const executionByKey = useMemo(() => {
    const map = new Map<string, Execution>();
    for (const execution of detail.data?.executions ?? []) {
      map.set(execution.key, execution);
    }
    return map;
  }, [detail.data?.executions]);

  if (
    detail.status === "loading" &&
    (detail.data?.strategy.id !== id ||
      (expected && detail.data.buildId !== expected))
  ) {
    return <Loading label="Loading strategy…" testId="strategy-loading" />;
  }
  if (detail.status === "error") {
    return (
      <ErrorPanel
        message={detail.error?.message ?? "Failed to load the strategy."}
        onRetry={detail.reload}
      >
        <Link to="/journal">Back to journal</Link>
      </ErrorPanel>
    );
  }

  if (expected && detail.data?.buildId !== expected) {
    return (
      <ErrorPanel message="The active build changed. Choose a strategy from the current journal.">
        <Link to="/journal">Back to journal</Link>
      </ErrorPanel>
    );
  }

  const { strategy, allocations, links } = detail.data ?? {};
  if (
    strategy === undefined ||
    allocations === undefined ||
    links === undefined
  ) {
    return <ErrorPanel message="Strategy not found." />;
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = TABS.indexOf(tab);
    const last = TABS.length - 1;
    const targets: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const name = TABS[target] ?? "Summary";
    setTab(name);
    document.getElementById(`strategy-tab-${name}`)?.focus();
  }

  // Actual contract expiry dates behind the strategy, so a "Mixed" label in
  // the journal can be understood without leaving the detail view.
  const actualExpiries = collectActualExpiries(
    allocations.map((allocation) => allocation.executionKey),
    executionByKey,
  );

  return (
    <section>
      <p>
        <Link to="/journal">← Journal</Link>
      </p>
      <h2>{strategy.description}</h2>
      <BuildBadge
        buildId={detail.data?.buildId ?? null}
        stale={detail.data?.stale ?? false}
      />

      {(lifecycles.data?.buildId === detail.data?.buildId
        ? (lifecycles.data?.lifecycles?.lifecycles ?? [])
        : []
      )
        .filter((l) => l.componentIds.includes(id))
        .map((l) => (
          <p key={l.id}>
            <Link
              to={`/lifecycles/${encodeURIComponent(l.id)}?expectedBuildId=${encodeURIComponent(lifecycles.data?.buildId ?? "")}`}
            >
              View full trade lifecycle: {l.description}
            </Link>
          </p>
        ))}
      <div role="tablist" aria-label="Strategy views" onKeyDown={onTabKeyDown}>
        {TABS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`strategy-tab-${name}`}
            aria-selected={tab === name}
            aria-controls="strategy-panel"
            tabIndex={tab === name ? 0 : -1}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id="strategy-panel"
        aria-labelledby={`strategy-tab-${tab}`}
      >
        {tab === "Summary" ? (
          <div className="card-grid">
            <section className="card">
              <h3>Position</h3>
              <dl>
                <dt>Type</dt>
                <dd>{enumLabel(strategy.type)}</dd>
                <dt>Status</dt>
                <dd>{enumLabel(strategy.status)}</dd>
                <dt>Currency</dt>
                <dd>{strategy.currency}</dd>
                <dt>Open date</dt>
                <dd>{strategy.openingDate ?? "—"}</dd>
                <dt>Close date</dt>
                <dd>{strategy.closeDate ?? "—"}</dd>
                <dt>Expiry</dt>
                <dd>{strategy.expiry ?? "—"}</dd>
                <dt>Contract expiries (actual)</dt>
                <dd data-testid="actual-expiries">
                  {actualExpiries.length > 0 ? actualExpiries.join(", ") : "—"}
                </dd>
                <dt>Expiry year</dt>
                <dd>{strategy.expiryYear ?? "—"}</dd>
                <dt>Complete</dt>
                <dd>{strategy.complete ? "Yes" : "No"}</dd>
              </dl>
            </section>
            <section className="card">
              <h3>Profit, loss and cash · {strategy.currency}</h3>
              <dl>
                <dt>Debit/credit</dt>
                <dd className="num">
                  <Money
                    value={strategy.openingAmount}
                    currency={strategy.currency}
                    showExact
                  />
                </dd>
                <dt>Cashflow</dt>
                <dd className="num">
                  <Money
                    value={strategy.cashflow}
                    currency={strategy.currency}
                    showExact
                  />
                </dd>
                <dt>Broker realized P/L</dt>
                <dd className="num">
                  <Money
                    value={strategy.brokerPnl}
                    currency={strategy.currency}
                    showExact
                  />
                </dd>
                <dt>Reconstructed P/L</dt>
                <dd className="num">
                  <Money
                    value={strategy.reconstructedPnl}
                    currency={strategy.currency}
                    showExact
                  />
                </dd>
              </dl>
            </section>
            <section className="card">
              <h3>Notes and risk</h3>
              <dl>
                {detail.data?.legRecords?.length ? (
                  detail.data.legRecords.map((leg) => (
                    <div key={leg.strategyId}>
                      <dt>{leg.label}</dt>
                      <dd>
                        Stop {leg.stopLoss ?? "—"} · {leg.notes ?? "No note"}
                      </dd>
                    </div>
                  ))
                ) : (
                  <>
                    <dt>Notes</dt>
                    <dd data-testid="strategy-notes">
                      {detail.data?.metadata.notes ?? "—"}
                    </dd>
                    <dt>Stop loss</dt>
                    <dd data-testid="strategy-stop-loss">
                      {detail.data?.metadata.stopLoss ?? "—"}
                    </dd>
                  </>
                )}
                <dt>Reasons</dt>
                <dd>
                  {strategy.reasons.length > 0
                    ? strategy.reasons.map(enumLabel).join(", ")
                    : "—"}
                </dd>
              </dl>
            </section>
          </div>
        ) : null}
        {tab === "Summary" ? (
          <RollChain strategyId={id} expectedBuildId={expected} />
        ) : null}

        {tab === "Allocations" ? (
          <TableScroll label="Allocations table">
            <table aria-label="Allocations">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Transaction</th>
                  <th>Quantity</th>
                  <th>Net cash</th>
                  <th>Broker P/L</th>
                  <th>Estimated</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {allocations.map((allocation) => {
                  const execution = executionByKey.get(allocation.executionKey);
                  const target = sourceTarget(execution);
                  return (
                    <tr key={`${allocation.executionKey}-${allocation.role}`}>
                      <td>{enumLabel(allocation.role)}</td>
                      <td title={allocation.executionKey}>
                        {executionLabel(execution, allocation.executionKey)}
                      </td>
                      <td>{allocation.quantity}</td>
                      <td>
                        <Money
                          value={allocation.netCash}
                          currency={strategy.currency}
                        />
                      </td>
                      <td>
                        <Money
                          value={allocation.brokerPnl}
                          currency={strategy.currency}
                        />
                      </td>
                      <td>{allocation.pnlEstimated ? "Yes" : "No"}</td>
                      <td>
                        {target === null ? (
                          "—"
                        ) : (
                          <Link to={target}>View source</Link>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
        ) : null}

        {tab === "Lots" && Boolean(detail.data?.ambiguousLotCount) && (
          <p>
            {detail.data?.ambiguousLotCount} closing lot rows could not be
            attributed to this strategy alone.
          </p>
        )}
        {tab === "Lots" &&
          detail.data?.lots.length === 0 &&
          !detail.data?.ambiguousLotCount && (
            <p>No linked closing lots for this strategy.</p>
          )}
        {tab === "Lots" && detail.data?.lots.length ? (
          <TableScroll label="Lots table">
            <table aria-label="Lots">
              <caption>
                Broker lots linked to this strategy’s closing executions
              </caption>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Kind</th>
                  <th>Symbol</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {detail.data?.lots.map((lot) => {
                  const target = `/imports?import=${encodeURIComponent(lot.source.importId)}&row=${lot.source.rowNumber}`;
                  return (
                    <tr key={target}>
                      <td>{lot.rowNumber}</td>
                      <td>{enumLabel(lot.kind)}</td>
                      <td>{lot.fields.Symbol ?? "—"}</td>
                      <td>
                        <Link to={target}>View source</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
        ) : null}

        {tab === "History" ? (
          <div data-testid="strategy-history">
            <h3>Retained revision history</h3>
            <DecisionHistory strategyId={id} />
            <h4>Grouping links</h4>
            <ul>
              {links.map((link) => (
                <li key={`${link.from}-${link.to}-${link.type}`}>
                  {enumLabel(link.type)} {link.from === id ? "to" : "from"}{" "}
                  <Link
                    to={`/strategies/${encodeURIComponent(link.from === id ? link.to : link.from)}`}
                  >
                    the linked strategy
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {detail.data?.legRecords?.length ? (
        <section aria-label="Leg notes and stops">
          <h3>Leg notes and stops</h3>
          {detail.data.legRecords.map((leg) => (
            <details key={leg.strategyId}>
              <summary>
                {leg.label} · Stop {leg.stopLoss ?? "—"}
              </summary>
              <StrategyNotes
                strategyId={leg.strategyId}
                notes={leg.notes}
                stopLoss={leg.stopLoss}
                onSaved={detail.reload}
              />
            </details>
          ))}
        </section>
      ) : (
        <StrategyNotes
          key={id}
          strategyId={id}
          notes={detail.data?.metadata.notes ?? null}
          stopLoss={detail.data?.metadata.stopLoss ?? null}
          onSaved={detail.reload}
        />
      )}
      <MergedEntries
        entries={detail.data?.mergedEntries}
        editableLegs={detail.data?.legRecords}
      />
      <StrategyTags
        key={`tags-${id}`}
        strategyId={id}
        onSaved={detail.reload}
      />

      <details
        className="strategy-advanced"
        data-testid="advanced-corrections"
        onToggle={(event) => {
          if (event.currentTarget.open) setAdvancedOpened(true);
        }}
      >
        <summary>Advanced corrections</summary>
        <p className="muted">
          Fix how the journal grouped this strategy’s transactions, or leave out
          an imported file. Each correction shows a summary to confirm before it
          is saved.
        </p>
        {advancedOpened ? (
          <DecisionEditor
            fixedStrategyId={id}
            advancedOnly
            onSubmitted={detail.reload}
          />
        ) : null}
      </details>
    </section>
  );
}
