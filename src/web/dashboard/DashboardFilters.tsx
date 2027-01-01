import { useState } from "react";
import type {
  AnalyticsQuery,
  AnalyticsResponse,
} from "../../shared/analytics.js";
import { UNTAGGED_KEY, UNTAGGED_LABEL } from "../../shared/trade-tags.js";
import { assetClassLabel, enumLabel } from "../labels.js";
import { navigate } from "../navigation.js";
import {
  changeDashboard,
  type DashboardQueryState,
  type DashboardView,
  dashboardHref,
  localToday,
  readDashboardQuery,
} from "./query.js";
import { HoldingSelect, SymbolSearch } from "./SymbolFilter.js";
import { tagFilterText } from "./TagBreakdown.js";

type FilterProps = {
  state: DashboardQueryState;
  view: DashboardView;
  data: AnalyticsResponse | null;
};

export function ScopeWarning({ state, data }: FilterProps) {
  const { account, currency } = state.query;
  if (!data || !account) return null;
  if (!data.options.accounts.includes(account))
    return (
      <p className="dashboard-warning" role="status">
        Account {account} is absent from this build. Choose another account.
      </p>
    );
  if (currency && !data.options.currencies.includes(currency))
    return (
      <p className="dashboard-warning" role="status">
        Account {account} has no {currency} activity in this build. Choose
        another currency or account.
      </p>
    );
  return null;
}

export function DashboardScopeChips({ state, view, data }: FilterProps) {
  const labels = {
    campaignId: "Campaign",
    account: "Account",
    symbol: "Symbol",
    underlying: "Underlying",
    strategyType: "Strategy type",
    assetClass: "Asset class",
    tag: "Tag",
    setup: "Setup",
    mistake: "Mistake category",
  } as const;
  return (
    <div className="dashboard-filter-chips">
      {(Object.keys(labels) as Array<keyof typeof labels>).map((key) => {
        const value = state.query[key];
        if (!value) return null;
        const label = labels[key];
        const display =
          key === "campaignId"
            ? (data?.options.campaignName ?? value)
            : key === "underlying"
              ? (data?.options.underlyings.find((item) => item.key === value)
                  ?.label ?? value.replace(/^value:/, ""))
              : key === "strategyType"
                ? enumLabel(value)
                : key === "assetClass"
                  ? assetClassLabel(value)
                  : key === "tag" || key === "setup" || key === "mistake"
                    ? tagFilterText(value)
                    : value;
        return (
          <button
            type="button"
            key={key}
            aria-label={`Remove ${key === "campaignId" ? "campaign" : key} filter`}
            onClick={() =>
              navigate(
                dashboardHref(
                  view,
                  changeDashboard(state, { [key]: undefined }),
                ),
              )
            }
          >
            {label}: {display} ×
          </button>
        );
      })}
    </div>
  );
}

type TagChoice = readonly [
  "tag" | "setup" | "mistake",
  string,
  { value: string; label: string }[],
];

/**
 * Tag, setup and mistake filters, each offered only when the build has such
 * labels or the filter is already set. A value from the URL that the build no
 * longer has stays selectable so it can be seen and removed.
 */
function tagFilterChoices(
  state: DashboardQueryState,
  data: AnalyticsResponse | null,
): TagChoice[] {
  const used = data?.options.tags;
  const choices = [
    ["tag", "Tag", used?.tags ?? []],
    ["setup", "Setup", used?.setups ?? []],
    ["mistake", "Mistake category", used?.mistakes ?? []],
  ] as const;
  return choices.flatMap(([key, label, values]): TagChoice[] => {
    const current = state.query[key];
    if (values.length === 0 && !current) return [];
    const known = current === UNTAGGED_KEY || values.includes(current ?? "");
    return [
      [
        key,
        label,
        [
          ...(current && !known ? [{ value: current, label: current }] : []),
          ...values.map((value) => ({ value, label: value })),
          { value: UNTAGGED_KEY, label: UNTAGGED_LABEL[key] },
        ],
      ],
    ];
  });
}

export function DashboardFilters({ state, view, data }: FilterProps) {
  const [from, setFrom] = useState(state.query.from ?? "");
  const [to, setTo] = useState(state.query.to ?? "");
  const account = state.query.account;
  const currency = state.query.currency ?? data?.filters.currency;
  const missingAccount = account && !data?.options.accounts.includes(account);
  const missingCurrency =
    currency && !data?.options.currencies.includes(currency);
  // Open Positions offers only underlyings that are held now (plus the one
  // already selected); history views offer everything ever traded.
  const heldUnderlyings = new Set(
    data?.options.openHoldings.map((holding) => `value:${holding.underlying}`),
  );
  const underlyingOptions = (data?.options.underlyings ?? []).filter(
    (item) =>
      view !== "open-positions" ||
      heldUnderlyings.has(item.key) ||
      item.key === state.query.underlying,
  );
  function change(patch: Partial<AnalyticsQuery>) {
    navigate(dashboardHref(view, changeDashboard(state, patch)));
  }
  const tradeFilters = view !== "income";
  return (
    <div className="dashboard-filters">
      <div className="dashboard-filter-row">
        {tradeFilters && (
          <label>
            Count by
            <select
              value={state.query.unit ?? "lifecycle"}
              onChange={(e) =>
                change({
                  unit: e.target.value as "lifecycle" | "strategy",
                  campaignId: undefined,
                })
              }
            >
              <option value="lifecycle">Trade lifecycles</option>
              <option value="strategy">Strategy components</option>
            </select>
          </label>
        )}
        {view !== "open-positions" && (
          <label>
            Period
            <select
              value={state.preset}
              onChange={(e) => {
                const p = new URLSearchParams({
                  section: state.section,
                  ...state.comparison,
                });
                p.set("preset", e.target.value);
                for (const [k, v] of Object.entries(state.query))
                  if (v && k !== "from" && k !== "to") p.set(k, v);
                navigate(
                  dashboardHref(
                    view,
                    readDashboardQuery(`?${p}`, view, localToday()),
                  ),
                );
              }}
            >
              <option value="all">All time</option>
              <option value="today">Today</option>
              <option value="this-week">This week</option>
              <option value="last-week">Last week</option>
              <option value="this-month">This month</option>
              <option value="last-month">Last month</option>
              <option value="this-year">This year</option>
              <option value="custom">Custom range</option>
            </select>
          </label>
        )}
        <label>
          Account
          <select
            aria-label="Account"
            value={account ?? ""}
            onChange={(e) =>
              change({
                account: e.target.value || undefined,
                currency: undefined,
              })
            }
          >
            <option value="">All accounts</option>
            {missingAccount && <option>{account}</option>}
            {data?.options.accounts.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
        <label>
          Currency
          <select
            aria-label="Currency"
            value={currency ?? ""}
            onChange={(e) => change({ currency: e.target.value })}
          >
            <option value="" disabled>
              Select currency
            </option>
            {missingCurrency && <option>{currency}</option>}
            {data?.options.currencies.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        {view !== "open-positions" && tradeFilters && (
          <label>
            P&amp;L basis
            <select
              value={state.query.basis}
              onChange={(e) =>
                change({ basis: e.target.value as AnalyticsQuery["basis"] })
              }
            >
              <option value="broker">Broker reported</option>
              <option value="reconstructed">Reconstructed</option>
            </select>
          </label>
        )}
        <button
          type="button"
          className="dashboard-reset"
          onClick={() =>
            navigate(
              dashboardHref(view, {
                ...readDashboardQuery("?preset=all", view, localToday()),
                section: state.section,
              }),
            )
          }
        >
          Reset filters
        </button>
      </div>
      {view !== "open-positions" && state.preset === "custom" && (
        <form
          className="dashboard-filter-row"
          onSubmit={(e) => {
            e.preventDefault();
            navigate(
              dashboardHref(view, {
                ...changeDashboard(state, {
                  from: from || undefined,
                  to: to || undefined,
                }),
                preset: "custom",
              }),
            );
          }}
        >
          <label>
            From
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <button type="submit">Apply dates</button>
        </form>
      )}
      {(view === "analysis" || view === "open-positions") && (
        <div className="dashboard-filter-row dashboard-advanced-filters">
          {view === "open-positions" ? (
            <HoldingSelect
              value={state.query.symbol}
              holdings={data?.options.openHoldings ?? []}
              onCommit={(symbol) => change({ symbol })}
            />
          ) : (
            <SymbolSearch
              value={state.query.symbol}
              symbols={data?.options.symbols ?? []}
              onCommit={(symbol) => change({ symbol })}
            />
          )}
          {(
            [
              [
                "underlying",
                "Underlying",
                underlyingOptions.map((item) => ({
                  value: item.key,
                  label: item.label,
                })),
              ],
              [
                "strategyType",
                "Strategy type",
                data?.options.strategyTypes.map((value) => ({
                  value,
                  label: enumLabel(value),
                })) ?? [],
              ],
              [
                "assetClass",
                "Asset class",
                data?.options.assetClasses.map((value) => ({
                  value,
                  label: assetClassLabel(value),
                })) ?? [],
              ],
              ...(view === "analysis" ? tagFilterChoices(state, data) : []),
            ] as const
          ).map(([key, label, options]) => (
            <label key={key}>
              {label}
              <select
                aria-label={label}
                value={state.query[key] ?? ""}
                onChange={(e) => change({ [key]: e.target.value || undefined })}
              >
                <option value="">All</option>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
