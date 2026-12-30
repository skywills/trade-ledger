import { Decimal } from "decimal.js";
import type { DecimalText } from "./domain.js";

/**
 * Display text for an amount that could not be established. Unknown P/L is
 * never rendered as zero.
 */
export const UNAVAILABLE = "Unavailable";

const FRACTION_DIGITS = new Map<string, number>();
const DEFAULT_FRACTION_DIGITS = 2;

/**
 * Number of minor-unit fraction digits a currency is displayed with, taken from
 * platform currency metadata (USD → 2, JPY → 0). Unknown currencies fall back
 * to two digits rather than throwing. Browser-safe: uses only Intl.
 */
export function currencyFractionDigits(currency: string): number {
  const code = currency.trim().toUpperCase();
  const cached = FRACTION_DIGITS.get(code);
  if (cached !== undefined) return cached;
  let digits = DEFAULT_FRACTION_DIGITS;
  try {
    digits =
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: code,
      }).resolvedOptions().maximumFractionDigits ?? DEFAULT_FRACTION_DIGITS;
  } catch {
    digits = DEFAULT_FRACTION_DIGITS;
  }
  FRACTION_DIGITS.set(code, digits);
  return digits;
}

/** One display minor unit for a currency, as a canonical decimal string. */
export function minorUnit(currency: string): DecimalText {
  const value = new Decimal(1).div(
    new Decimal(10).pow(currencyFractionDigits(currency)),
  );
  return value.toFixed();
}

const GROUP_SEPARATOR = ",";

/**
 * Inserts thousands separators into the integer part of a plain decimal
 * string (`-1234567.5` → `-1,234,567.5`). Pure string work: the digits are
 * never parsed, so no precision is lost.
 */
export function groupDigits(plain: string): string {
  const [integer = "", fraction] = plain.split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, GROUP_SEPARATOR);
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

/** Rounds to the currency's minor unit, half away from zero, without `-0`. */
function roundToMinorUnit(value: DecimalText, currency: string): Decimal {
  const rounded = new Decimal(value).toDecimalPlaces(
    currencyFractionDigits(currency),
    Decimal.ROUND_HALF_UP,
  );
  return rounded.isZero() ? rounded.abs() : rounded;
}

/**
 * Formats a canonical decimal string for people: rounded to the currency's
 * minor unit (half away from zero) with thousands separators, e.g.
 * `31,060.88`. No currency symbol. `null` renders as `Unavailable`.
 *
 * Display only. Stored, exported and API amounts stay canonical decimal
 * strings and must never pass through this function.
 */
export function formatMoney(
  value: DecimalText | null,
  currency: string,
): string {
  if (value === null) return UNAVAILABLE;
  return groupDigits(
    roundToMinorUnit(value, currency).toFixed(currencyFractionDigits(currency)),
  );
}

/**
 * `formatMoney` for a change between two amounts: an increase carries an
 * explicit `+` (`+389.03`), a decrease its `-`, and a change that rounds to
 * zero is unsigned. `null` renders as `Unavailable`.
 */
export function formatMoneyDelta(
  value: DecimalText | null,
  currency: string,
): string {
  if (value === null) return UNAVAILABLE;
  const increase = roundToMinorUnit(value, currency).gt(0);
  return (increase ? "+" : "") + formatMoney(value, currency);
}

/**
 * Whether `formatMoney` drops digits the source amount carries, i.e. whether
 * the exact value is worth offering next to the displayed one.
 */
export function hasHiddenPrecision(
  value: DecimalText | null,
  currency: string,
): boolean {
  if (value === null) return false;
  return new Decimal(value).decimalPlaces() > currencyFractionDigits(currency);
}

/** Formats a whole-number count with thousands separators (`48,210`). */
export function formatCount(value: number | string): string {
  return groupDigits(new Decimal(value).toFixed(0));
}

/**
 * Source-precision comparison with a tolerance of one display minor unit for
 * the currency. Differences within tolerance reconcile; anything larger
 * requires review.
 */
export function reconcilesWithin(
  left: DecimalText,
  right: DecimalText,
  currency: string,
): boolean {
  const difference = new Decimal(left).minus(right).abs();
  return difference.lte(minorUnit(currency));
}
