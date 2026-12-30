import {
  AnalyticsQuerySchema,
  type ExportQuery,
} from "../../shared/analytics.js";
import {
  normalizeUnderlyingKey,
  underlyingSymbol,
} from "../../shared/symbols.js";
import { aggregateScope, monthlySpan } from "./aggregate.js";
import { checkBuild, selectScopeDetails } from "./details.js";
import { parseDetailQuery } from "./query.js";
import { resolveScope } from "./scope.js";
import type { AnalyticsSnapshot } from "./snapshot.js";

const numberFields = new Set([
  "quantity",
  "price",
  "netCash",
  "proceeds",
  "commission",
  "taxes",
  "brokerPnl",
  "selectedPnl",
  "openingAmount",
  "cashflow",
  "reconstructedPnl",
  "value",
  "coverageKnown",
  "coverageTotal",
]);
function cell(value: unknown, numeric = false): string {
  let s = value === null || value === undefined ? "" : String(value);
  let prefix = 0;
  while (prefix < s.length && s.charCodeAt(prefix) <= 32) prefix++;
  if (!numeric && /^[=+@-]/.test(s.slice(prefix))) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}
export function serializeAnalyticsCsv(
  snapshot: AnalyticsSnapshot,
  query: ExportQuery,
): { filename: string; csv: string } {
  checkBuild(snapshot, query.expectedBuildId);
  const base = AnalyticsQuerySchema.parse(
    Object.fromEntries(
      Object.entries(query).filter(([k]) =>
        [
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
        ].includes(k),
      ),
    ),
  );
  const scope = resolveScope(snapshot, base);
  const filters = scope.query;
  const meta = {
    unit: filters.unit ?? "lifecycle",
    campaignId: filters.campaignId ?? "",
    account: filters.account ?? "",
    currency: filters.currency ?? "",
    from: filters.from ?? "",
    to: filters.to ?? "",
    basis: filters.basis,
    ...(query.scope.startsWith("realized-")
      ? { pnlDateBasis: "execution" }
      : {}),
    buildId: snapshot.buildId,
    ledgerId: snapshot.ledgerId,
    generatedAt: snapshot.generatedAt,
    filterAccount: filters.account ?? "",
    filterSymbol: filters.symbol ?? "",
    filterUnderlying: filters.underlying ?? "",
    filterAssetClass: filters.assetClass ?? "",
    filterStrategyType: filters.strategyType ?? "",
    filterTag: filters.tag ?? "",
    filterSetup: filters.setup ?? "",
    filterMistake: filters.mistake ?? "",
    scope: query.scope,
    outcome: query.outcome ?? "",
    groupBy: query.groupBy ?? "",
    group:
      query.groupBy === "underlying" && query.group
        ? normalizeUnderlyingKey(query.group)
        : (query.group ?? ""),
    filterDate: query.date ?? "",
  };
  let records: Record<string, unknown>[] = [];
  let columns: string[];
  if (query.dataset === "summary") {
    const result = aggregateScope(scope);
    columns = [
      "section",
      "key",
      "metric",
      "value",
      ...Object.keys(meta),
      "coverageKnown",
      "coverageTotal",
    ];
    const add = (
      section: string,
      key: string,
      metric: string,
      value: unknown,
      known?: number,
      total?: number,
    ) =>
      records.push({
        section,
        key,
        metric,
        value,
        ...meta,
        coverageKnown: known,
        coverageTotal: total,
      });
    for (const [key, value] of Object.entries(result.performance)) {
      if (key === "profitFactor") {
        add(
          "performance",
          "all",
          key,
          result.performance.profitFactor.value ??
            result.performance.profitFactor.state,
        );
        continue;
      }
      add(
        "performance",
        "all",
        key,
        value,
        result.performance.eligible,
        result.performance.closed,
      );
    }
    for (const [dimension, rows] of [
      ["strategyType", result.byStrategyType],
      ["underlying", result.byUnderlying],
      ["month", result.monthly],
      ["byTag", result.byTag ?? []],
      ["bySetup", result.bySetup ?? []],
      ["byMistake", result.byMistake ?? []],
    ] as const)
      for (const row of rows)
        for (const metric of [
          "pnl",
          "closed",
          "eligible",
          "wins",
          "losses",
          "breakeven",
          "winRatePct",
        ] as const)
          add(
            dimension,
            row.key,
            metric,
            row[metric],
            row.eligible,
            row.closed,
          );
    for (const metric of ["executions", "tradedSymbols", "netCash"] as const)
      add("transactions", "all", metric, result.transactions[metric]);
    for (const metric of ["commissions", "taxes"] as const) {
      const v = result.transactions[metric];
      add("transactions", "all", metric, v.value, v.known, v.total);
    }
    for (const [metric, value] of Object.entries(result.quality))
      add("quality", "all", metric, value);
    if (result.realizedPnl)
      for (const [key, amount] of Object.entries(result.realizedPnl))
        add(
          "realizedPnl",
          key,
          "brokerPnl",
          amount.value,
          amount.known,
          amount.total,
        );
  } else {
    const { dataset, ...rest } = query;
    const detail = parseDetailQuery({ ...rest, kind: dataset });
    const size =
      dataset === "strategies"
        ? filters.unit === "lifecycle"
          ? (snapshot.projection?.lifecycles?.lifecycles.length ?? 0)
          : (snapshot.projection?.strategies.length ?? 0)
        : (snapshot.ledger?.executions.length ?? 0);
    monthlySpan(scope);
    const details = selectScopeDetails(scope, {
      ...detail,
      page: 1,
      pageSize: Math.max(size, 1),
    });
    columns =
      dataset === "strategies"
        ? [
            "id",
            "stage",
            "originStrategyType",
            "componentIds",
            "reasons",
            "valuationAsOf",
            "description",
            "type",
            "status",
            "openingDate",
            "closeDate",
            "selectedPnl",
            "brokerPnl",
            "reconstructedPnl",
            ...Object.keys(meta),
          ]
        : [
            "key",
            "date",
            "rawDateTime",
            "symbol",
            "underlying",
            "assetClass",
            "event",
            "action",
            "quantity",
            "price",
            "netCash",
            "commission",
            "taxes",
            "brokerPnl",
            "sources",
            ...Object.keys(meta),
          ];
    records =
      details.kind === "strategies"
        ? details.items.map((s) => ({
            ...s,
            ...meta,
            campaignId: s.campaignId ?? meta.campaignId,
            account: s.account ?? meta.account,
            componentIds: JSON.stringify(s.componentIds ?? []),
            reasons: JSON.stringify(s.reasons),
            valuationAsOf: s.valuationAsOf ?? "",
          }))
        : details.items.map((e) => ({
            ...e,
            symbol: e.instrument.symbol,
            underlying: underlyingSymbol(e.instrument),
            assetClass: e.instrument.assetClass,
            sources: JSON.stringify(e.sources),
            ...meta,
            account: e.account,
          }));
  }
  const csv = `${[
    columns.map((k) => cell(k)).join(","),
    ...records.map((row) =>
      columns
        .map((k) =>
          cell(
            row[k],
            numberFields.has(k) &&
              typeof row[k] !== "object" &&
              /^-?\d+(\.\d+)?$/.test(String(row[k])),
          ),
        )
        .join(","),
    ),
  ].join("\r\n")}\r\n`;
  const safeCurrency = (filters.currency ?? "none").replace(
    /[^a-zA-Z0-9_-]/g,
    "_",
  );
  return {
    filename: `trade-ledger-${query.dataset}-${safeCurrency}-${filters.from ?? "all"}-${filters.to ?? "time"}.csv`,
    csv,
  };
}
