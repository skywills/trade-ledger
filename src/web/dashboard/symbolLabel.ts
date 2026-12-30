import { Decimal } from "decimal.js";

/** The contract fields needed to describe a holding in words. */
export interface ContractParts {
  symbol: string;
  underlying: string;
  expiry: string | null;
  strike: string | null;
  putCall: "P" | "C" | null;
}
export interface SymbolOption {
  value: string;
  label: string;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const OCC = /^([A-Z0-9.]{1,6})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

function dayLabel(iso: string): string | null {
  const match = ISO_DAY.exec(iso);
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && month ? `${Number(match[3])} ${month} ${match[1]}` : null;
}

/**
 * "MSFT 16 Feb 2024 390 C" for an option contract; the plain symbol for
 * anything without a full expiry, strike and right. Display only: filters
 * keep using the raw symbol as their value.
 */
export function contractLabel(parts: ContractParts): string {
  const day = parts.expiry ? dayLabel(parts.expiry) : null;
  if (!day || parts.strike === null || parts.putCall === null)
    return parts.symbol;
  return `${parts.underlying} ${day} ${new Decimal(parts.strike).toString()} ${parts.putCall}`;
}

/** Readable form of a raw OCC option code; other symbols pass through. */
export function symbolLabel(symbol: string): string {
  const match = OCC.exec(symbol.trim());
  if (!match) return symbol;
  const [, underlying = "", yy, mm, dd, right, strike = "0"] = match;
  return contractLabel({
    symbol,
    underlying,
    expiry: `20${yy}-${mm}-${dd}`,
    strike: new Decimal(strike).div(1000).toString(),
    putCall: right === "P" ? "P" : "C",
  });
}

/** Open holdings as option groups: one per underlying, stock first. */
export function groupHoldings(
  holdings: readonly ContractParts[],
): { underlying: string; options: SymbolOption[] }[] {
  const groups = new Map<string, ContractParts[]>();
  for (const holding of holdings)
    groups.set(holding.underlying, [
      ...(groups.get(holding.underlying) ?? []),
      holding,
    ]);
  const order = (h: ContractParts) =>
    `${h.expiry ?? ""}|${h.strike === null ? "" : new Decimal(h.strike).toFixed(4).padStart(16, "0")}|${h.putCall ?? ""}|${h.symbol}`;
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([underlying, rows]) => ({
      underlying,
      options: [...rows]
        .sort((a, b) => order(a).localeCompare(order(b)))
        .map((row) => ({ value: row.symbol, label: contractLabel(row) })),
    }));
}

/**
 * Up to `limit` symbols matching what was typed, against either the raw
 * code or its readable label. Symbols starting with the text come first.
 */
export function symbolSuggestions(
  symbols: readonly string[],
  typed: string,
  limit = 50,
): SymbolOption[] {
  const needle = typed.trim().toLowerCase();
  const options = symbols.map((value) => ({
    value,
    label: symbolLabel(value),
  }));
  if (!needle) return options.slice(0, limit);
  const starts = options.filter((o) =>
    o.value.toLowerCase().startsWith(needle),
  );
  const contains = options.filter(
    (o) =>
      !o.value.toLowerCase().startsWith(needle) &&
      (o.value.toLowerCase().includes(needle) ||
        o.label.toLowerCase().includes(needle)),
  );
  return [...starts, ...contains].slice(0, limit);
}
