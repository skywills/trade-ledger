import { Decimal as DecimalJs } from "decimal.js";
import { z } from "zod";
import { validDay } from "./analytics.js";
import { ExposureSchema } from "./exposure.js";
import { formatCount } from "./money.js";

const Day = z.string().refine(validDay, "Use a valid YYYY-MM-DD date.");
const Decimal = z.string();
const Coverage = z.object({
  known: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

/** Days ahead (inclusive) that count as "expiring soon" on the board. */
export const EXPIRING_SOON_DAYS = 7;
/** Group key for holdings without a usable expiry date (stock, futures). */
export const NO_EXPIRY_GROUP = "none";

export const PositionBoardQuerySchema = z.strictObject({
  account: z.string().min(1).optional(),
  currency: z.string().min(1).optional(),
  symbol: z.string().min(1).optional(),
  underlying: z.string().min(1).optional(),
  assetClass: z.string().min(1).optional(),
  /** Day the expiry figures are measured from; the server's UTC day if absent. */
  asOf: Day.optional(),
  expectedBuildId: z.string().min(1).optional(),
});
export type PositionBoardQuery = z.infer<typeof PositionBoardQuerySchema>;

const InstrumentSchema = z.object({
  key: z.string(),
  assetClass: z.string(),
  symbol: z.string(),
  underlying: z.string().nullable(),
  conid: z.string().nullable(),
  expiry: z.string().nullable(),
  strike: Decimal.nullable(),
  putCall: z.enum(["P", "C"]).nullable(),
  multiplier: Decimal.nullable(),
});

export const PositionBoardStrategySchema = z.object({
  id: z.string(),
  description: z.string(),
  type: z.string(),
  /** Remaining signed quantity this strategy contributes to the contract. */
  quantity: Decimal,
  /** Pro-rated opening net cash for that remainder; null when not derivable. */
  openingCash: Decimal.nullable(),
});

export const PositionBoardRowSchema = z.object({
  key: z.string(),
  account: z.string(),
  currency: z.string(),
  instrument: InstrumentSchema,
  netQuantity: Decimal,
  longQuantity: Decimal,
  shortQuantity: Decimal,
  side: z.enum(["long", "short", "flat"]),
  option: z.boolean(),
  /**
   * Net cash of the opening fills, pro-rated by remaining over opened
   * quantity. Positive is cash received. Null when any contributor is unknown.
   */
  openingCash: Decimal.nullable(),
  /** How many contributing strategies had a derivable opening cash. */
  basisCoverage: Coverage,
  /** Short options only: opening cash received for the remaining quantity. */
  premiumReceived: Decimal.nullable(),
  /** Long options and non-options: opening cash paid for the remainder. */
  costBasis: Decimal.nullable(),
  expiry: Day.nullable(),
  /** Whole days from `asOf` to expiry; 0 on the expiry day, negative after. */
  daysToExpiry: z.number().int().nullable(),
  /** Expiry day is before `asOf` yet a remaining quantity is still recorded. */
  expired: z.boolean(),
  expiringSoon: z.boolean(),
  /** Monday (YYYY-MM-DD) of the expiry's Monday–Sunday week, or "none". */
  expiryWeek: z.string(),
  /** This contract alone, per unit of the underlying; not a strategy figure. */
  breakeven: Decimal.nullable(),
  breakevenStatus: z.enum(["ok", "not_option", "multi_leg", "unavailable"]),
  /** Short puts: strike × multiplier × |net quantity|. Not a margin figure. */
  cashSecuredNotional: Decimal.nullable(),
  shortPut: z.boolean(),
  strategies: z.array(PositionBoardStrategySchema),
});
export type PositionBoardRow = z.infer<typeof PositionBoardRowSchema>;

export const PositionBoardTotalsSchema = z.object({
  currency: z.string(),
  positions: z.number().int().nonnegative(),
  premiumReceived: Decimal.nullable(),
  premiumCoverage: Coverage,
  costBasis: Decimal.nullable(),
  costBasisCoverage: Coverage,
  cashSecuredNotional: Decimal.nullable(),
  notionalCoverage: Coverage,
});
export type PositionBoardTotals = z.infer<typeof PositionBoardTotalsSchema>;

export const PositionBoardGroupSchema = z.object({
  key: z.string(),
  weekStart: Day.nullable(),
  weekEnd: Day.nullable(),
  positions: z.number().int().nonnegative(),
  expired: z.number().int().nonnegative(),
  expiringSoon: z.number().int().nonnegative(),
  totals: z.array(PositionBoardTotalsSchema),
});
export type PositionBoardGroup = z.infer<typeof PositionBoardGroupSchema>;

export const PositionBoardResponseSchema = z.object({
  buildId: z.string().nullable(),
  ledgerId: z.string().nullable(),
  stale: z.boolean(),
  generatedAt: z.string(),
  asOf: Day,
  filters: PositionBoardQuerySchema.omit({
    asOf: true,
    expectedBuildId: true,
  }),
  /** Ordered by expiry week; the no-expiry group is last. */
  groups: z.array(PositionBoardGroupSchema),
  rows: z.array(PositionBoardRowSchema),
  exposure: z.array(ExposureSchema).optional(),
  expiredCount: z.number().int().nonnegative(),
  expiringSoonCount: z.number().int().nonnegative(),
  /** Holdings that could not be attributed to one account and contract. */
  unresolvedCount: z.number().int().nonnegative(),
  /** Unattributed holdings that could not be tested against the filters. */
  unscopedUnresolvedCount: z.number().int().nonnegative(),
});
export type PositionBoardResponse = z.infer<typeof PositionBoardResponseSchema>;

export const POSITION_SORT_KEYS = [
  "contract",
  "account",
  "quantity",
  "openingCash",
  "expiry",
  "breakeven",
  "notional",
] as const;
export type PositionSortKey = (typeof POSITION_SORT_KEYS)[number];
export type SortDirection = "asc" | "desc";

type SortValue = string | BigNumeric | null;
/** Marks a decimal string that must be compared by value, not as text. */
interface BigNumeric {
  decimal: string;
}
const numeric = (value: string | number | null): SortValue =>
  value === null ? null : { decimal: String(value) };

function sortValues(row: PositionBoardRow, key: PositionSortKey): SortValue[] {
  const { instrument } = row;
  switch (key) {
    case "contract":
      return [
        instrument.underlying ?? instrument.symbol,
        instrument.expiry ?? "",
        numeric(instrument.strike ?? "0"),
        instrument.putCall ?? "",
        instrument.symbol,
      ];
    case "account":
      return [row.account];
    case "quantity":
      return [numeric(row.netQuantity)];
    case "openingCash":
      return [numeric(row.openingCash)];
    case "expiry":
      return [numeric(row.daysToExpiry)];
    case "breakeven":
      return [numeric(row.breakeven)];
    case "notional":
      return [numeric(row.cashSecuredNotional)];
  }
}

function compareValues(a: SortValue, b: SortValue): number {
  if (typeof a === "string" && typeof b === "string") return a.localeCompare(b);
  if (a && b && typeof a === "object" && typeof b === "object")
    return new DecimalJs(a.decimal).comparedTo(b.decimal);
  return 0;
}

/**
 * A sorted copy of `rows`. Unknown values sort last in both directions, and
 * ties keep the server's order (expiry, then contract, then account).
 */
export function sortPositionRows(
  rows: readonly PositionBoardRow[],
  key: PositionSortKey,
  direction: SortDirection,
): PositionBoardRow[] {
  const sign = direction === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, values: sortValues(row, key) }))
    .sort((a, b) => {
      const aKnown = a.values[0] !== null;
      const bKnown = b.values[0] !== null;
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      for (const [i, value] of a.values.entries()) {
        const order = compareValues(value, b.values[i] ?? null);
        if (order !== 0) return order * sign;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

/** Sortable board columns, in display order. */
export const POSITION_COLUMNS: ReadonlyArray<{
  key: PositionSortKey;
  label: string;
}> = [
  { key: "contract", label: "Contract" },
  { key: "account", label: "Account" },
  { key: "quantity", label: "Net quantity" },
  { key: "openingCash", label: "Premium / cost basis" },
  { key: "expiry", label: "Expiry" },
  { key: "breakeven", label: "Breakeven (per contract)" },
  { key: "notional", label: "Cash-secured notional" },
];

/** "in 3 days", "today" or "2 days ago" for a whole-day distance. */
export function expiryDistanceLabel(days: number): string {
  if (days === 0) return "today";
  const unit = Math.abs(days) === 1 ? "day" : "days";
  return days > 0
    ? `in ${formatCount(days)} ${unit}`
    : `${formatCount(-days)} ${unit} ago`;
}

export function positionGroupTitle(group: PositionBoardGroup): string {
  return group.key === NO_EXPIRY_GROUP
    ? "No expiry date"
    : `Week of ${group.weekStart} to ${group.weekEnd}`;
}

/** Where an expiry week sits relative to the as-of day, when worth saying. */
export function positionWeekTag(
  group: PositionBoardGroup,
  asOf: string,
): string | null {
  if (!group.weekStart || !group.weekEnd) return null;
  if (group.weekEnd < asOf) return "Past week";
  return group.weekStart <= asOf ? "This week" : null;
}
