import { afterEach, beforeEach, expect, it } from "vitest";
import { positionCheck } from "../../src/server/analytics/position-check.js";
import { readReview, saveReview } from "../../src/server/analytics/reviews.js";
import { readAnalyticsSnapshot } from "../../src/server/analytics/snapshot.js";
import { ALGORITHM_VERSION, rebuild } from "../../src/server/builds/service.js";
import {
  readStrategyMetadata,
  readStrategyTagIndex,
} from "../../src/server/decisions/read.js";
import {
  groupMergeInput,
  notesInput,
  stopLossInput,
  strategyTagsInput,
} from "../../src/server/decisions/schemas.js";
import { appendDecision } from "../../src/server/decisions/service.js";
import {
  commitImport,
  previewImport,
  readPreviewSummary,
} from "../../src/server/imports/service.js";
import { resolveIdentities } from "../../src/server/ledger/identity.js";
import { LEDGER_PARSER_VERSION } from "../../src/server/ledger/normalize.js";
import {
  buildExecutionTable,
  type ExecutionFields,
} from "../fixtures/scenarios.js";
import { spreadLegs, stockRow } from "../helpers/insight-fixtures.js";
import { createTestStore } from "../helpers/store.js";

let t: Awaited<ReturnType<typeof createTestStore>>;
beforeEach(async () => {
  t = await createTestStore();
});
afterEach(async () => {
  await t.dispose();
});
const preview = (rows: ExecutionFields[], extra = "") =>
  previewImport(t.store, {
    filename: "flex.csv",
    timezone: "UTC",
    bytes: Buffer.from(
      [
        rows.length ? Buffer.from(buildExecutionTable(rows)).toString() : "",
        extra,
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  });
async function build() {
  const b = await rebuild(t.store, {
    mode: "full",
    parserVersion: LEDGER_PARSER_VERSION,
    algorithmVersion: ALGORITHM_VERSION,
    signal: new AbortController().signal,
  });
  expect(b.status).toBe("active");
  const { ledger, projection } = readAnalyticsSnapshot(t.store);
  if (!ledger || !projection) throw Error("Expected an active build");
  return { ledger, projection, buildId: b.id };
}
async function load(rows: ExecutionFields[], extra = "") {
  const p = await preview(rows, extra);
  await commitImport(t.store, p.id);
  return build();
}
it("enriches both legs without changing trade keys, merge, stop or note anchors", async () => {
  const sparse = spreadLegs.map((row) => ({ ...row, Conid: "" }));
  const original = await load(sparse);
  const [a, b] = original.projection.strategies;
  if (!a || !b) throw Error("missing trades");
  await appendDecision(
    t.store,
    notesInput({ strategyId: a.id, text: "thesis" }),
    0,
  );
  await appendDecision(
    t.store,
    stopLossInput({ strategyId: b.id, price: "1.2" }),
    1,
  );
  await appendDecision(
    t.store,
    groupMergeInput({ chosenStrategyId: a.id, mergedStrategyIds: [b.id] }),
    2,
  );
  await appendDecision(
    t.store,
    strategyTagsInput({ strategyId: a.id, setup: "planned" }),
    3,
  );
  const before = await build();
  const saved = await saveReview(t.store, {
    buildId: before.buildId,
    filters: { currency: "USD", unit: "strategy", basis: "broker" },
    notes: "pre-enrichment",
  });
  const p = await preview([...spreadLegs, stockRow("new")]);
  expect(p.enrichment).toMatchObject({
    existing: 2,
    added: 1,
    enriched: 2,
    unchanged: 0,
    conflicts: 0,
  });
  expect(readPreviewSummary(t.store, p.id).preview.enrichment).toEqual(
    p.enrichment,
  );
  await commitImport(t.store, p.id);
  const after = await build();
  expect(readReview(t.store, saved.item.id)).toEqual(saved.item);
  expect(readStrategyMetadata(t.store, a.id).notes).toBe("thesis");
  expect(readStrategyMetadata(t.store, b.id).stopLoss).toBe("1.2");
  expect(readStrategyTagIndex(t.store).get(a.id)?.setup).toBe("planned");
  for (const e of original.ledger.executions) {
    const now = after.ledger.executions.find((x) => x.key === e.key);
    expect(now?.instrument.key).toBe(e.instrument.key);
    expect(now?.instrument.conid).toBeTruthy();
    expect(now?.sources).toHaveLength(2);
  }
  expect(after.projection.strategies).toEqual(
    expect.arrayContaining(before.projection.strategies),
  );
  expect(
    (await preview([...spreadLegs, stockRow("new")])).enrichment,
  ).toMatchObject({ added: 0, enriched: 0, unchanged: 3 });
});
it("protects weak execution keys and cash when the same whole statement is enriched", async () => {
  const original = [
    stockRow("a", { Conid: "" }),
    stockRow("b", {
      IBExecID: "",
      TradeID: "",
      Conid: "",
      DateTime: "2026-09-03 14:00:00",
    }),
  ];
  const cash =
    "ClientAccountID,CurrencyPrimary,Date,ActivityCode,ActivityDescription,Amount\nSIM-S,USD,20260903,DIV,Dividend,2";
  const before = await load(original, cash);
  const full = original.map((r) => ({ ...r, Conid: "123" }));
  const p = await preview(full, cash);
  expect(p.enrichment).toMatchObject({
    existing: 2,
    enriched: 2,
    added: 0,
    conflicts: 0,
  });
  await commitImport(t.store, p.id);
  const after = await build();
  expect(after.ledger.executions.map((e) => e.key).sort()).toEqual(
    before.ledger.executions.map((e) => e.key).sort(),
  );
  expect(
    after.ledger.executions.every(
      (e) => e.instrument.conid === "123" && e.sources.length === 2,
    ),
  ).toBe(true);
  expect(after.ledger.cash).toEqual(before.ledger.cash);
});
it("does not guess an ID for a partial overlap with an unidentified fill", async () => {
  const weak = stockRow("weak", { IBExecID: "", TradeID: "" });
  await load([stockRow("other", { Conid: "" }), { ...weak, Conid: "" }]);
  const p = await preview([weak]);
  expect(p.enrichment?.conflicts).toBe(1);
  expect(p.committable).toBe(false);
});
it("does not let a missing ID bridge conflicting broker identifiers or changed cash", async () => {
  await load([stockRow("a", { Conid: "" })]);
  expect(
    (await preview([stockRow("a", { NetCash: "-500" })])).enrichment?.conflicts,
  ).toBe(1);
  await load([stockRow("a")]);
  expect(
    (await preview([stockRow("a", { Conid: "998" })])).enrichment?.conflicts,
  ).toBe(1);
});
it("uses a dated, unambiguous position as metadata without creating trades or rekeying decisions", async () => {
  const before = await load([stockRow("old", { Conid: "" })]);
  const csv =
    "ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity,LevelOfDetail\nSIM-S,20260904,USD,STK,ABC,123,1,SUMMARY";
  const p = await preview([], csv);
  expect(p.enrichment).toMatchObject({ existing: 1, enriched: 1, added: 0 });
  await commitImport(t.store, p.id);
  const after = await build();
  expect(after.ledger.executions).toHaveLength(1);
  expect(after.ledger.executions[0]?.instrument).toEqual({
    ...before.ledger.executions[0]?.instrument,
    statementConid: "123",
  });
  expect(after.projection.strategies).toEqual(before.projection.strategies);
});
it("keeps a historical stock opening matched to a future close with Conid", async () => {
  await load([stockRow("o", { Conid: "" })]);
  const after = await load([
    stockRow("c", {
      "Notes/Codes": "C",
      Quantity: "-1",
      NetCash: "12",
      FifoPnlRealized: "2",
      DateTime: "2026-09-03 14:00:00",
    }),
  ]);
  expect(after.projection.strategies).toMatchObject([
    { status: "closed", brokerPnl: "2" },
  ]);
});
it("accepts seven-column option summaries only when OCC terms agree with a unique legacy contract", async () => {
  const leg = spreadLegs[0];
  if (!leg) throw Error("missing option");
  await load([{ ...leg, Symbol: "TEST  261218P00100000", Conid: "" }]);
  const header =
    "ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity";
  const body = "SIM-S,20260904,USD,OPT,TEST  261218P00100000,123,-1";
  const good = await preview([], [header, body].join("\n"));
  expect(good.enrichment?.enriched).toBe(1);
  const competing = await preview(
    [],
    [header, body, body.replace(",123,", ",124,")].join("\n"),
  );
  expect(competing.enrichment?.enriched).toBe(0);
  const stale = await preview(
    [],
    [header, body.replace("20260904", "20250904")].join("\n"),
  );
  expect(stale.enrichment?.enriched).toBe(0);
});
it("rechecks a weak overlap when another file was committed since preview", async () => {
  const weak = stockRow("weak", { IBExecID: "", TradeID: "" });
  const earlier = await preview([weak]);
  await load([stockRow("other", { Conid: "" }), { ...weak, Conid: "" }]);
  await expect(commitImport(t.store, earlier.id)).rejects.toMatchObject({
    code: "IMPORT_PREVIEW_STALE",
  });
});

it("keeps dated position evidence out of closed trades and never uses a differing quantity to patch history", async () => {
  const initial = stockRow("first", { Conid: "" });
  const header =
    "ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity";
  await load([initial]);
  const mismatch = await preview(
    [],
    [header, "SIM-S,20260903,USD,STK,ABC,123,2"].join("\n"),
  );
  expect(mismatch.enrichment?.enriched).toBe(0);
  await load([
    stockRow("close", {
      Conid: "",
      Quantity: "-1",
      "Notes/Codes": "C",
      NetCash: "12",
      FifoPnlRealized: "2",
      DateTime: "2026-09-03 14:00:00",
    }),
    stockRow("later", {
      Conid: "",
      TradeDate: "2026-09-05",
      DateTime: "2026-09-05 14:00:00",
    }),
  ]);
  const snapshot = await load(
    [],
    [
      header,
      "SIM-S,20260903,USD,STK,ABC,100,1",
      "SIM-S,20260905,USD,STK,ABC,123,1",
    ].join("\n"),
  );
  expect(
    snapshot.ledger.executions
      .filter((e) => e.date === "2026-09-03")
      .map((e) => e.instrument.conid),
  ).toEqual([null, null]);
  expect(
    snapshot.ledger.executions.find((e) => e.date === "2026-09-05")?.instrument
      .statementConid,
  ).toBe("123");
  // A broker position snapshot must never split one stock into two
  // identities when evaluating historical covered-call candidates.
  expect(
    new Set(
      snapshot.ledger.executions.map(
        (e) => e.instrument.conid ?? e.instrument.key,
      ),
    ).size,
  ).toBe(1);
});
it.each(["", "123"])(
  "adds only positions to a retained export with Conid %s, keeping weak fills and cash once",
  async (Conid) => {
    const rows = [
      stockRow("a", { Conid }),
      stockRow("b", {
        IBExecID: "",
        TradeID: "",
        Conid,
        DateTime: "2026-09-03 14:00:00",
      }),
    ];
    const cash =
      "ClientAccountID,CurrencyPrimary,Date,ActivityCode,ActivityDescription,Amount\nSIM-S,USD,20260903,DIV,Dividend,2";
    const old = await load(rows, cash);
    const next = await preview(
      rows,
      cash +
        "\nClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity\nSIM-S,20260903,USD,STK,ABC,123,2",
    );
    expect(next.enrichment).toMatchObject({
      added: 0,
      enriched: Conid ? 0 : 2,
      conflicts: 0,
    });
    await commitImport(t.store, next.id);
    const updated = await build();
    expect(updated.ledger.executions.map((e) => e.key)).toEqual(
      old.ledger.executions.map((e) => e.key),
    );
    expect(updated.ledger.cash).toEqual(old.ledger.cash);
  },
);
it("blocks changing an existing exec-only decision key during enrichment", async () => {
  await load([stockRow("a", { TradeID: "", Conid: "" })]);
  expect((await preview([stockRow("a")])).committable).toBe(false);
});
it("blocks splitting a retained key across two broker contracts", async () => {
  await load(["a", "b"].map((id) => stockRow(id, { Conid: "" })));
  expect(
    (await preview([stockRow("a"), stockRow("b", { Conid: "456" })]))
      .committable,
  ).toBe(false);
});
it("blocks a partial replay with an unchanged unidentified fill", async () => {
  const weak = stockRow("w", {
    TradeID: "",
    IBExecID: "",
    Conid: "",
    DateTime: "2026-09-03 12:00:00",
  });
  await load([stockRow("a", { Conid: "" }), weak]);
  expect(
    (await preview([stockRow("a"), weak, stockRow("c")])).committable,
  ).toBe(false);
});
it("keeps P&L supplied by a second legacy source after an enriched replay", async () => {
  const [e] = (await load([stockRow("a", { Conid: "" })])).ledger.executions;
  if (!e) throw Error("missing fill");
  const candidates = ["a", "b", "c"].map((importId) => ({
    source: { importId, rowNumber: 2 },
    importRowId: importId,
    execution: {
      ...e,
      brokerPnl: importId === "b" ? "25" : null,
      instrument: { ...e.instrument, conid: importId === "c" ? "123" : null },
    },
  }));
  expect(resolveIdentities(candidates).transactions[0]?.merged.brokerPnl).toBe(
    "25",
  );
});

const history = (account: string) =>
  ["a", "b"].map((id) => stockRow(id, { ClientAccountID: account }));
const holding =
  "ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity,PositionValue,MarkPrice,FifoPnlUnrealized\nU123XXXX,20260903,USD,STK,ABC,123,2,24,12,4";
it("maps only dated positions from a proven masked replay with explicit consent", async () => {
  const before = await load(history("U1234567"));
  const p = await preview(history("U123XXXX"), holding);
  expect(p.backfill).toMatchObject({
    source: "U123XXXX",
    target: "U1234567",
    matched: 2,
    positions: 1,
  });
  expect(p.counts.executions).toBe(0);
  expect(readPreviewSummary(t.store, p.id).preview.backfill).toEqual(
    p.backfill,
  );
  await expect(commitImport(t.store, p.id)).rejects.toMatchObject({
    code: "POSITION_TARGET_REQUIRED",
  });
  await expect(
    commitImport(t.store, p.id, { positionTarget: "U1230000" }),
  ).rejects.toMatchObject({ code: "POSITION_TARGET_REQUIRED" });
  const { importId } = await commitImport(t.store, p.id, {
    positionTarget: "U1234567",
  });
  const after = await build();
  expect(after.ledger.executions).toEqual(before.ledger.executions);
  expect(after.ledger.cash).toEqual(before.ledger.cash);
  expect(
    t.store.db
      .prepare(
        "select row_kind,json_extract(raw_fields_json,'$.ClientAccountID') account from import_rows where import_id=?",
      )
      .all(importId),
  ).toEqual([{ row_kind: "summary", account: "U123XXXX" }]);
  expect(
    positionCheck(t.store, {
      expectedBuildId: after.buildId,
      account: "U1234567",
    }).statements,
  ).toMatchObject([
    {
      sourceAccount: "U123XXXX",
      net: "24",
      unrealized: "4",
      rows: [{ status: "Matched" }],
    },
  ]);
  const repeat = await preview(history("U123XXXX"), holding);
  expect(
    (await commitImport(t.store, repeat.id, { positionTarget: "U1234567" }))
      .duplicate,
  ).toBe(true);
});
it("blocks partial or changed masked exports, missing positions and mismatched owners", async () => {
  await load(history("U1234567"));
  const rows = history("U123XXXX");
  for (const p of [
    await preview(rows.slice(0, 1), holding),
    await preview(
      rows.map((r) => ({ ...r, NetCash: "-99" })),
      holding,
    ),
    await preview(rows),
    await preview(rows, holding.replace("U123XXXX", "U000XXXX")),
  ]) {
    expect(p.committable).toBe(false);
    expect(p.backfill?.target).toBeNull();
  }
});
it("revalidates a masked match if a second possible account appears", async () => {
  await load(history("U1234567"));
  const p = await preview(history("U123XXXX"), holding);
  await load(history("U1239999"));
  await expect(
    commitImport(t.store, p.id, { positionTarget: "U1234567" }),
  ).rejects.toMatchObject({ code: "IMPORT_PREVIEW_STALE" });
  expect((await preview(history("U123XXXX"), holding)).committable).toBe(false);
});

it.each(["123", ""])(
  "protects an existing exec-only anchor when both exports have Conid %s",
  async (Conid) => {
    await load([stockRow("a", { TradeID: "", Conid })]);
    const next = await preview([stockRow("a", { Conid })]);
    expect(next.enrichment?.unsafe).toBe(1);
    expect(next.committable).toBe(false);
  },
);
it("detects a sparse weak replay even if preview preceded the richer import", async () => {
  const weak = stockRow("weak", {
    IBExecID: "",
    TradeID: "",
    DateTime: "2026-09-03 14:00:00",
  });
  const sparse = { ...weak, Conid: "" };
  const p = await preview([sparse]);
  await load([stockRow("other"), weak]);
  expect((await preview([sparse])).committable).toBe(false);
  await expect(commitImport(t.store, p.id)).rejects.toMatchObject({
    code: "IMPORT_PREVIEW_STALE",
  });
  expect(
    (await preview([{ ...stockRow("other"), Conid: "" }, sparse])).committable,
  ).toBe(false);
});
it("blocks a second Conid that would split an already matched open and close", async () => {
  const before = await load([
    stockRow("a", { Conid: "" }),
    stockRow("b", {
      Quantity: "-1",
      NetCash: "11",
      "Notes/Codes": "C",
      DateTime: "2026-09-03 12:00:00",
    }),
  ]);
  expect(before.projection.strategies[0]?.status).toBe("closed");
  const p = await preview([
    stockRow("c", { Conid: "456", DateTime: "2026-09-03 16:00:00" }),
  ]);
  expect(p.committable).toBe(false);
  expect(p.enrichment?.unsafe).toBeGreaterThan(0);
});
it("refuses malformed masked positions before presenting a backfill", async () => {
  await load(history("U1234567"));
  expect(
    (await preview(history("U123XXXX"), `${holding},extra`)).committable,
  ).toBe(false);
});
it("prevents a sparse replay from dropping a known broker result and contract key", async () => {
  await load([stockRow("a", { FifoPnlRealized: "25" })]);
  const p = await preview([stockRow("a", { Conid: "", FifoPnlRealized: "" })]);
  expect(p.committable).toBe(false);
});

it("does not use a malformed historical trade as evidence for a masked backfill", async () => {
  const csv = `${Buffer.from(buildExecutionTable(history("U1234567")))
    .toString()
    .trimEnd()},extra`;
  const p = await previewImport(t.store, {
    filename: "bad-history.csv",
    timezone: "UTC",
    bytes: Buffer.from(csv),
  });
  await commitImport(t.store, p.id);
  expect((await preview(history("U123XXXX"), holding)).committable).toBe(false);
});
