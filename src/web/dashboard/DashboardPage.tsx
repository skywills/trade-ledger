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
import { Insights } from "./Insights.js";
import { Overview } from "./Overview.js";
import {
  type DashboardView,
  dashboardHref,
  localToday,
  readDashboardQuery,
} from "./query.js";
import { Reports } from "./Reports.js";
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
  const remote = useAnalytics(state.query, !state.error);
  const data = remote.status === "ready" ? remote.data : null;
  useEffect(() => {
    if (data?.filters.currency && !state.query.currency) {
      const href = dashboardHref(view, {
        ...state,
        query: { ...state.query, currency: data.filters.currency },
      });
      window.history.replaceState({}, "", href);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
  }, [data, state, view]);
  const openPositions = view === "open-positions";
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
    <>
      {data?.buildId && exportQuery?.success && (
        <ExportButton
          key={search}
          query={exportQuery.data}
          dataset={exportDataset}
          onRefresh={refreshAnalytics}
        />
      )}
      {data?.buildId !== null && (
        <DashboardFilters
          key={`${state.query.from}|${state.query.to}`}
          state={state}
          view={view}
          data={data}
        />
      )}
    </>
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
            "reports",
          ] as const
        ).map((v) => (
          <Link
            key={v}
            to={dashboardHref(v, v === view ? state : { ...state, detail: {} })}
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
      ) : remote.status === "loading" ? (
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
          {data.buildId && !openPositions && (
            <div className="dashboard-provenance">
              <BuildBadge buildId={data.buildId} stale={data.stale} />
              <span>
                {data.performance.eligible} / {data.performance.closed}{" "}
                {data.filters.unit === "strategy"
                  ? "closed strategy components"
                  : "completed lifecycles"}{" "}
                with{" "}
                {data.filters.basis === "broker" ? "broker" : "reconstructed"}{" "}
                P&amp;L · {data.filters.currency ?? "No currency"}
              </span>
            </div>
          )}
          {data.buildId && !openPositions && <DataQuality data={data} />}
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
            <div data-testid="dashboard-content">
              {view === "overview" ? (
                <Overview data={data} />
              ) : openPositions ? (
                openQuery?.success ? (
                  <>
                    <DetailTable
                      query={openQuery.data}
                      view="open-positions"
                      currencies={data.options.currencies}
                      onRefresh={remote.reload}
                    />
                    <BuildBadge buildId={data.buildId} stale={data.stale} />
                    <DataQuality data={data} />
                  </>
                ) : (
                  <p role="alert" className="dashboard-warning">
                    Invalid position filters. Reset filters to continue.
                  </p>
                )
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
        </>
      ) : null}
    </section>
  );
}
