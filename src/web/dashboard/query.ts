import {
  type AnalyticsQuery,
  AnalyticsQuerySchema,
} from "../../shared/analytics.js";
import {
  normalizeSymbol,
  normalizeUnderlyingKey,
} from "../../shared/symbols.js";
export type DashboardView =
  | "overview"
  | "analysis"
  | "insights"
  | "income"
  | "reports"
  | "open-positions";
const presets = [
  "all",
  "today",
  "this-week",
  "last-week",
  "this-month",
  "last-month",
  "this-year",
  "custom",
] as const;
export type Preset = (typeof presets)[number];
export interface DashboardQueryState {
  query: AnalyticsQuery;
  preset: Preset;
  section: "performance" | "transactions" | "compare" | "premiums";
  comparison?: Partial<
    Record<"dimension" | "left" | "right" | "minimum" | "rank", string>
  >;
  detail: Record<string, string>;
  error: string | null;
  /** The period was not chosen: it is the view's default (Reports only). */
  implicitPeriod?: boolean;
}
export function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const filterKeys = [
  "unit",
  "campaignId",
  "account",
  "from",
  "to",
  "currency",
  "basis",
  "symbol",
  "underlying",
  "strategyType",
  "assetClass",
  "tag",
  "setup",
  "mistake",
] as const;
export function readDashboardQuery(
  search: string,
  view: DashboardView,
  today: string,
): DashboardQueryState {
  const params = new URLSearchParams(search);
  const raw = Object.fromEntries(
    filterKeys
      .filter((k) => params.has(k))
      .map((k) => [k, params.get(k) ?? ""]),
  );
  const implicitPeriod =
    view === "reports" &&
    !params.has("preset") &&
    !params.has("from") &&
    !params.has("to");
  const preset = (params.get("preset") ??
    (params.has("from") || params.has("to")
      ? "custom"
      : view === "reports"
        ? "this-month"
        : "all")) as Preset;
  if (!raw.from && !raw.to) {
    if (preset === "today") {
      raw.from = today;
      raw.to = today;
    } else if (preset === "this-week" || preset === "last-week") {
      const monday = new Date(today + "T00:00:00Z");
      const daysSinceMonday = (monday.getUTCDay() + 6) % 7;
      monday.setUTCDate(
        monday.getUTCDate() -
          daysSinceMonday -
          (preset === "last-week" ? 7 : 0),
      );
      raw.from = monday.toISOString().slice(0, 10);
      const sunday = new Date(monday);
      sunday.setUTCDate(sunday.getUTCDate() + 6);
      raw.to = sunday.toISOString().slice(0, 10);
    }
  }
  if (preset !== "all" && preset !== "custom" && !raw.from && !raw.to) {
    const year = Number(today.slice(0, 4)),
      month = Number(today.slice(5, 7));
    const start =
      preset === "last-month"
        ? new Date(Date.UTC(year, month - 2, 1))
        : preset === "this-year"
          ? new Date(Date.UTC(year, 0, 1))
          : new Date(Date.UTC(year, month - 1, 1));
    const end =
      preset === "last-month"
        ? new Date(Date.UTC(year, month - 1, 0))
        : preset === "this-year"
          ? new Date(Date.UTC(year, 11, 31))
          : new Date(Date.UTC(year, month, 0));
    raw.from = start.toISOString().slice(0, 10);
    raw.to = end.toISOString().slice(0, 10);
  }
  if (raw.symbol) raw.symbol = normalizeSymbol(raw.symbol);
  if (raw.underlying) raw.underlying = normalizeUnderlyingKey(raw.underlying);
  const parsed = AnalyticsQuerySchema.safeParse(raw);
  const detail = Object.fromEntries(
    [
      "kind",
      "scope",
      "outcome",
      "groupBy",
      "group",
      "date",
      "expectedBuildId",
      "sort",
      "direction",
      "page",
      "pageSize",
    ]
      .filter((k) => params.has(k))
      .map((k) => [k, params.get(k) ?? ""]),
  );
  if (detail.groupBy === "underlying" && detail.group) {
    detail.group = normalizeUnderlyingKey(detail.group);
  }
  return {
    query: parsed.success
      ? parsed.data
      : {
          ...raw,
          basis: raw.basis === "reconstructed" ? "reconstructed" : "broker",
        },
    preset,
    ...(implicitPeriod ? { implicitPeriod } : {}),
    section:
      params.get("section") === "premiums"
        ? "premiums"
        : params.get("section") === "transactions"
          ? "transactions"
          : params.get("section") === "compare"
            ? "compare"
            : "performance",
    ...(params.get("section") === "compare"
      ? {
          comparison: Object.fromEntries(
            ["dimension", "left", "right", "minimum", "rank"].flatMap((key) =>
              params.get(key) ? [[key, params.get(key)]] : [],
            ),
          ),
        }
      : {}),
    detail:
      view === "analysis"
        ? detail
        : view === "open-positions"
          ? Object.fromEntries(
              Object.entries(detail).filter(([key]) =>
                [
                  "page",
                  "pageSize",
                  "sort",
                  "direction",
                  "expectedBuildId",
                ].includes(key),
              ),
            )
          : {},
    error: !presets.includes(preset)
      ? "Choose a valid period."
      : parsed.success
        ? null
        : parsed.error.issues.map((x) => x.message).join(" "),
  };
}
function monthSpan(day: string): { from: string; to: string } {
  const year = Number(day.slice(0, 4)),
    month = Number(day.slice(5, 7));
  return {
    from: `${day.slice(0, 7)}-01`,
    to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
  };
}
/** "February 2024" for a `YYYY-MM` month or any day within it. */
export function monthName(month: string): string {
  return new Date(`${month.slice(0, 7)}-01T00:00:00Z`).toLocaleString("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
/**
 * The month a report should open on instead of its default period: the
 * latest month with activity, when the period was not chosen by the user and
 * the default one is empty. `null` means stay where we are.
 */
export function latestActivityPeriod(
  state: DashboardQueryState,
  activity: { latestActivityDate: string | null; hasActivity: boolean },
): { from: string; to: string } | null {
  if (!state.implicitPeriod || activity.hasActivity) return null;
  if (!activity.latestActivityDate) return null;
  const span = monthSpan(activity.latestActivityDate);
  return span.from === state.query.from && span.to === state.query.to
    ? null
    : span;
}
/** Whether `filters` cover exactly the month of the latest activity. */
export function isLatestActivityMonth(
  filters: AnalyticsQuery,
  latestActivityDate: string | null,
): boolean {
  if (!latestActivityDate) return false;
  const span = monthSpan(latestActivityDate);
  return span.from === filters.from && span.to === filters.to;
}
export function dashboardHref(
  view: DashboardView,
  state: DashboardQueryState,
): string {
  const p = new URLSearchParams();
  // An unchosen Reports period stays unstated so it keeps following the
  // default instead of being pinned to the dates it resolved to today.
  const unstated = view === "reports" && state.implicitPeriod === true;
  if (!unstated) p.set("preset", state.preset);
  for (const [k, v] of Object.entries(state.query))
    if (v && !(unstated && (k === "from" || k === "to"))) p.set(k, v);
  if (view === "analysis") {
    p.set("section", state.section);
    if (state.section === "compare")
      for (const [key, value] of Object.entries(state.comparison ?? {}))
        if (value) p.set(key, value);
  }
  if (view === "analysis")
    for (const [k, v] of Object.entries(state.detail)) p.set(k, v);
  if (view === "open-positions")
    for (const key of [
      "page",
      "pageSize",
      "sort",
      "direction",
      "expectedBuildId",
    ])
      if (state.detail[key]) p.set(key, state.detail[key]);
  return `/dashboard${view === "overview" ? "" : `/${view}`}?${p}`;
}
export function changeDashboard(
  state: DashboardQueryState,
  patch: Partial<AnalyticsQuery>,
): DashboardQueryState {
  return {
    ...state,
    query: {
      ...state.query,
      ...patch,
      ...(patch.unit === "strategy" ? { campaignId: undefined } : {}),
    },
    detail: {},
    error: null,
  };
}
export function detailHref(
  data: { filters: AnalyticsQuery; buildId: string | null },
  detail: Record<string, string>,
): string {
  return dashboardHref("analysis", {
    query: data.filters,
    preset: data.filters.from || data.filters.to ? "custom" : "all",
    section: detail.kind === "transactions" ? "transactions" : "performance",
    detail: {
      ...detail,
      ...(data.buildId ? { expectedBuildId: data.buildId } : {}),
    },
    error: null,
  });
}
