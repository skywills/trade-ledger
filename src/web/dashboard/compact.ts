import { Decimal } from "decimal.js";

const MINUS = "−";
const UNITS = [
  ["B", new Decimal(1e9)],
  ["M", new Decimal(1e6)],
  ["k", new Decimal(1e3)],
] as const;

function unitFor(abs: Decimal) {
  return UNITS.find(([, size]) => abs.gte(size));
}

/**
 * Axis label for a round tick value: `2500` → `2.5k`, `-12500` → `−12.5k`.
 * Keeps up to four significant digits, so nice tick steps are never rounded
 * into each other.
 */
export function tickLabel(value: string): string {
  const amount = new Decimal(value);
  if (amount.isZero()) return "0";
  const abs = amount.abs();
  const unit = unitFor(abs);
  const scaled = unit ? abs.div(unit[1]) : abs;
  return `${amount.isNegative() ? MINUS : ""}${scaled.toSignificantDigits(4).toString()}${unit?.[0] ?? ""}`;
}

function roundedMagnitude(abs: Decimal): string {
  if (abs.lt(1)) return "<1";
  const whole = abs.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const unit = unitFor(whole);
  if (!unit) return whole.toFixed(0);
  const scaled = abs.div(unit[1]);
  const text = scaled
    .toDecimalPlaces(scaled.gte(100) ? 0 : 1, Decimal.ROUND_HALF_UP)
    .toString();
  // 999.95k rounds up to the next unit rather than printing "1000k".
  return text === "1000"
    ? roundedMagnitude(whole.plus(unit[1]))
    : text + unit[0];
}

/**
 * Signed glanceable amount for tight spaces such as calendar cells:
 * `1234.5` → `+1.2k`, `-85.4` → `−85`, a non-zero amount under one unit →
 * `+<1`. Display only; the exact value must stay available elsewhere.
 */
export function compactAmount(value: string): string {
  const amount = new Decimal(value);
  if (amount.isZero()) return "0";
  return (amount.isNegative() ? MINUS : "+") + roundedMagnitude(amount.abs());
}
