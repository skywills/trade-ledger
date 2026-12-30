import { describe, expect, it } from "vitest";
import {
  contractLabel,
  groupHoldings,
  symbolLabel,
  symbolSuggestions,
} from "../../src/web/dashboard/symbolLabel.js";

describe("readable contract labels", () => {
  it("formats option contracts from their parts", () => {
    expect(
      contractLabel({
        symbol: "MSFT  240216C00390000",
        underlying: "MSFT",
        expiry: "2024-02-16",
        strike: "390",
        putCall: "C",
      }),
    ).toBe("MSFT 16 Feb 2024 390 C");
    expect(
      contractLabel({
        symbol: "X",
        underlying: "SPY",
        expiry: "2025-01-03",
        strike: "412.50",
        putCall: "P",
      }),
    ).toBe("SPY 3 Jan 2025 412.5 P");
  });
  it("leaves stock and incomplete contracts as their symbol", () => {
    expect(
      contractLabel({
        symbol: "MSFT",
        underlying: "MSFT",
        expiry: null,
        strike: null,
        putCall: null,
      }),
    ).toBe("MSFT");
  });
  it("reads raw OCC codes and passes other symbols through", () => {
    expect(symbolLabel("MSFT  240216C00390000")).toBe("MSFT 16 Feb 2024 390 C");
    expect(symbolLabel("SPY 250103P00412500")).toBe("SPY 3 Jan 2025 412.5 P");
    expect(symbolLabel("BRK.B")).toBe("BRK.B");
    expect(symbolLabel("DASH-E2E")).toBe("DASH-E2E");
  });
});

describe("symbol choices", () => {
  it("groups open holdings by underlying with the stock first", () => {
    const groups = groupHoldings([
      {
        symbol: "MSFT  240216C00390000",
        underlying: "MSFT",
        expiry: "2024-02-16",
        strike: "390",
        putCall: "C",
      },
      {
        symbol: "AAPL",
        underlying: "AAPL",
        expiry: null,
        strike: null,
        putCall: null,
      },
      {
        symbol: "MSFT",
        underlying: "MSFT",
        expiry: null,
        strike: null,
        putCall: null,
      },
    ]);
    expect(groups.map((g) => g.underlying)).toEqual(["AAPL", "MSFT"]);
    expect(groups[1]?.options).toEqual([
      { value: "MSFT", label: "MSFT" },
      { value: "MSFT  240216C00390000", label: "MSFT 16 Feb 2024 390 C" },
    ]);
  });
  it("suggests a bounded list, prefix matches first", () => {
    const symbols = [
      "AMSFT",
      "MSFT",
      "MSFT  240216C00390000",
      ...Array.from({ length: 1800 }, (_, i) => `ZZ${i}`),
    ];
    expect(symbolSuggestions(symbols, "msft", 50).map((s) => s.value)).toEqual([
      "MSFT",
      "MSFT  240216C00390000",
      "AMSFT",
    ]);
    expect(symbolSuggestions(symbols, "", 50)).toHaveLength(50);
    expect(symbolSuggestions(symbols, "390 c", 50)[0]?.value).toBe(
      "MSFT  240216C00390000",
    );
  });
});
