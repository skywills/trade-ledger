import { join } from "node:path";
import { Decimal } from "decimal.js";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  ALGORITHM_VERSION,
  activeProjection,
  rebuild,
} from "../../src/server/builds/service.js";
import { notesInput } from "../../src/server/decisions/schemas.js";
import { appendDecision } from "../../src/server/decisions/service.js";
import { registerReviewRoutes } from "../../src/server/http/routes-review.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import { LEDGER_PARSER_VERSION } from "../../src/server/ledger/normalize.js";
import { createBackup } from "../../src/server/maintenance/backup.js";
import { restoreBackup } from "../../src/server/maintenance/restore.js";
import { closeStore, openStore } from "../../src/server/storage/database.js";
import { applyMigrations } from "../../src/server/storage/migrations.js";
import { buildExecutionTable, executionRow } from "../fixtures/scenarios.js";
import { createTestStore } from "../helpers/store.js";

let t: Awaited<ReturnType<typeof createTestStore>>;
let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  t = await createTestStore();
  app = Fastify();
  await registerReviewRoutes(app, t.store);
});
afterEach(async () => {
  await app.close();
  await t.dispose();
});
function row(account: string, id: string, quantity: string, pnl: string) {
  return executionRow({
    ClientAccountID: account,
    AssetClass: "STK",
    Conid: "123",
    Symbol: "ABC",
    CurrencyPrimary: "USD",
    TradeDate: "2026-09-03",
    DateTime: "2026-09-03 10:00:00",
    TradePrice: "10",
    NetCash: new Decimal(quantity).times(-10).toFixed(),
    Quantity: quantity,
    TradeID: id,
    FifoPnlRealized: pnl,
    "Notes/Codes": "O",
  });
}
async function add(rows: ReturnType<typeof row>[]) {
  const p = await previewImport(t.store, {
    filename: "sim.csv",
    bytes: buildExecutionTable(rows),
    timezone: "UTC",
  });
  return commitImport(t.store, p.id);
}
async function build() {
  const result = await rebuild(t.store, {
    mode: "full",
    algorithmVersion: ALGORITHM_VERSION,
    parserVersion: LEDGER_PARSER_VERSION,
    signal: new AbortController().signal,
  });
  expect(result.status).toBe("active");
  return result.id;
}
it("compares retained ledgers without switching active build or mixing accounts", async () => {
  await add([row("A", "same", "1", "0")]);
  const before = await build();
  await add([row("B", "same", "2", "")]);
  const after = await build();
  const res = await app.inject(`/api/insights/compare/${before}`);
  const summary = await app.inject(`/api/insights/compare/${before}/summary`);
  expect(summary.json()).toEqual({
    before: res.json().before,
    after: res.json().after,
    changedExecutions: 1,
    breakdown: { added: 1, removed: 0, revised: 0, allocation: 0, evidence: 0 },
  });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({
    before: { id: before },
    after: { id: after },
    changes: [{ kind: "added", after: { account: "B", quantity: "2" } }],
  });
  expect(res.json().after.groups).toContainEqual(
    expect.objectContaining({
      account: "B",
      executions: 1,
      brokerPnl: null,
      missing: 1,
    }),
  );
  expect(activeProjection(t.store).buildId).toBe(after);
  expect((await app.inject("/api/insights/compare/missing")).statusCode).toBe(
    404,
  );
});
it("counts earlier fills re-grouped by a later import separately from the new fills", async () => {
  const close = {
    ...row("A", "close", "-1", "2"),
    "Notes/Codes": "C",
    NetCash: "12",
    DateTime: "2026-09-04 10:00:00",
    TradeDate: "2026-09-04",
  };
  await add([close]);
  const before = await build();
  await add([row("A", "open", "1", "0")]);
  await build();
  const full = (await app.inject(`/api/insights/compare/${before}`)).json();
  const summary = (
    await app.inject(`/api/insights/compare/${before}/summary`)
  ).json();
  // One execution was imported, yet two changed: the earlier close now
  // belongs to the lifecycle anchored on the newly imported opening.
  expect(summary.changedExecutions).toBe(2);
  expect(summary.breakdown).toEqual({
    added: 1,
    removed: 0,
    revised: 0,
    allocation: 1,
    evidence: 0,
  });
  expect(
    full.changes.map((change: { kind: string }) => change.kind).sort(),
  ).toEqual(["added", "allocation"]);
});
it("keeps duplicate imports and decision-only rebuilds distinct from changed fills", async () => {
  const rows = [row("A", "one", "1", "0")];
  await add(rows);
  const first = await build();
  expect((await add(rows)).duplicate).toBe(true);
  await appendDecision(
    t.store,
    notesInput({ strategyId: "one", text: "reviewed" }),
    0,
  );
  await build();
  expect(
    (await app.inject(`/api/insights/compare/${first}`)).json(),
  ).toMatchObject({
    before: { watermark: 0 },
    after: { watermark: 1 },
    decisions: [{ kind: "notes", sequence: 1 }],
    changes: [],
  });
});
it("reports source evidence for incomplete P&L", async () => {
  await add([row("A", "one", "1", "")]);
  const buildId = await build();
  expect((await app.inject("/api/insights/quality")).json()).toMatchObject({
    buildId,
    missing: [{ account: "A", symbol: "ABC", sources: [{ rowNumber: 2 }] }],
  });
});
it("saves structured reviews with the originating scope and rejects stale reports", async () => {
  await add([row("A", "one", "1", "0")]);
  const buildId = await build();
  const payload = {
    buildId,
    filters: {
      currency: "USD",
      account: "A",
      unit: "strategy",
      basis: "broker",
    },
    notes: "journal",
    tags: ["entry"],
    thesis: "test",
    exit: "time",
    mistake: "early",
    discipline: "partial",
  };
  const save = () =>
    app.inject({ method: "POST", url: "/api/insights/reviews", payload });
  expect((await save()).statusCode).toBe(201);
  await build();
  expect((await save()).statusCode).toBe(409);
  expect(
    (await app.inject("/api/insights/reviews")).json().items,
  ).toMatchObject([{ review: payload }]);
  expect(activeProjection(t.store).projection?.watermark).toBe(0);
  const archive = join(t.dataDir, "review.tar"),
    destination = join(t.dataDir, "restored");
  await createBackup(t.store, archive);
  await restoreBackup(archive, destination);
  const restored = openStore(destination);
  try {
    const record = restored.db
      .prepare("SELECT review_json FROM report_reviews")
      .pluck()
      .get() as string;
    expect(JSON.parse(record).review).toMatchObject(payload);
  } finally {
    await closeStore(restored);
  }
});
it("conserves exact split quantities and cash across repeated projection and isolates owners", async () => {
  for (const a of ["A", "B"]) {
    await add([
      row(a, "a", "0.1", "0"),
      row(a, "b", "0.2", "0"),
      {
        ...row(a, "c", "-0.3", "0"),
        "Notes/Codes": "C",
        DateTime: "2026-09-03 11:00:00",
      },
    ]);
  }
  await build();
  const snapshot = () => activeProjection(t.store).projection?.lifecycles;
  const first = snapshot();
  expect(first?.members.length).toBeGreaterThanOrEqual(6);
  for (const account of ["A", "B"]) {
    const ids = new Set(
      first?.lifecycles.filter((l) => l.account === account).map((l) => l.id),
    );
    const members = first?.members.filter((m) => ids.has(m.lifecycleId)) ?? [];
    expect(members.length).toBeGreaterThanOrEqual(3);
    for (const field of ["quantity", "netCash", "brokerPnl"] as const) {
      expect(
        members
          .reduce((s, m) => s.plus(m[field] ?? "NaN"), new Decimal(0))
          .toFixed(),
      ).toBe("0");
    }
  }
  await build();
  expect(snapshot()).toEqual(first);
});

it("shows both allocation slices and links a correction to the original logical key", async () => {
  await add([row("A", "T1", "1", "0")]);
  const previous = await build();
  await add([{ ...row("A", "T2", "2", "0"), OrigTradeID: "T1" }]);
  await build();
  const comparison = (
    await app.inject(`/api/insights/compare/${previous}`)
  ).json();
  expect(comparison.changes).toMatchObject([
    {
      kind: "revised",
      before: { quantity: "1", slices: [{ quantity: "1" }] },
      after: { quantity: "2", slices: [{ quantity: "2" }] },
    },
  ]);
});
it("does not guess a trading date from explicit UTC offsets crossing midnight", async () => {
  await add([
    { ...row("A", "T", "1", "0"), DateTime: "2026-09-03T00:10:00+02:00" },
  ]);
  await build();
  const result = (await app.inject("/api/insights/quality")).json();
  expect(result.issues).toContainEqual(
    expect.objectContaining({ code: "invalid_datetime.DateTime" }),
  );
});

it("returns the original review on concurrent retries and keeps edited drafts distinct", async () => {
  await add([row("A", "one", "1", "0")]);
  const buildId = await build();
  const save = (notes: string) =>
    app.inject({
      method: "POST",
      url: "/api/insights/reviews",
      payload: { buildId, filters: { currency: "USD" }, notes },
    });
  const [first, second] = await Promise.all([save("notes"), save("notes")]);
  expect([first.statusCode, second.statusCode].sort()).toEqual([200, 201]);
  expect(first.json()).toEqual(second.json());
  expect((await save("notes ")).json()).toEqual(first.json());
  expect((await save("edited")).statusCode).toBe(201);
  expect((await app.inject("/api/insights/reviews")).json().total).toBe(2);
});
it("upgrades a populated v9 journal and its backup, retaining its active build and decision", async () => {
  await add([row("A", "one", "1", "0")]);
  await appendDecision(
    t.store,
    notesInput({ strategyId: "one", text: "retained" }),
    0,
  );
  const id = await build();
  // Migration 10 only adds report_reviews and 11 only the Flex fetch tables. Reconstruct the prior schema in this disposable fixture.
  t.store.db.exec(
    "DROP TABLE flex_fetch_runs; DROP TABLE flex_settings; DROP TABLE report_reviews; DELETE FROM schema_migrations WHERE version>=10",
  );
  const archive = join(t.dataDir, "legacy.tar");
  expect((await createBackup(t.store, archive)).schemaVersion).toBe(9);
  const restored = join(t.dataDir, "legacy-copy");
  await restoreBackup(archive, restored);
  const copy = openStore(restored);
  try {
    for (const store of [t.store, copy]) {
      applyMigrations(store.db);
      applyMigrations(store.db);
      expect(
        store.db
          .prepare("SELECT count(*) FROM schema_migrations WHERE version=10")
          .pluck()
          .get(),
      ).toBe(1);
      expect(
        store.db.prepare("SELECT count(*) FROM report_reviews").pluck().get(),
      ).toBe(0);
      expect(activeProjection(store)).toMatchObject({
        buildId: id,
        projection: { watermark: 1 },
      });
      expect(
        store.db.prepare("SELECT count(*) FROM imports").pluck().get(),
      ).toBe(1);
      expect(store.db.pragma("foreign_key_check")).toEqual([]);
    }
  } finally {
    await closeStore(copy);
  }
});
