import { Decimal } from "decimal.js";
import type { Instrument } from "../../shared/domain.js";
import { normalizeDate } from "../../shared/timestamps.js";
export type Contract = Pick<
  Instrument,
  | "assetClass"
  | "symbol"
  | "conid"
  | "expiry"
  | "strike"
  | "putCall"
  | "multiplier"
  | "underlying"
>;
export function fallback(c: Contract) {
  if (c.assetClass === "STK" && c.symbol)
    return JSON.stringify(["STK", c.symbol]);
  if (
    c.assetClass === "OPT" &&
    c.symbol &&
    c.underlying &&
    c.expiry &&
    c.strike &&
    c.putCall &&
    c.multiplier &&
    new Decimal(c.multiplier).gt(0)
  )
    return JSON.stringify([
      "OPT",
      c.symbol,
      c.underlying,
      c.expiry,
      new Decimal(c.strike).toFixed(),
      c.putCall,
      new Decimal(c.multiplier).toFixed(),
    ]);
  return null;
}

export function parsePosition(f: Record<string, string>, malformed: boolean) {
  const field = (k: string) => f[k]?.trim() ?? "";
  const owner = field("ClientAccountID");

  const currency = field("CurrencyPrimary").toUpperCase(),
    date = normalizeDate(f.ReportDate);
  const quantity = amount(f.Position ?? f.Quantity);
  const right = field("Put/Call").toUpperCase();
  const contract: Contract = {
    assetClass: field("AssetClass").toUpperCase(),
    symbol: field("Symbol"),
    conid: /^[1-9]\d*$/.test(field("Conid")) ? field("Conid") : null,
    expiry: normalizeDate(f.Expiry),
    multiplier: amount(f.Multiplier),
    strike: amount(f.Strike),
    underlying: field("UnderlyingSymbol") || null,
    putCall: right === "P" || right === "C" ? right : null,
  };
  const reason = malformed
    ? "Column count mismatch"
    : field("Model") ||
        !["", "SUMMARY"].includes(field("LevelOfDetail").toUpperCase())
      ? "Only account-level summaries are comparable"
      : !owner || !date || !/^[A-Z]{3}$/.test(currency) || quantity === null
        ? "Invalid account, report date, currency or quantity"
        : !contract.assetClass || (!contract.conid && !fallback(contract))
          ? "Insufficient contract identity"
          : null;

  if (reason || !date || quantity === null)
    return { owner, reason: reason ?? "Invalid statement" } as const;
  return { owner, currency, date, quantity, contract, reason: null } as const;
}
export function amount(raw?: string) {
  const value = raw?.trim();
  if (!value || !/^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    return null;
  return new Decimal(value.replaceAll(",", "")).toFixed();
}
