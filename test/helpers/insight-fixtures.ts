import { ALGORITHM_VERSION, rebuild } from "../../src/server/builds/service.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import { LEDGER_PARSER_VERSION } from "../../src/server/ledger/normalize.js";
import type { Store } from "../../src/server/storage/database.js";
import {
  buildExecutionTable,
  type ExecutionFields,
  executionRow,
} from "../fixtures/scenarios.js";

/** One synthetic option leg; two of these on separate orders form a spread candidate. */
export function optionLeg(
  order: string,
  fields: Partial<ExecutionFields> = {},
): ExecutionFields {
  const strike = fields.Strike ?? "100";
  const putCall = fields["Put/Call"] ?? "P";
  return executionRow({
    ClientAccountID: "SIM-S",
    AssetClass: "OPT",
    Symbol: `TEST ${strike}${putCall}`,
    UnderlyingSymbol: "TEST",
    Conid: `77${strike}${putCall === "P" ? "1" : "2"}`,
    CurrencyPrimary: "USD",
    TradeDate: "2026-09-03",
    DateTime: "2026-09-03 10:00:00",
    Quantity: "-1",
    TradePrice: "2",
    NetCash: "200",
    "Notes/Codes": "O",
    IBOrderID: order,
    BrokerageOrderID: order,
    IBExecID: `EXEC-${order}`,
    TradeID: `TRADE-${order}`,
    Expiry: "2026-12-18",
    Strike: strike,
    "Put/Call": putCall,
    Multiplier: "100",
    ...fields,
  });
}

/** A short put and a long put entered the same day as two broker orders. */
export const spreadLegs = [
  optionLeg("ORDER-SHORT", { Strike: "100", Quantity: "-1", NetCash: "250" }),
  optionLeg("ORDER-LONG", {
    Strike: "95",
    Quantity: "+1",
    NetCash: "-100",
    DateTime: "2026-09-03 10:00:30",
  }),
];

export function stockRow(
  id: string,
  fields: Partial<ExecutionFields> = {},
): ExecutionFields {
  return executionRow({
    ClientAccountID: "SIM-S",
    AssetClass: "STK",
    Conid: "123",
    Symbol: "ABC",
    CurrencyPrimary: "USD",
    TradeDate: "2026-09-03",
    DateTime: "2026-09-03 10:00:00",
    TradePrice: "10",
    NetCash: "-10",
    Quantity: "1",
    TradeID: id,
    IBExecID: `EXEC-${id}`,
    FifoPnlRealized: "0",
    "Notes/Codes": "O",
    ...fields,
  });
}

/** Imports the rows and activates a full rebuild; returns the new build id. */
export async function importAndBuild(
  store: Store,
  rows: ExecutionFields[],
  filename = "sim.csv",
): Promise<string> {
  const preview = await previewImport(store, {
    filename,
    bytes: buildExecutionTable(rows),
    timezone: "UTC",
  });
  await commitImport(store, preview.id);
  const result = await rebuild(store, {
    mode: "full",
    parserVersion: LEDGER_PARSER_VERSION,
    algorithmVersion: ALGORITHM_VERSION,
    signal: new AbortController().signal,
  });
  if (result.status !== "active") throw new Error("build did not activate");
  return result.id;
}
