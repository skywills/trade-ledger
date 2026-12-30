import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import {
  ALGORITHM_VERSION,
  activeLedgerSnapshot,
  activeProjection,
  rebuild,
} from "../../src/server/builds/service.js";
import { readConfig } from "../../src/server/config.js";
import {
  appendDecision,
  decisionWatermark,
} from "../../src/server/decisions/service.js";
import { registerIncomeRoutes } from "../../src/server/http/routes-income.js";
import { registerLifecycleRoutes } from "../../src/server/http/routes-lifecycles.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import { LEDGER_PARSER_VERSION } from "../../src/server/ledger/normalize.js";
import { createBackup } from "../../src/server/maintenance/backup.js";
import { restoreBackup } from "../../src/server/maintenance/restore.js";
import {
  closeStore,
  openStore,
  type Store,
} from "../../src/server/storage/database.js";
import { recordDecision } from "../../src/server/storage/decisions.js";
import { CURRENT_SCHEMA_VERSION } from "../../src/server/storage/migrations.js";
import type { AppError } from "../../src/shared/errors.js";
import { IncomeResponseSchema } from "../../src/shared/income.js";
import {
  incomeHeaders,
  incomeRow,
  incomeStatement,
} from "../fixtures/cash-ledger.js";
import {
  bothSettlements,
  cashRow,
  fundsCsv,
  settlementTrades,
} from "../fixtures/settlements.js";
import { ORIGIN } from "../helpers/chat.js";
import { createTestStore, type TestStore } from "../helpers/store.js";

const temp: string[] = [];
const stores: TestStore[] = [];
const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  await Promise.all(stores.splice(0).map((store) => store.dispose()));
  for (const dir of temp.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temp.push(dir);
  return dir;
}

async function upload(store: Store, text: string) {
  const preview = await previewImport(store, {
    bytes: new TextEncoder().encode(text),
    filename: "synthetic.csv",
    timezone: null,
  });
  return commitImport(store, preview.id);
}
async function build(store: Store, mode: "full" | "projection" = "full") {
  await rebuild(store, {
    mode,
    parserVersion: LEDGER_PARSER_VERSION,
    algorithmVersion: ALGORITHM_VERSION,
    signal: new AbortController().signal,
  });
  const ledger = activeLedgerSnapshot(store);
  if (!ledger) throw new Error("Missing build");
  return ledger;
}
/** Settlement trades plus option settlements, a BUY row and income rows. */
function statement(extra: Record<string, string>[] = []): string {
  return fundsCsv(
    [
      ...bothSettlements(),
      cashRow({
        ActivityCode: "BUY",
        TradeID: "long-open",
        ActivityDescription: "Buy SYN call",
        Debit: "-20",
      }),
      ...incomeStatement(),
      ...extra,
    ],
    incomeHeaders,
  );
}
async function seeded(extra: Record<string, string>[] = []) {
  const t = await createTestStore();
  stores.push(t);
  await upload(t.store, settlementTrades());
  const funds = await upload(t.store, statement(extra));
  return { ...t, funds, ledger: await build(t.store) };
}
async function incomeApp(store: Store) {
  const app = Fastify();
  app.setErrorHandler((e, _request, reply) => {
    const error = e as AppError;
    reply
      .code(error.statusCode ?? 500)
      .send({ code: error.code, message: error.message });
  });
  await registerIncomeRoutes(app, store);
  await registerLifecycleRoutes(app, store);
  closers.push(() => app.close());
  return app;
}
function cashCount(store: Store): number {
  return (
    store.db.prepare("SELECT COUNT(*) AS n FROM cash_entries").get() as {
      n: number;
    }
  ).n;
}

describe("cash ledger persistence", () => {
  it("retains income rows without double counting settlements or trades", async () => {
    const t = await seeded();
    // Settlement matching is unchanged by the income rows.
    expect(t.ledger.issues).toEqual([]);
    expect(
      t.ledger.executions.find((e) => e.brokerIds.TradeID === "short-close"),
    ).toMatchObject({ event: "cash_settlement", netCash: "-300" });
    expect(t.ledger.cash?.map((e) => [e.activityCode, e.amount])).toEqual([
      ["DIV", "50"],
      ["FRTAX", "-15"],
      ["PIL", "10"],
      ["CINT", "4.25"],
      ["DINT", "-1.25"],
      ["OFEE", "-4.5"],
      ["DEP", "1000"],
      ["ZZZ", "7"],
    ]);
    expect(t.ledger.cash?.every((e) => e.state === "ok")).toBe(true);
    // A projection-only rebuild reuses the ledger and its cash entries.
    expect((await build(t.store, "projection")).cash).toEqual(t.ledger.cash);
    expect(cashCount(t.store)).toBe(8);
  });

  it("rebuilds the cash ledger when an import is excluded", async () => {
    const t = await seeded();
    await recordDecision(t.store, {
      kind: "import_exclusion",
      author: "user",
      payload: { importId: t.funds.importId },
    });
    expect((await build(t.store)).cash).toEqual([]);
  });

  it("corroborates overlapping reports by TransactionID and flags the rest", async () => {
    const t = await seeded();
    await upload(
      t.store,
      fundsCsv(
        [
          incomeRow({ TransactionID: "T1" }),
          incomeRow({ Credit: "3", ActivityCode: "CINT", Date: "20261110" }),
          incomeRow({ Credit: "3", ActivityCode: "CINT", Date: "20261110" }),
        ],
        incomeHeaders,
      ),
    );
    const cash = (await build(t.store)).cash ?? [];
    expect(cash.filter((e) => e.transactionId === "T1")).toMatchObject([
      { state: "ok", evidence: 2, amount: "50" },
    ]);
    expect(cash.filter((e) => e.state === "ambiguous")).toHaveLength(2);
  });
});

describe("GET /api/analytics/income", () => {
  it("totals by category, month and underlying and reports coverage", async () => {
    const t = await seeded([
      incomeRow({ Credit: "abc", TransactionID: "bad" }),
      incomeRow({ CurrencyPrimary: "EUR", Credit: "8", TransactionID: "E1" }),
    ]);
    const app = await incomeApp(t.store);
    const response = await app.inject("/api/analytics/income");
    expect(response.statusCode).toBe(200);
    const body = IncomeResponseSchema.parse(response.json());
    expect(body.options).toEqual({
      accounts: ["SIM"],
      currencies: ["EUR", "USD"],
    });
    expect(body.currencies.map((c) => c.currency)).toEqual(["EUR", "USD"]);
    const usd = body.currencies[1];
    // 50 + 10 - 15 + 4.25 - 1.25 - 4.5; the deposit and ZZZ are not income.
    expect(usd?.netIncome).toBe("43.5");
    const totals = Object.fromEntries(
      (usd?.categories ?? []).map((c) => [c.category, c]),
    );
    expect(totals.dividend).toMatchObject({ total: "50", count: 1 });
    expect(totals.withholding_tax).toMatchObject({ total: "-15" });
    expect(totals.interest).toMatchObject({
      total: "3",
      credits: "4.25",
      debits: "-1.25",
      count: 2,
    });
    expect(totals.fee).toMatchObject({ total: "-4.5", credits: null });
    expect(totals.deposit_withdrawal).toMatchObject({ total: "1000" });
    expect(totals.other).toMatchObject({ total: "7", count: 1 });
    expect(usd?.byMonth.map((m) => [m.month, m.netIncome])).toEqual([
      ["2026-10", null],
      ["2026-11", "48"],
      ["2026-12", "-4.5"],
    ]);
    expect(usd?.byMonth[0]).toMatchObject({
      deposit_withdrawal: "1000",
      other: "7",
      dividend: null,
    });
    expect(usd?.byUnderlying).toEqual([
      {
        underlying: "SYN",
        dividends: "60",
        withholdingTax: "-15",
        net: "45",
        count: 3,
      },
    ]);
    expect(body.coverage).toEqual({
      total: 10,
      classified: 8,
      other: 1,
      ambiguous: 0,
      invalid: 1,
      restated: 0,
      otherCodes: [{ code: "ZZZ", count: 1, documented: false, meaning: null }],
    });
  });

  it("applies account, currency and date filters", async () => {
    const t = await seeded([
      incomeRow({ ClientAccountID: "SIM2", Credit: "9", TransactionID: "A2" }),
    ]);
    const app = await incomeApp(t.store);
    const get = async (query: string) =>
      IncomeResponseSchema.parse(
        (await app.inject(`/api/analytics/income?${query}`)).json(),
      );
    const november = await get(
      "account=SIM&currency=USD&from=2026-11-01&to=2026-11-30",
    );
    expect(november.filters).toEqual({
      account: "SIM",
      currency: "USD",
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(november.currencies[0]?.netIncome).toBe("48");
    expect(november.coverage.total).toBe(5);
    expect((await get("account=SIM2")).currencies[0]?.netIncome).toBe("9");
    expect((await get("account=NONE")).currencies).toEqual([]);
    expect((await get("currency=EUR")).currencies).toEqual([]);
  });

  it.each([
    "from=2026-13-01",
    "from=2026-12-02&to=2026-12-01",
    "account=",
    "unknown=1",
  ])("rejects %s", async (query) => {
    const t = await createTestStore();
    stores.push(t);
    const app = await incomeApp(t.store);
    const response = await app.inject(`/api/analytics/income?${query}`);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("INVALID_ANALYTICS_QUERY");
  });

  it("answers with empty totals before any build exists", async () => {
    const t = await createTestStore();
    stores.push(t);
    const app = await incomeApp(t.store);
    const body = IncomeResponseSchema.parse(
      (await app.inject("/api/analytics/income")).json(),
    );
    expect(body.buildId).toBeNull();
    expect(body.currencies).toEqual([]);
    expect(body.coverage.total).toBe(0);
  });
});

describe("campaign dividends", () => {
  it("reports dividends beside, not inside, campaign P&L", async () => {
    const t = await seeded([
      // Inside the campaign's span (opened 2026-09-01, closed 2026-10-16).
      incomeRow({ Date: "20261001", Credit: "20", TransactionID: "C1" }),
      incomeRow({
        Date: "20261001",
        ActivityCode: "FRTAX",
        Credit: "",
        Debit: "-6",
        TransactionID: "C2",
      }),
      // Same day, no TransactionID, repeated: ambiguous and left out.
      incomeRow({ Date: "20261002", Credit: "1" }),
      incomeRow({ Date: "20261002", Credit: "1" }),
      // Another instrument in the span.
      incomeRow({
        Date: "20261001",
        Symbol: "OTHER",
        ActivityDescription: "OTHER dividend",
        TransactionID: "C3",
      }),
    ]);
    const cycles =
      activeProjection(t.store).projection?.lifecycles?.lifecycles ?? [];
    const cycle = cycles[0];
    if (!cycle) throw new Error("No cycle");
    await appendDecision(
      t.store,
      {
        kind: "wheel_campaign",
        clientRequestId: "campaign",
        author: "user",
        payload: {
          campaignId: "campaign",
          name: "SYN",
          account: cycle.account,
          currency: cycle.currency,
          underlyingKey: cycle.underlyingKey,
        },
      },
      decisionWatermark(t.store),
    );
    await appendDecision(
      t.store,
      {
        kind: "wheel_campaign_membership",
        clientRequestId: "member",
        author: "user",
        payload: { lifecycleId: cycle.id, campaignId: "campaign" },
      },
      decisionWatermark(t.store),
    );
    await build(t.store, "projection");
    const app = await incomeApp(t.store);
    const before = cycle.brokerPnl;
    const route = (await app.inject("/api/campaigns/campaign")).json();
    expect(route.dividends).toEqual({
      currency: "USD",
      from: "2026-09-01",
      to: "2026-10-16",
      dividends: "20",
      withholdingTax: "-6",
      net: "14",
      count: 2,
      excluded: 2,
    });
    expect(route.summary.broker.pnl.value).toBe(before);
  });
});

describe("migration 012", () => {
  it("applies on a schema-11 database and cascades with the ledger build", async () => {
    const dataDir = tempDir("cash-migrate-");
    const db = new Database(join(dataDir, "journal.sqlite"));
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const migrations = fileURLToPath(
      new URL("../../src/server/storage/migrations/", import.meta.url),
    );
    for (const file of readdirSync(migrations)
      .sort()
      .filter((name) => Number(name.slice(0, 3)) <= 11)) {
      db.exec(readFileSync(join(migrations, file), "utf8"));
      db.prepare("INSERT INTO schema_migrations VALUES (?, ?)").run(
        Number(file.slice(0, 3)),
        "2026-01-01T00:00:00.000Z",
      );
    }
    db.prepare(
      "INSERT INTO ledger_builds (id, input_manifest_hash, parser_version, status, created_at) VALUES ('old', 'h', 'flex-v1', 'complete', 'x')",
    ).run();
    db.close();

    const store = openStore(dataDir);
    try {
      expect(CURRENT_SCHEMA_VERSION).toBe(12);
      expect(
        store.db
          .prepare("SELECT MAX(version) AS v FROM schema_migrations")
          .get(),
      ).toEqual({ v: 12 });
      // A ledger retained from before the migration simply has no cash yet.
      expect(cashCount(store)).toBe(0);
      expect(
        store.db.prepare("SELECT id FROM ledger_builds").all(),
      ).toHaveLength(1);
    } finally {
      await closeStore(store);
    }
  });

  it("removes cash entries with their ledger build", async () => {
    const t = await seeded();
    expect(cashCount(t.store)).toBe(8);
    const fk = t.store.db.pragma("foreign_key_list(cash_entries)") as Array<{
      table: string;
      on_delete: string;
    }>;
    expect(fk.find((row) => row.table === "ledger_builds")?.on_delete).toBe(
      "CASCADE",
    );
  });
});

describe("maintenance with a cash ledger", () => {
  it("reset clears cash entries with the rest of the journal", async () => {
    const t = await seeded();
    expect(cashCount(t.store)).toBe(8);
    await closeStore(t.store);
    let store!: Store;
    const app = await createApp(
      readConfig({ DATA_DIR: t.dataDir, ALLOWED_ORIGIN: ORIGIN }),
      {
        onReady: (context) => {
          store = context.store;
        },
      },
    );
    closers.push(() => app.close());
    const income = await app.inject("/api/analytics/income");
    expect(income.json().coverage.total).toBe(8);
    const response = await app.inject({
      method: "POST",
      url: "/api/maintenance/reset",
      headers: { origin: ORIGIN },
      payload: { confirmation: "RESET" },
    });
    expect(response.statusCode).toBe(200);
    expect(cashCount(store)).toBe(0);
    expect((await app.inject("/api/imports")).json().total).toBe(0);
    expect(
      (await app.inject("/api/analytics/income")).json().coverage.total,
    ).toBe(0);
  });

  it("backup and restore round-trip the cash ledger", async () => {
    const t = await seeded();
    const archive = join(tempDir("cash-backup-"), "backup.tar");
    await createBackup(t.store, archive);
    const freshDir = join(tempDir("cash-restore-"), "data");
    await restoreBackup(archive, freshDir);
    const restored = openStore(freshDir);
    try {
      expect(activeLedgerSnapshot(restored)?.cash).toEqual(t.ledger.cash);
      expect(await build(restored)).toMatchObject({ cash: t.ledger.cash });
    } finally {
      await closeStore(restored);
    }
  });
});
