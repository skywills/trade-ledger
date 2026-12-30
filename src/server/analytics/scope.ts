import { type AnalyticsQuery, validDay } from "../../shared/analytics.js";
import type { Execution, Instrument, Strategy } from "../../shared/domain.js";
import {
  normalizeSymbol,
  normalizeUnderlyingKey,
  underlyingSymbol,
} from "../../shared/symbols.js";
import {
  indexLifecycleMembers,
  lifecycleExecutions,
  lifecycleSnapshot,
} from "./lifecycles.js";
import { invalid } from "./query.js";
import type { AnalyticsSnapshot } from "./snapshot.js";
import {
  hasTagFilter,
  matchesTagFilters,
  normalizeTagFilters,
  type TaggedSnapshot,
  type UnitTagIndex,
  unitTagIndex,
  unitVocabulary,
} from "./tags.js";
export const bucket = (values: readonly string[]): string => {
  const unique = [...new Set(values)];
  return unique.length === 0
    ? "__unknown__"
    : unique.length > 1
      ? "__multi__"
      : `value:${unique[0]}`;
};
export function bucketLabel(key: string, dimension = "underlying"): string {
  return key === "__unknown__"
    ? "Unknown"
    : key === "__multi__"
      ? dimension === "assetClass"
        ? "Multi-asset"
        : "Multi-underlying"
      : key.replace(/^value:/, "");
}
export function inPeriod(date: string | null, q: AnalyticsQuery): boolean {
  return (
    date !== null &&
    validDay(date) &&
    (!q.from || date >= q.from) &&
    (!q.to || date <= q.to)
  );
}
export function selectedPnl(s: Strategy, q: AnalyticsQuery): string | null {
  return q.basis === "broker" ? s.brokerPnl : s.reconstructedPnl;
}
export interface AnalyticsOptions {
  campaignName?: string | undefined;
  accounts: string[];
  currencies: string[];
  symbols: string[];
  underlyings: { key: string; label: string }[];
  strategyTypes: string[];
  assetClasses: string[];
  openHoldings: OpenHolding[];
  latestActivityDate: string | null;
  /** Labels in use; absent when the snapshot carries no tag index. */
  tags?: { setups: string[]; mistakes: string[]; tags: string[] };
}
export interface OpenHolding {
  symbol: string;
  underlying: string;
  expiry: string | null;
  strike: string | null;
  putCall: "P" | "C" | null;
}
/** Distinct contracts with a non-zero remaining position, sorted by symbol. */
function openHoldings(
  open: readonly Strategy[],
  instruments: ReadonlyMap<string, Instrument>,
): OpenHolding[] {
  const held = new Map<string, OpenHolding>();
  for (const strategy of open)
    for (const position of strategy.positions) {
      const instrument = instruments.get(position.instrumentKey);
      if (!instrument || !/[1-9]/.test(position.quantity)) continue;
      const symbol = normalizeSymbol(instrument.symbol);
      held.set(symbol, {
        symbol,
        underlying: underlyingSymbol(instrument),
        expiry: instrument.expiry,
        strike: instrument.strike,
        putCall: instrument.putCall,
      });
    }
  return [...held.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}
function latestDay(dates: readonly (string | null)[]): string | null {
  return dates.reduce<string | null>(
    (latest, date) =>
      date !== null && validDay(date) && (latest === null || date > latest)
        ? date
        : latest,
    null,
  );
}
export interface AnalyticsScope {
  snapshot: AnalyticsSnapshot;
  query: AnalyticsQuery & { unit: "lifecycle" | "strategy" };
  options: AnalyticsOptions;
  selected: Strategy[];
  closed: Strategy[];
  currentOpen: Strategy[];
  unresolved: Strategy[];
  undatedClosed: Strategy[];
  executions: Execution[];
  lifecycleMembers: ReturnType<typeof indexLifecycleMembers> | undefined;
  attribution: Map<string, { underlying: string; assetClass: string }>;
  excludedUnallocated: number;
  /** Tags per analytics unit; absent when the snapshot carries no tag index. */
  tags?: UnitTagIndex;
}
function index(snapshot: AnalyticsSnapshot) {
  const exec = new Map(
    (snapshot.ledger?.executions ?? []).map((x) => [x.key, x]),
  );
  const members = new Map<string, Execution[]>();
  for (const a of snapshot.projection?.allocations ?? []) {
    const e = exec.get(a.executionKey);
    if (e) {
      const rows = members.get(a.strategyId) ?? [];
      rows.push(e);
      members.set(a.strategyId, rows);
    }
  }
  return { exec, members };
}
export function strategyUnderlying(
  strategyId: string,
  snapshot: AnalyticsSnapshot,
): string {
  const { members } = index(snapshot);
  return bucket(
    (members.get(strategyId) ?? []).map((e) => underlyingSymbol(e.instrument)),
  );
}
export function resolveScope(
  tagged: TaggedSnapshot,
  input: AnalyticsQuery,
): AnalyticsScope {
  let snapshot: AnalyticsSnapshot = tagged;
  const lifecycleMode = input.unit !== "strategy";
  if (!lifecycleMode && input.campaignId)
    invalid("Campaign filters require lifecycle mode.");
  if (lifecycleMode) snapshot = lifecycleSnapshot(snapshot);
  const lifecycleData = snapshot.projection?.lifecycles;
  const cycles = new Map(
    (lifecycleData?.lifecycles ?? []).map((cycle) => [cycle.id, cycle]),
  );
  const all = snapshot.projection?.strategies ?? [];
  const tags =
    tagged.strategyTags === undefined
      ? undefined
      : unitTagIndex(
          tagged.strategyTags,
          lifecycleMode ? (lifecycleData?.lifecycles ?? []) : undefined,
        );
  const { exec, members } = index(snapshot);
  const executions = [...exec.values()];
  const sorted = (values: string[]) => [...new Set(values)].sort();
  const attribution = new Map(
    all.map((s) => [
      s.id,
      {
        underlying: bucket(
          (members.get(s.id) ?? []).map((e) => underlyingSymbol(e.instrument)),
        ),
        assetClass: bucket(
          (members.get(s.id) ?? []).map((e) => e.instrument.assetClass),
        ),
      },
    ]),
  );
  const keys = sorted(
    [...attribution.values()]
      .map((x) => x.underlying)
      .concat(executions.map((e) => `value:${underlyingSymbol(e.instrument)}`)),
  );
  const currencies = sorted([
    ...all.map((s) => s.currency),
    ...executions.map((e) => e.currency),
  ]);
  const matchesAccount = (s: Strategy) =>
    !input.account ||
    (lifecycleMode
      ? cycles.get(s.id)?.account === input.account
      : members.get(s.id)?.some((e) => e.account === input.account));
  const baseOptions = {
    ...(input.campaignId
      ? {
          campaignName: lifecycleData?.campaigns.find(
            (c) => c.id === input.campaignId,
          )?.name,
        }
      : {}),
    accounts: sorted(
      [
        ...executions.map((e) => e.account),
        ...[...cycles.values()].map((c) => c.account),
      ].filter(Boolean),
    ),
    currencies: input.account
      ? sorted([
          ...all.filter(matchesAccount).map((s) => s.currency),
          ...executions
            .filter((e) => e.account === input.account)
            .map((e) => e.currency),
        ])
      : currencies,
    symbols: sorted(
      executions.map((e) => normalizeSymbol(e.instrument.symbol)),
    ),
    underlyings: keys.map((key) => ({ key, label: bucketLabel(key) })),
    strategyTypes: sorted(all.map((s) => s.type)),
    assetClasses: sorted(executions.map((e) => e.instrument.assetClass)),
  };
  const query = {
    ...input,
    unit: lifecycleMode ? ("lifecycle" as const) : ("strategy" as const),
    ...(input.symbol ? { symbol: normalizeSymbol(input.symbol) } : {}),
    ...(input.underlying
      ? { underlying: normalizeUnderlyingKey(input.underlying) }
      : {}),
    ...normalizeTagFilters(input),
    currency: input.currency ?? baseOptions.currencies[0],
  };
  if (query.currency && !currencies.includes(query.currency))
    invalid("Currency is not present in this snapshot.");
  const inAccountCurrency = (e: Execution) =>
    e.currency === query.currency &&
    (!query.account || e.account === query.account);
  const selected = all.filter(
    (s) =>
      s.currency === query.currency &&
      (!query.campaignId ||
        cycles.get(s.id)?.campaignId === query.campaignId) &&
      matchesAccount(s) &&
      matchesTagFilters(tags, s.id, query) &&
      (!query.strategyType || s.type === query.strategyType) &&
      (!query.underlying ||
        attribution.get(s.id)?.underlying === query.underlying) &&
      (!query.symbol ||
        (members.get(s.id) ?? []).some(
          (e) => normalizeSymbol(e.instrument.symbol) === query.symbol,
        )) &&
      (!query.assetClass ||
        (members.get(s.id) ?? []).some(
          (e) => e.instrument.assetClass === query.assetClass,
        )),
  );
  const options: AnalyticsOptions = {
    ...baseOptions,
    openHoldings: openHoldings(
      all.filter(
        (s) =>
          s.currency === query.currency &&
          matchesAccount(s) &&
          (s.status === "open" || s.status === "partially_closed"),
      ),
      new Map(executions.map((e) => [e.instrument.key, e.instrument])),
    ),
    latestActivityDate: latestDay([
      ...selected.filter((s) => s.status === "closed").map((s) => s.closeDate),
      ...executions.filter(inAccountCurrency).map((e) => e.date),
    ]),
    ...(tags === undefined
      ? {}
      : {
          tags: unitVocabulary(
            tags,
            all
              .filter((s) => s.currency === query.currency && matchesAccount(s))
              .map((s) => s.id),
          ),
        }),
  };
  const selectedIds = new Set(selected.map((s) => s.id));
  const allocated = new Set(
    (snapshot.projection?.allocations ?? []).map((a) => a.executionKey),
  );
  const allowed = new Set(
    (snapshot.projection?.allocations ?? [])
      .filter((a) => selectedIds.has(a.strategyId))
      .map((a) => a.executionKey),
  );
  const baseExec = executions.filter(
    (e) =>
      e.currency === query.currency &&
      (!query.account || e.account === query.account) &&
      inPeriod(e.date, query) &&
      (lifecycleMode ||
        !query.symbol ||
        normalizeSymbol(e.instrument.symbol) === query.symbol) &&
      (lifecycleMode ||
        !query.assetClass ||
        e.instrument.assetClass === query.assetClass),
  );
  const strategySpecific = Boolean(
    query.strategyType ||
      query.underlying ||
      query.campaignId ||
      hasTagFilter(query) ||
      (lifecycleMode && (query.symbol || query.assetClass)),
  );
  const scopedExec = baseExec.filter(
    (e) =>
      (!strategySpecific || allowed.has(e.key)) &&
      (lifecycleMode ||
        !query.underlying ||
        query.underlying === "__multi__" ||
        query.underlying === "__unknown__" ||
        `value:${underlyingSymbol(e.instrument)}` === query.underlying),
  );
  const lifecycleMembers =
    lifecycleMode && strategySpecific
      ? indexLifecycleMembers(snapshot)
      : undefined;
  return {
    lifecycleMembers,
    snapshot,
    query,
    options,
    attribution,
    ...(tags === undefined ? {} : { tags }),
    selected,
    closed: selected.filter(
      (s) => s.status === "closed" && inPeriod(s.closeDate, query),
    ),
    currentOpen: selected.filter(
      (s) => s.status === "open" || s.status === "partially_closed",
    ),
    unresolved: selected.filter((s) => s.status === "unresolved"),
    undatedClosed: selected.filter(
      (s) => s.status === "closed" && (!s.closeDate || !validDay(s.closeDate)),
    ),
    executions: lifecycleMembers
      ? lifecycleExecutions(snapshot, selectedIds, scopedExec, lifecycleMembers)
      : scopedExec,
    excludedUnallocated: strategySpecific
      ? baseExec.filter((e) => !allocated.has(e.key)).length
      : 0,
  };
}
