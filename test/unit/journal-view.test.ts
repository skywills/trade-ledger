import { describe, expect, it } from "vitest";
import {
  contractLabel,
  filterStrategies,
  journalDescription,
  nextSort,
  reviewReason,
  sortStrategies,
  underlyingsOf,
} from "../../src/shared/journal-view.js";

const rows = [
  {
    id: "a",
    description: "AXON bull put spread",
    currency: "USD",
    status: "closed",
    openingDate: "2026-09-03",
    closeDate: "2026-09-25",
    expiry: "2026-10-16",
    openingAmount: "-284.50",
    brokerPnl: "-451.66",
    reconstructedPnl: "-451.66",
  },
  {
    id: "b",
    description: "SAP iron condor",
    currency: "EUR",
    status: "open",
    openingDate: "2026-08-01",
    closeDate: null,
    expiry: null,
    openingAmount: "120.00",
    brokerPnl: null,
    reconstructedPnl: "35.5",
  },
  {
    id: "c",
    description: "AAPL call",
    currency: "USD",
    status: "open",
    openingDate: "2026-09-10",
    closeDate: null,
    expiry: "2026-12-18",
    openingAmount: "-10",
    brokerPnl: "9",
    reconstructedPnl: null,
  },
];

const ids = (list: { id: string }[]) => list.map((row) => row.id);

describe("filterStrategies", () => {
  it("returns everything for empty filters", () => {
    expect(
      ids(filterStrategies(rows, { currency: "", status: "", query: "" })),
    ).toEqual(["a", "b", "c"]);
  });

  it("combines currency, status and a case-insensitive text query", () => {
    expect(
      ids(
        filterStrategies(rows, { currency: "USD", status: "open", query: "" }),
      ),
    ).toEqual(["c"]);
    expect(
      ids(
        filterStrategies(rows, { currency: "", status: "", query: " axon " }),
      ),
    ).toEqual(["a"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(
      filterStrategies(rows, { currency: "", status: "", query: "zzz" }),
    ).toEqual([]);
  });
});

describe("sortStrategies", () => {
  it("does not mutate its input", () => {
    const copy = [...rows];
    sortStrategies(rows, { key: "description", direction: "asc" });
    expect(rows).toEqual(copy);
  });

  it("sorts text ascending and descending", () => {
    expect(
      ids(sortStrategies(rows, { key: "description", direction: "asc" })),
    ).toEqual(["c", "a", "b"]);
    expect(
      ids(sortStrategies(rows, { key: "description", direction: "desc" })),
    ).toEqual(["b", "a", "c"]);
  });

  it("sorts money columns numerically and keeps nulls last in both directions", () => {
    expect(
      ids(sortStrategies(rows, { key: "brokerPnl", direction: "asc" })),
    ).toEqual(["a", "c", "b"]);
    expect(
      ids(sortStrategies(rows, { key: "brokerPnl", direction: "desc" })),
    ).toEqual(["c", "a", "b"]);
  });

  it("keeps the original order when no sort is set", () => {
    expect(ids(sortStrategies(rows, null))).toEqual(["a", "b", "c"]);
  });
});

describe("nextSort", () => {
  it("cycles none -> asc -> desc -> none for the same column", () => {
    const first = nextSort(null, "expiry");
    expect(first).toEqual({ key: "expiry", direction: "asc" });
    const second = nextSort(first, "expiry");
    expect(second).toEqual({ key: "expiry", direction: "desc" });
    expect(nextSort(second, "expiry")).toBeNull();
  });

  it("starts ascending on a different column", () => {
    expect(nextSort({ key: "expiry", direction: "desc" }, "status")).toEqual({
      key: "status",
      direction: "asc",
    });
  });
});

describe("journal filters for type, underlying and opening date", () => {
  const tags = [
    { type: "bull_put_spread", underlyings: ["AXON"] },
    { type: "iron_condor", underlyings: ["SAP"] },
    { type: "long_call", underlyings: ["AAPL", "AAPL2"] },
  ];
  const tagged = [
    ...rows.map((row, index) => ({
      ...row,
      type: tags[index]?.type ?? "custom",
      underlyings: tags[index]?.underlyings ?? [],
    })),
    {
      ...rows[2],
      id: "d",
      description: "AAPL call",
      currency: "USD",
      status: "unresolved",
      closeDate: null,
      expiry: null,
      openingAmount: null,
      brokerPnl: null,
      reconstructedPnl: null,
      type: "unresolved",
      underlyings: [] as string[],
      openingDate: null,
    },
  ];
  const base = { currency: "", status: "", query: "" };

  it("matches the exact strategy type", () => {
    expect(
      ids(filterStrategies(tagged, { ...base, type: "long_call" })),
    ).toEqual(["c"]);
  });

  it("matches any underlying of the row, ignoring case and aliases", () => {
    expect(
      ids(filterStrategies(tagged, { ...base, underlying: " aapl2 " })),
    ).toEqual(["c"]);
    expect(
      ids(filterStrategies(tagged, { ...base, underlying: "sap" })),
    ).toEqual(["b"]);
  });

  it("keeps rows opened inside the inclusive range and drops undated rows", () => {
    expect(
      ids(
        filterStrategies(tagged, {
          ...base,
          from: "2026-09-03",
          to: "2026-09-10",
        }),
      ),
    ).toEqual(["a", "c"]);
    expect(
      ids(filterStrategies(tagged, { ...base, to: "2026-08-01" })),
    ).toEqual(["b"]);
    expect(ids(filterStrategies(tagged, base))).toEqual(["a", "b", "c", "d"]);
  });
});

describe("contract and review naming", () => {
  const option = {
    assetClass: "OPT",
    symbol: "MSFT  260417P00400000",
    underlying: "MSFT",
    expiry: "2026-04-17",
    strike: "400.0",
    putCall: "P" as const,
  };
  const share = {
    assetClass: "STK",
    symbol: "BRK B",
    underlying: null,
    expiry: null,
    strike: null,
    putCall: null,
  };

  it("labels an option by underlying, expiry, strike and right", () => {
    expect(contractLabel(option)).toBe("MSFT 2026-04-17 400 put");
    expect(contractLabel({ ...option, putCall: "C", strike: "12.5" })).toBe(
      "MSFT 2026-04-17 12.5 call",
    );
  });

  it("labels other instruments by their normalized symbol", () => {
    expect(contractLabel(share)).toBe("BRK.B");
  });

  it("keeps a real description and only replaces the anonymous one", () => {
    expect(journalDescription("AXON bull put spread", [option])).toBe(
      "AXON bull put spread",
    );
    expect(journalDescription("Unresolved", [option, share, option])).toBe(
      "MSFT 2026-04-17 400 put, BRK.B",
    );
    expect(journalDescription("Unresolved", [])).toBe("Unidentified position");
  });

  it("explains known review reasons in plain words and humanizes the rest", () => {
    expect(reviewReason("unresolved", ["MISSING_OPENING"])).toBe(
      "The opening trade is not in the imported files.",
    );
    expect(reviewReason("unresolved", ["SOME_NEW_CODE:put"])).toBe(
      "Some new code.",
    );
    expect(reviewReason("unresolved", [], "2026-01-05")).toBe(
      "The journal could not work out this position.",
    );
    expect(reviewReason("unresolved", [], null)).toBe(
      "No opening trade was found for this closing transaction.",
    );
    expect(reviewReason("closed", ["MISSING_OPENING"])).toBeNull();
  });

  it("collects distinct underlyings in sorted order", () => {
    expect(underlyingsOf([option, share, option])).toEqual(["BRK.B", "MSFT"]);
  });
});
