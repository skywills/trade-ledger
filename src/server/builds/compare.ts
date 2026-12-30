import type { Execution, Projection } from "../../shared/domain.js";
import { AppError } from "../../shared/errors.js";
import type {
  AllocationSlice,
  BuildGroup,
  Comparison,
  ComparisonSummary,
} from "../../shared/insights.js";
import { Money } from "../analytics/performance.js";
import type { Store } from "../storage/database.js";
import { loadLedgerSnapshot } from "../storage/ledger.js";
import {
  type BuildRow,
  isRestorable,
  loadProjection,
  readActiveBuild,
  readBuild,
} from "./repository.js";

export function evidence(e: Execution) {
  const {
    key,
    account,
    currency,
    date,
    quantity,
    price,
    netCash,
    brokerPnl,
    sources,
  } = e;
  return {
    key,
    account,
    currency,
    date,
    quantity,
    price,
    netCash,
    brokerPnl,
    sources,
    symbol: e.instrument.symbol,
  };
}

function summarize(rows: Execution[], projection: Projection) {
  const cycles = projection.lifecycles;
  if (!cycles)
    throw new AppError(
      "LIFECYCLE_REBUILD_REQUIRED",
      "Choose a retained build with lifecycle data.",
      409,
    );
  const groups = new Map<string, BuildGroup>();
  function group(account: string, currency: string) {
    const key = JSON.stringify([account, currency]);
    let g = groups.get(key);
    if (!g) {
      g = {
        account,
        currency,
        executions: 0,
        missing: 0,
        knownPnl: "0",
        brokerPnl: "0",
        closedPnl: "0",
        open: 0,
        closed: 0,
        unresolved: 0,
        estimated: 0,
      };
      groups.set(key, g);
    }
    return g;
  }
  for (const e of rows) {
    const g = group(e.account, e.currency);
    g.executions++;
    if (e.brokerPnl === null) g.missing++;
    else g.knownPnl = new Money(g.knownPnl).plus(e.brokerPnl).toFixed();
    g.brokerPnl = g.missing ? null : g.knownPnl;
  }
  const estimated = new Set(
    cycles.members.filter((m) => m.estimated).map((m) => m.lifecycleId),
  );
  for (const l of cycles.lifecycles) {
    const g = group(l.account, l.currency);
    if (estimated.has(l.id)) g.estimated++;
    if (l.status === "unresolved") g.unresolved++;
    else if (l.status === "closed") {
      g.closed++;
      g.closedPnl =
        g.closedPnl === null || !l.complete || l.brokerPnl === null
          ? null
          : new Money(g.closedPnl).plus(l.brokerPnl).toFixed();
    } else g.open++;
  }
  return [...groups.values()];
}

function capture(db: Store["db"], build: BuildRow) {
  const projection = loadProjection(db, build.id);
  const ledger = loadLedgerSnapshot(db, build.ledger_build_id);
  const parser = db
    .prepare("SELECT parser_version FROM ledger_builds WHERE id=?")
    .pluck()
    .get(ledger.id) as string;
  const summary = {
    id: build.id,
    ledgerId: ledger.id,
    parser,
    algorithm: build.algorithm_version,
    watermark: build.decision_watermark,
    createdAt: build.created_at,
    groups: summarize(ledger.executions, projection),
  };
  const members = new Map<string, AllocationSlice[]>();
  for (const m of projection.lifecycles?.members ?? []) {
    const { strategyId, executionKey, role } = m.allocation;
    const list = members.get(executionKey) ?? [];
    list.push({
      lifecycleId: m.lifecycleId,
      strategyId,
      role,
      quantity: m.quantity,
      netCash: m.netCash,
      brokerPnl: m.brokerPnl,
      attribution: m.estimated
        ? "estimated"
        : (m.pnlAttribution ?? "unspecified"),
    });
    members.set(executionKey, list);
  }
  for (const list of members.values())
    list.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const detail = (e: Execution) => ({
    ...evidence(e),
    commission: e.commission,
    taxes: e.taxes,
    event: e.event,
    slices: members.get(e.key) ?? [],
  });
  // Ledger keys already encode broker aliases, corrections and weak source identities.
  const fills = new Map(
    ledger.executions.map((e) => [JSON.stringify([e.account, e.key]), e]),
  );
  return { summary, fills, members, detail };
}

export function compareBuilds(store: Store, id: string): Comparison;
export function compareBuilds(
  store: Store,
  id: string,
  mode: "summary",
): ComparisonSummary;
export function compareBuilds(
  store: Store,
  id: string,
  mode: "full" | "summary" = "full",
): Comparison | ComparisonSummary {
  const db = store.db;
  return db.transaction(() => {
    const current = readActiveBuild(db),
      prior = readBuild(db, id);
    if (!prior || !isRestorable(prior.status))
      throw new AppError(
        "BUILD_NOT_FOUND",
        "Refresh the retained build list.",
        404,
      );
    if (!current || prior.id === current.id)
      throw new AppError(
        "BUILD_CHANGED",
        "Choose a different retained build.",
        409,
      );
    const before = capture(db, prior),
      after = capture(db, current);
    let changedExecutions = 0;
    const breakdown: ComparisonSummary["breakdown"] = {
      added: 0,
      removed: 0,
      revised: 0,
      allocation: 0,
      evidence: 0,
    };
    const changes: Comparison["changes"] = [];
    for (const key of new Set([
      ...before.fills.keys(),
      ...after.fills.keys(),
    ])) {
      const a = before.fills.get(key),
        b = after.fills.get(key);
      const fields: string[] = [];
      if (a && b) {
        for (const field of Object.keys(a) as (keyof Execution)[]) {
          if (
            field !== "sources" &&
            JSON.stringify(a[field]) !== JSON.stringify(b[field])
          )
            fields.push(field);
        }
        if (
          JSON.stringify(before.members.get(a.key)) !==
          JSON.stringify(after.members.get(b.key))
        )
          fields.push("allocation");
        if (JSON.stringify(a.sources) !== JSON.stringify(b.sources))
          fields.push("evidence");
        if (!fields.length) continue;
      }
      changedExecutions++;
      const kind = !a
        ? "added"
        : !b
          ? "removed"
          : fields.some((f) => f !== "allocation" && f !== "evidence")
            ? "revised"
            : fields.includes("allocation")
              ? "allocation"
              : "evidence";
      breakdown[kind]++;
      if (mode === "summary") continue;
      changes.push({
        kind,
        fields,
        before: a ? before.detail(a) : null,
        after: b ? after.detail(b) : null,
      });
    }
    if (mode === "summary")
      return {
        before: before.summary,
        after: after.summary,
        changedExecutions,
        breakdown,
      };
    const low = Math.min(before.summary.watermark, after.summary.watermark);
    const high = Math.max(before.summary.watermark, after.summary.watermark);
    const decisions = db
      .prepare(
        "SELECT id,sequence,kind FROM decisions WHERE sequence>? AND sequence<=? ORDER BY sequence",
      )
      .all(low, high) as Comparison["decisions"];
    return { before: before.summary, after: after.summary, changes, decisions };
  })();
}
