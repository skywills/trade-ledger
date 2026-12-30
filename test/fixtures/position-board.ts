import type { Instrument } from "../../src/shared/domain.js";
import {
  execution,
  type FixtureSnapshot,
  snapshot,
  strategy,
} from "./analytics.js";

export function optionContract(patch: Partial<Instrument> = {}): Instrument {
  const base = {
    assetClass: "OPT",
    symbol: "XYZ",
    underlying: "XYZ",
    conid: null,
    expiry: "2026-10-23",
    strike: "100",
    putCall: "P" as const,
    multiplier: "100",
    ...patch,
  };
  return {
    key:
      patch.key ??
      `OPT:${base.underlying}:${base.expiry}:${base.strike}:${base.putCall}`,
    ...base,
  };
}

export const stockContract: Instrument = {
  key: "STK:XYZ",
  assetClass: "STK",
  symbol: "XYZ",
  underlying: "XYZ",
  conid: null,
  expiry: null,
  strike: null,
  putCall: null,
  multiplier: "1",
};

export interface Holding {
  id: string;
  instrument: Instrument;
  /** Signed quantity of the opening fill. */
  opened: string;
  /** Net cash of the opening fill (positive is cash received). */
  netCash: string;
  /** Signed remaining quantity; defaults to `opened`. */
  remaining?: string;
  account?: string;
  currency?: string;
  type?: string;
}

/** One strategy, one opening fill and one open allocation per holding. */
export function boardSnapshot(holdings: Holding[]): FixtureSnapshot {
  const s = snapshot();
  s.ledger.executions = holdings.map((h) =>
    execution({
      key: `open-${h.id}`,
      account: h.account ?? "SIM",
      currency: h.currency ?? "USD",
      instrument: h.instrument,
      quantity: h.opened,
      netCash: h.netCash,
      action: "open",
    }),
  );
  s.projection.strategies = holdings.map((h) =>
    strategy({
      id: h.id,
      type: h.type ?? "custom",
      description: `${h.id} trade`,
      currency: h.currency ?? "USD",
      status: "open",
      closeDate: null,
      expiry: h.instrument.expiry,
      positions: [
        {
          instrumentKey: h.instrument.key,
          quantity: h.remaining ?? h.opened,
        },
      ],
    }),
  );
  s.projection.allocations = holdings.map((h) => ({
    strategyId: h.id,
    executionKey: `open-${h.id}`,
    quantity: h.opened,
    netCash: h.netCash,
    brokerPnl: null,
    pnlEstimated: false,
    role: "open" as const,
  }));
  return s;
}
