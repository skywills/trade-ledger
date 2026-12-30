import { describe, expect, it } from "vitest";
import {
  assetClassLabel,
  enumLabel,
  humanizeEnum,
} from "../../src/web/labels.js";

describe("humanizeEnum", () => {
  it("turns snake_case and kebab-case into sentence case", () => {
    expect(humanizeEnum("short_put")).toBe("Short put");
    expect(humanizeEnum("bull_put_spread")).toBe("Bull put spread");
    expect(humanizeEnum("broker-reported")).toBe("Broker reported");
    expect(humanizeEnum("open")).toBe("Open");
  });

  it("turns SCREAMING_SNAKE codes into sentence case", () => {
    expect(humanizeEnum("ORDER_UNKNOWN")).toBe("Order unknown");
    expect(humanizeEnum("HELD_BY_EARLIER_CALL")).toBe("Held by earlier call");
  });

  it("humanizes the code of a CODE:detail reason and keeps the detail", () => {
    expect(humanizeEnum("MISSING_PRICE:put")).toBe("Missing price:put");
    expect(humanizeEnum("cash_settlement:ABC 100C")).toBe(
      "Cash settlement:ABC 100C",
    );
    expect(humanizeEnum("Note: free text")).toBe("Note: free text");
  });

  it("leaves tickers, currency codes and free text untouched", () => {
    expect(humanizeEnum("STK")).toBe("STK");
    expect(humanizeEnum("USD")).toBe("USD");
    expect(humanizeEnum("BRK-B")).toBe("BRK-B");
    expect(humanizeEnum("1–7 days")).toBe("1–7 days");
    expect(humanizeEnum("Already a sentence")).toBe("Already a sentence");
    expect(humanizeEnum("")).toBe("");
  });
});

describe("enumLabel", () => {
  it("maps known strategy types, statuses and stages", () => {
    expect(enumLabel("short_put")).toBe("Short put");
    expect(enumLabel("long_call")).toBe("Long call");
    expect(enumLabel("bull_put_spread")).toBe("Bull put spread");
    expect(enumLabel("partially_closed")).toBe("Partially closed");
    expect(enumLabel("assigned_stock")).toBe("Assigned stock");
    expect(enumLabel("cash_settlement")).toBe("Cash settlement");
  });

  it("uses curated wording where sentence case alone reads badly", () => {
    expect(enumLabel("put_zebra_candidate")).toBe("Put ZEBRA candidate");
    expect(enumLabel("call_zebra_candidate")).toBe("Call ZEBRA candidate");
    expect(enumLabel("basis-reconciled")).toBe("Basis reconciled");
  });

  it("falls back to the generic humanizer for unknown values", () => {
    expect(enumLabel("short_broken_wing_put_butterfly")).toBe(
      "Short broken wing put butterfly",
    );
    expect(enumLabel("some_future_value")).toBe("Some future value");
    expect(enumLabel("AAPL")).toBe("AAPL");
  });

  it("is not fooled by inherited object keys", () => {
    expect(enumLabel("constructor")).toBe("Constructor");
    expect(enumLabel("toString")).toBe("toString");
  });
});

describe("assetClassLabel", () => {
  it("names the broker asset class codes", () => {
    expect(assetClassLabel("STK")).toBe("Stock");
    expect(assetClassLabel("OPT")).toBe("Option");
    expect(assetClassLabel("FUT")).toBe("Future");
    expect(assetClassLabel("FOP")).toBe("Futures option");
  });

  it("keeps unknown codes as the broker reported them", () => {
    expect(assetClassLabel("XYZ")).toBe("XYZ");
    expect(assetClassLabel("")).toBe("");
  });
});
