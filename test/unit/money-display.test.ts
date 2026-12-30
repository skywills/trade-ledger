import { describe, expect, it } from "vitest";
import {
  formatCount,
  formatMoney,
  formatMoneyDelta,
  groupDigits,
  hasHiddenPrecision,
} from "../../src/shared/money.js";

describe("groupDigits", () => {
  it("groups the integer part of a plain decimal string", () => {
    expect(groupDigits("31060.88")).toBe("31,060.88");
    expect(groupDigits("-1234567.891")).toBe("-1,234,567.891");
    expect(groupDigits("999")).toBe("999");
    expect(groupDigits("1000")).toBe("1,000");
    expect(groupDigits("0.123456")).toBe("0.123456");
  });
});

describe("formatMoney grouping", () => {
  it("adds thousands separators at the currency's minor unit", () => {
    expect(formatMoney("31060.88", "USD")).toBe("31,060.88");
    expect(formatMoney("-31060.885", "USD")).toBe("-31,060.89");
    expect(formatMoney("1234567.5", "JPY")).toBe("1,234,568");
    expect(formatMoney("999.994", "USD")).toBe("999.99");
    expect(formatMoney("999.995", "USD")).toBe("1,000.00");
  });

  it("never shows a negative zero", () => {
    expect(formatMoney("-0.001", "USD")).toBe("0.00");
    expect(formatMoneyDelta("-0.004", "USD")).toBe("0.00");
  });

  it("keeps exactness beyond float range", () => {
    expect(formatMoney("9007199254740993.005", "USD")).toBe(
      "9,007,199,254,740,993.01",
    );
  });
});

describe("formatMoneyDelta", () => {
  it("rounds for display and marks increases with a plus", () => {
    expect(formatMoneyDelta("389.02644", "USD")).toBe("+389.03");
    expect(formatMoneyDelta("-1389.02644", "USD")).toBe("-1,389.03");
    expect(formatMoneyDelta("0", "USD")).toBe("0.00");
    expect(formatMoneyDelta(null, "USD")).toBe("Unavailable");
  });

  it("does not sign a change that rounds to zero", () => {
    expect(formatMoneyDelta("0.004", "USD")).toBe("0.00");
  });
});

describe("formatCount", () => {
  it("groups integer counts", () => {
    expect(formatCount(1234567)).toBe("1,234,567");
    expect(formatCount(12)).toBe("12");
    expect(formatCount("48210")).toBe("48,210");
    expect(formatCount(-1500)).toBe("-1,500");
  });
});

describe("hasHiddenPrecision", () => {
  it("is true only when display rounding drops digits", () => {
    expect(hasHiddenPrecision("389.02644", "USD")).toBe(true);
    expect(hasHiddenPrecision("389.02", "USD")).toBe(false);
    expect(hasHiddenPrecision("389.0200", "USD")).toBe(false);
    expect(hasHiddenPrecision("1234.5", "JPY")).toBe(true);
    expect(hasHiddenPrecision(null, "USD")).toBe(false);
  });
});
