import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  DetailQuerySchema,
  ExportQuerySchema,
} from "../../shared/analytics.js";
import { BuildBadge, ErrorPanel, Loading } from "../components.js";
import { BuildAction } from "../lifecycles/BuildAction.js";
import { Link, navigate, useLocation } from "../navigation.js";
import { Analysis } from "./Analysis.js";
import { useAnalytics } from "./api.js";
import {
  DashboardFilters,
  DashboardScopeChips,
  ScopeWarning,
} from "./DashboardFilters.js";
import { DataQuality } from "./DataQuality.js";
import { DetailTable } from "./DetailTable.js";
import { ExportButton } from "./ExportButton.js";
import { Income } from "./Income.js";
import { Insights } from "./Insights.js";
import { useIncome } from "./income-api.js";
import { Overview } from "./Overview.js";
import { PositionBoard } from "./PositionBoard.js";
import {
  type DashboardView,
  dashboardHref,
  latestActivityPeriod,
  localToday,
  readDashboardQuery,
} from "./query.js";
import { Reports } from "./Reports.js";
import { StatementChecks } from "./StatementChecks.js";
import "./dashboard.css";

function FilterControls({
  children,
  positions,
  error,
  scope,
}: {
  children: ReactNode;
  positions: boolean;
  error: string | null;
  scope: string;
}) {
  const controlsRef = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(
    () => !!error || !window.matchMedia("(max-width: 640px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(max-width: 640px)");
    const resize = () => setExpanded(!media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    if (error) setExpanded(true);
  }, [error]);
  useEffect(() => {
    if (!error || !expanded) return;
    const controls = controlsRef.current;
    const field =
      controls?.querySelector<HTMLInputElement>("input[type=date]") ??
      controls?.querySelector("select");
    field?.focus();
  }, [error, expanded]);
  return (
    <details
      ref={controlsRef}
      className="position-controls"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        {positions ? "Position filters and export" : "Filters and export"}
        {!expanded && !positions && (
          <span className="compact-scope">{scope}</span>
        )}
      </summary>
      {children}
    </details>
  );
}

export function DashboardPage({
  view,
  reportDrafts,
}: {
  view: DashboardView;
  reportDrafts: Map<string, string>;
}) {
  const { search } = useLocation();
  const state = readDashboardQuery(search, view, localToday());
  const income = view === "income";
  // The analytics endpoint accepts traded currencies only. Let the cash
  // endpoint own the Income selection, including cash-only accounts.
  const { currency, account, from, to } = state.query;
  const remote = useAnalytics(
    income ? { ...state.query, currency: undefined } : state.query,
    !state.error,
  );
  const trades = remote.status === "ready" ? remote.data : null;
  const selected = currency ?? trades?.filters.currency;
  const cash = useIncome(
    { account, currency: selected ?? undefined, from, to },
    income && !!trades?.buildId && !remote.refreshing,
  );
  const data =
    income && trades && cash.data && !cash.refreshing
      ? {
          ...trades,
          filters: {
            ...trades.filters,
            currency: selected ?? cash.data.options.currencies[0],
          },
          options: {
            ...trades.options,
            accounts: [
              ...new Set([
                ...trades.options.accounts,
                ...cash.data.options.accounts,
              ]),
            ].sort(),
            currencies: [
              ...new Set([
                ...trades.options.currencies,
                ...cash.data.options.currencies,
              ]),
            ].sort(),
          },
        }
      : trades;
  const tradeQuery =
    income && trades
      ? {
          ...state.query,
          currency:
            currency && trades.options.currencies.includes(currency)
              ? currency
              : undefined,
          account:
            account && trades.options.accounts.includes(account)
              ? account
              : undefined,
        }
      : state.query;
  // While a refetch is in flight `data` is the previous scope's result: fine
  // to keep on screen, never to derive the next URL from.
  const settled = remote.refreshing ? null : data;
  const [openedLatest, setOpenedLatest] = useState<string | null>(null);
  const latest =
    view === "reports" && settled
      ? latestActivityPeriod(state, {
          latestActivityDate: settled.options.latestActivityDate,
          hasActivity:
            settled.transactions.executions > 0 ||
            settled.performance.closed > 0,
        })
      : null;
  const periodKey = `${state.query.from}|${state.query.to}`;
  useEffect(() => {
    const replace = (href: string) => navigate(href, { replace: true });
    if (latest) {
      const { implicitPeriod: _default, ...chosen } = state;
      setOpenedLatest(`${latest.from}|${latest.to}`);
      replace(
        dashboardHref(view, {
          ...chosen,
          preset: "custom",
          query: {
            ...state.query,
            ...latest,
            currency: state.query.currency ?? settled?.filters.currency,
          },
        }),
      );
    } else if (settled?.filters.currency && !state.query.currency)
      replace(
        dashboardHref(view, {
          ...state,
          query: { ...state.query, currency: settled.filters.currency },
        }),
      );
  }, [settled, latest, state, view]);
  // Moving an empty default report to the latest active month is one load
  // from the reader's point of view, so the empty month is never shown.
  const openingLatest =
    latest !== null || (remote.refreshing && openedLatest === periodKey);
  const openPositions = view === "open-positions";

  // Cash rows are not trades: trade-only figures and exports do not apply.
  const tradeFigures = !openPositions && !income;
  const exportDataset =
    openPositions || state.detail.kind === "strategies"
      ? "strategies"
      : state.detail.kind === "transactions"
        ? "transactions"
        : "summary";
  const {
    page: _page,
    pageSize: _size,
    kind: _kind,
    sort: _sort,
    direction: _direction,
    ...exportDetail
  } = state.detail;
  const exportQuery = data
    ? ExportQuerySchema.safeParse({
        ...data.filters,
        ...exportDetail,
        dataset: exportDataset,
        ...(openPositions ? { scope: "current-open" } : {}),
        expectedBuildId:
          state.detail.expectedBuildId ?? data.buildId ?? undefined,
      })
    : null;
  const openQuery =
    data && openPositions
      ? DetailQuerySchema.safeParse({
          ...data.filters,
          pageSize: 10,
          ...state.detail,
          kind: "strategies",
          scope: "current-open",
          expectedBuildId:
            state.detail.expectedBuildId ?? data.buildId ?? undefined,
        })
      : null;
  function refreshAnalytics() {
    const { expectedBuildId: _old, ...detail } = state.detail;
    navigate(dashboardHref(view, { ...state, detail }));
    remote.reload();
  }
  const controls = (
    <div className="dashboard-controls">
      {data?.buildId !== null && (
        <DashboardFilters
          key={`${state.query.from}|${state.query.to}`}
          state={state}
          view={view}
          data={data}
        />
      )}
      {data?.buildId && !income && exportQuery?.success && (
        <ExportButton
          key={search}
          query={exportQuery.data}
          dataset={exportDataset}
          onRefresh={refreshAnalytics}
        />
      )}
    </div>
  );
  return (
    <section
      className={openPositions ? "dashboard dashboard-positions" : "dashboard"}
    >
      <div className="dashboard-title">
        <h2>{openPositions ? "Open positions" : "Dashboard"}</h2>
        <span className="dashboard-date">
          {openPositions
            ? `${data?.buildId ? `${data.performance.open + data.performance.partiallyClosed} current holdings` : "Current holdings"} · ${data?.filters.currency ?? state.query.currency ?? "All currencies"} · ${state.query.account ?? "All accounts"}`
            : state.query.from && state.query.to
              ? `${state.query.from} — ${state.query.to}`
              : state.query.from
                ? `From ${state.query.from}`
                : state.query.to
                  ? `Through ${state.query.to}`
                  : "All available history"}
        </span>
      </div>
      <nav className="dashboard-tabs" aria-label="Dashboard views">
        {(
          [
            "overview",
            "open-positions",
            "analysis",
            "insights",
            "income",
            "reports",
          ] as const
        ).map((v) => (
          <Link
            key={v}
            to={dashboardHref(
              v,
              v === view ? state : { ...state, query: tradeQuery, detail: {} },
            )}
            aria-current={view === v ? "page" : undefined}
          >
            {v === "overview"
              ? "Overview"
              : v === "open-positions"
                ? "Open Positions"
                : v === "analysis"
                  ? "Analysis"
                  : v === "insights"
                    ? "Insights"
                    : v === "income"
                      ? "Income"
                      : "Reports"}
          </Link>
        ))}
      </nav>
      <ScopeWarning state={state} view={view} data={data} />
      <DashboardScopeChips state={state} view={view} data={data} />
      {data?.buildId !== null ? (
        <FilterControls
          positions={openPositions}
          error={state.error}
          scope={[
            state.query.account ?? "All accounts",
            state.query.currency ?? data?.filters.currency ?? "All currencies",
            state.query.unit === "strategy" ? "Strategies" : "Lifecycles",
            state.query.basis === "reconstructed"
              ? "Reconstructed"
              : "Broker reported",
          ].join(" · ")}
        >
          {controls}
        </FilterControls>
      ) : (
        controls
      )}
      {state.error ? (
        <p role="alert" className="dashboard-warning">
          {state.error}
        </p>
      ) : remote.status === "loading" || openingLatest ? (
        <div className="dashboard-loading">
          <Loading label="Loading analytics…" />
        </div>
      ) : remote.status === "error" ? (
        <ErrorPanel
          message={remote.error?.message ?? "Unable to load analytics."}
          onRetry={remote.reload}
        >
          {remote.error?.code === "LIFECYCLE_REBUILD_REQUIRED" && (
            <BuildAction onBuilt={refreshAnalytics} />
          )}
        </ErrorPanel>
      ) : data ? (
        <>
          {remote.refreshing && (
            <p className="dashboard-busy" role="status">
              Updating…
            </p>
          )}
          {data.buildId && tradeFigures && (
            <div className="dashboard-provenance">
              <span>
                {data.performance.eligible} / {data.performance.closed}{" "}
                {data.filters.unit === "strategy"
                  ? "closed strategy components"
                  : "completed lifecycles"}{" "}
                with{" "}
                {data.filters.basis === "broker" ? "broker" : "reconstructed"}{" "}
                P&amp;L · {data.filters.currency ?? "No currency"}
              </span>
              {data.stale && (
                <span className="dashboard-stale">
                  Out of date: inputs changed since these figures were built
                </span>
              )}
            </div>
          )}
          {data.buildId && tradeFigures && <DataQuality data={data} />}
          {!data.buildId ? (
            <div className="dashboard-empty">
              <h3>No active build</h3>
              <p>
                Import an IBKR Flex CSV to build your journal and view trading
                performance.
              </p>
              <Link to="/imports">Import trades</Link>
            </div>
          ) : (
            <div
              data-testid="dashboard-content"
              className={remote.refreshing ? "dashboard-refreshing" : undefined}
              aria-busy={remote.refreshing}
            >
              {view === "overview" ? (
                <Overview data={data} />
              ) : openPositions ? (
                openQuery?.success ? (
                  <>
                    <StatementChecks data={data} />
                    <PositionBoard
                      query={{
                        account: openQuery.data.account,
                        currency: openQuery.data.currency,
                        symbol: openQuery.data.symbol,
                        underlying: openQuery.data.underlying,
                        assetClass: openQuery.data.assetClass,
                        asOf: localToday(),
                        expectedBuildId: openQuery.data.expectedBuildId,
                      }}
                      ignoredFilters={[
                        ...(openQuery.data.tag ||
                        openQuery.data.setup ||
                        openQuery.data.mistake
                          ? ["Tags"]
                          : []),
                        ...(openQuery.data.strategyType
                          ? ["Strategy type"]
                          : []),
                        ...(openQuery.data.campaignId ? ["Campaign"] : []),
                      ]}
                    />
                    <DetailTable
                      query={openQuery.data}
                      view="open-positions"
                      currencies={data.options.currencies}
                      onRefresh={remote.reload}
                    />
                    <DataQuality data={data} />
                  </>
                ) : (
                  <p role="alert" className="dashboard-warning">
                    Invalid position filters. Reset filters to continue.
                  </p>
                )
              ) : income ? (
                <>
                  <p className="dashboard-muted">
                    Income follows the account, currency and date filters only.
                  </p>
                  <Income remote={cash} />
                </>
              ) : view === "insights" ? (
                <Insights data={data} refresh={refreshAnalytics} />
              ) : view === "analysis" ? (
                <Analysis
                  data={data}
                  section={state.section}
                  onRefresh={remote.reload}
                />
              ) : (
                <Reports data={data} drafts={reportDrafts} />
              )}
            </div>
          )}
          {data.buildId && (
            <footer className="dashboard-meta">
              <BuildBadge buildId={data.buildId} stale={data.stale} />
              <span>Figures generated {data.generatedAt.slice(0, 10)}</span>
            </footer>
          )}
        </>
      ) : null}
    </section>
  );
}
