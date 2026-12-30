import { describe, expect, it } from "vitest";
import { formatTradeTime } from "../../src/web/transactions/format.js";
import {
  hasTransactionFilters,
  readTransactionsView,
  toggleTransactionSort,
  transactionsApiPath,
  transactionsHref,
} from "../../src/web/transactions/query.js";

const view = (search = "") => readTransactionsView(new URLSearchParams(search));

describe("transactions URL state", () => {
  it("defaults to the newest transactions first on page one", () => {
    expect(view()).toEqual({
      page: 1,
      q: "",
      from: "",
      to: "",
      assetClass: "",
      side: "",
      action: "",
      sort: { key: "date", direction: "desc" },
    });
    expect(transactionsApiPath(view())).toBe(
      "/api/transactions?pageSize=100&page=1&sort=date&order=desc",
    );
    expect(hasTransactionFilters(view())).toBe(false);
  });

  it("reads every filter and sort from the query string", () => {
    const state = view(
      "page=3&q=%20aapl%20&from=2026-01-01&to=2026-03-31&assetClass=OPT&side=sell&action=close&sort=amount&order=asc",
    );
    expect(state).toMatchObject({
      page: 3,
      q: " aapl ",
      side: "sell",
      action: "close",
      sort: { key: "amount", direction: "asc" },
    });
    expect(hasTransactionFilters(state)).toBe(true);
    expect(transactionsApiPath(state)).toBe(
      "/api/transactions?pageSize=100&page=3&sort=amount&order=asc&q=aapl&from=2026-01-01&to=2026-03-31&assetClass=OPT&side=sell&action=close",
    );
  });

  it("ignores values the API would reject instead of failing the page", () => {
    const state = view(
      "page=-2&from=yesterday&to=2026-02-30&side=short&action=hold&sort=price&order=up",
    );
    expect(state).toEqual(view());
  });

  it("builds links that keep the other filters and return to page one", () => {
    const params = new URLSearchParams("page=4&q=aapl&sort=symbol&order=asc");
    expect(transactionsHref(params, { side: "buy" })).toBe(
      "/transactions?q=aapl&sort=symbol&order=asc&side=buy",
    );
    expect(transactionsHref(params, { page: "5" })).toBe(
      "/transactions?page=5&q=aapl&sort=symbol&order=asc",
    );
    expect(transactionsHref(params, { q: "", sort: "", order: "" })).toBe(
      "/transactions",
    );
  });

  it("flips the direction of the active column and starts others sensibly", () => {
    const newest = { key: "date", direction: "desc" } as const;
    expect(toggleTransactionSort(newest, "date")).toEqual({
      key: "date",
      direction: "asc",
    });
    expect(toggleTransactionSort(newest, "symbol")).toEqual({
      key: "symbol",
      direction: "asc",
    });
    expect(toggleTransactionSort(newest, "amount")).toEqual({
      key: "amount",
      direction: "desc",
    });
  });
});

describe("formatTradeTime", () => {
  const options = { locale: "en-US" };
  it("shows the broker's wall-clock time without shifting it", () => {
    expect(formatTradeTime("2026-09-03 10:00:00", options)).toBe(
      "Sep 3, 2026, 10:00",
    );
    expect(formatTradeTime("2026-09-03T23:59:10", options)).toBe(
      "Sep 3, 2026, 23:59",
    );
    expect(formatTradeTime("20260903;101500", options)).toBe(
      "Sep 3, 2026, 10:15",
    );
  });
  it("shows a date alone when the source has no time", () => {
    expect(formatTradeTime("2026-09-03", options)).toBe("Sep 3, 2026");
  });
  it("returns unparseable text unchanged and a dash for nothing", () => {
    expect(formatTradeTime("sometime", options)).toBe("sometime");
    expect(formatTradeTime("", options)).toBe("—");
  });
});
