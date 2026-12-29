// Run with node --import tsx scripts/benchmark-analytics.ts. No SQLite or HTTP.
import { aggregateAnalytics } from "../src/server/analytics/aggregate.js";
import { serializeAnalyticsCsv } from "../src/server/analytics/csv.js";
import { lifecycleExecutions } from "../src/server/analytics/lifecycles.js";
import { dailySeries } from "../src/server/analytics/performance.js";
import { resolveScope } from "../src/server/analytics/scope.js";
import { parseExportQuery } from "../src/server/analytics/query.js";
import { execution, snapshot, strategy } from "../test/fixtures/analytics.js";
import type { LifecycleMember } from "../src/shared/lifecycles.js";

function median(fn: () => unknown) {
  fn();
  const samples = Array.from({ length: 3 }, () => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  });
  return samples.sort((a, b) => a - b)[1]?.toFixed(2);
}
console.log(
  process.version,
  "median milliseconds, three calls after one warm-up",
);
for (const count of [1000, 5000, 10000]) {
  const s = snapshot();
  const ids = new Set<string>();
  const members: LifecycleMember[] = [];
  s.projection.lifecycles = {
    version: 1,
    lifecycles: [],
    members,
    campaigns: [],
    issues: [],
    suggestions: [],
    valuations: [],
  };
  for (let i = 0; i < count; i++) {
    const id = String(i);
    ids.add(id);
    const date = new Date(Date.UTC(1990, 0, i + 1)).toISOString().slice(0, 10);
    s.ledger.executions.push(
      execution({
        key: id,
        date,
        instrument: { ...execution().instrument, underlying: String(i % 500) },
      }),
    );
    s.projection.strategies.push(
      strategy({ id, closeDate: date, brokerPnl: "1.25" }),
    );
    const allocation = {
      executionKey: id,
      strategyId: id,
      role: "close" as const,
    };
    s.projection.allocations.push({
      ...allocation,
      quantity: "1",
      netCash: "-100",
      brokerPnl: "1.25",
      pnlEstimated: false,
    });
    members.push({
      allocation,
      lifecycleId: id,
      quantity: "1",
      netCash: "-100",
      brokerPnl: "1.25",
      estimated: false,
      sources: [],
    });
  }
  const slice = () => lifecycleExecutions(s, ids, s.ledger.executions);
  const full = median(slice);
  for (const m of members.slice()) {
    m.quantity = "0.5";
    m.netCash = "-50";
    m.brokerPnl = "0.625";
    members.push({ ...m, lifecycleId: `other${m.lifecycleId}` });
  }
  const split = median(slice);
  const query = { unit: "strategy", basis: "broker" } as const;
  const scope = resolveScope(s, query);
  const csvQuery = parseExportQuery({ ...query, dataset: "transactions" });
  console.log({
    count,
    full,
    split,
    daily: median(() => dailySeries(scope)),
    aggregate: median(() => aggregateAnalytics(s, query)),
    csv: median(() => serializeAnalyticsCsv(s, csvQuery)),
  });
}
