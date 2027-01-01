import { validDay } from "../../shared/analytics.js";
import { Attribution } from "../../shared/attribution.js";
import type { Strategy } from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import { executionQuality } from "./execution-quality.js";
import { bands } from "./insights.js";
import { premiumComponents } from "./option-seller.js";
import { closedStats, divide, Money } from "./performance.js";
import { retention } from "./premiums.js";
import { type AnalyticsScope, bucketLabel, selectedPnl } from "./scope.js";

function band(start: string | null, end: string | null) {
  if (!start || !end || !validDay(start) || !validDay(end) || start > end)
    return "Unknown";
  const days = (Date.parse(end) - Date.parse(start)) / 86400000;
  return bands.find((b) => days <= b.end)?.label ?? "Unknown";
}
export function performanceAttribution(scope: AnalyticsScope) {
  const { snapshot, closed, query } = scope;
  const projection = snapshot.projection;
  const fills = new Map(snapshot.ledger?.executions.map((e) => [e.key, e]));
  const terms = new Map<string, Set<string>>();
  const assigned = new Set<string>();
  for (const a of projection?.allocations ?? []) {
    const e = fills.get(a.executionKey);
    if (!e) continue;
    if (e.event === "assignment") assigned.add(a.strategyId);
    if (a.role !== "open" || e.instrument.assetClass !== "OPT") continue;
    const set = terms.get(a.strategyId) ?? new Set<string>();
    set.add(band(e.date, e.instrument.expiry));
    terms.set(a.strategyId, set);
  }
  const rolled = new Set<string>();
  for (const link of (snapshot.rollOrigins?.projection ?? projection)?.links ??
    []) {
    if (link.type !== "roll") continue;
    for (const id of [link.from, link.to])
      rolled.add(snapshot.rollOrigins?.owners.get(id) ?? id);
  }
  const cycles = new Map(
    projection?.lifecycles?.lifecycles.map((c) => [c.id, c.componentIds]),
  );
  const hasRoll = (s: Strategy) =>
    query.unit === "strategy"
      ? rolled.has(s.id)
      : cycles.get(s.id)?.some((id) => rolled.has(id));
  const dimensions: [string, (s: Strategy) => string][] = [
    [
      "Underlying",
      (s) =>
        bucketLabel(scope.attribution.get(s.id)?.underlying ?? "__unknown__"),
    ],
    ["Strategy type", (s) => s.type],
    [
      "Entry DTE",
      (s) => {
        const values = terms.get(s.id);
        return !values
          ? "No option entry"
          : values.size > 1
            ? "Multiple bands"
            : ([...values][0] ?? "Unknown");
      },
    ],
    ["Holding period", (s) => band(s.openingDate, s.closeDate)],
    [
      "Setup",
      (s) => {
        const setups = scope.tags?.get(s.id)?.setups ?? [];
        return setups.length > 1
          ? "Multiple setups"
          : setups[0]
            ? `Setup · ${setups[0]}`
            : "No setup";
      },
    ],
    [
      "Assignment and roll",
      (s) => {
        const roll = hasRoll(s);
        return assigned.has(s.id)
          ? roll
            ? "Assigned and rolled"
            : "Assigned"
          : roll
            ? "Rolled"
            : "Neither recorded";
      },
    ],
    [
      "Roll participation",
      (s) => (hasRoll(s) ? "Recorded roll" : "No recorded roll"),
    ],
    ["Closing month", (s) => s.closeDate?.slice(0, 7) ?? "Unknown"],
  ];
  const indexes = new Map(closed.map((s, i) => [s, i]));
  function summarize(dimension: string, buckets: Map<string, Strategy[]>) {
    const rows = [...buckets].map(([label, members]) => {
      const { summary } = closedStats({ query, closed: members });
      return {
        label,
        ...summary,
        average: divide(summary.pnl, summary.eligible),
        unitIndexes: members.map((s) => indexes.get(s)),
      };
    });
    rows.sort((a, b) =>
      dimension === "Closing month"
        ? b.label.localeCompare(a.label)
        : Number(a.pnl === null) - Number(b.pnl === null) ||
          new Money(b.pnl ?? 0).cmp(a.pnl ?? 0) ||
          a.label.localeCompare(b.label),
    );
    return { dimension, rows };
  }
  const groups = dimensions.map(([dimension, key]) =>
    summarize(dimension, groupBy(closed, key)),
  );
  const mistakes = new Map<string, Strategy[]>();
  for (const s of closed)
    for (const tag of scope.tags?.get(s.id)?.mistakes ?? []) {
      const members = mistakes.get(tag) ?? [];
      members.push(s);
      mistakes.set(tag, members);
    }
  for (const [tag, members] of mistakes)
    if (members.length < 2) mistakes.delete(tag);
  groups.push(summarize("Recurring mistakes", mistakes));
  const { completed } = premiumComponents(scope);
  return Attribution.parse({
    quality: executionQuality(scope, completed),
    buildId: snapshot.buildId,
    premium: retention(completed),
    units: closed.map((s) => ({
      id: s.id,
      label: s.description || s.id,
      pnl: selectedPnl(s, query),
    })),
    groups,
  });
}
