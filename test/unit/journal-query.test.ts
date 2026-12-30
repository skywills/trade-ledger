import { describe, expect, it } from "vitest";
import {
  effectiveJournalSort,
  hasJournalFilters,
  journalApiPath,
  journalHref,
  nextJournalSort,
  readJournalView,
} from "../../src/web/journal/query.js";

const view = (search = "") => readJournalView(new URLSearchParams(search));

describe("journal URL state", () => {
  it("requests the newest trades first when no column is chosen", () => {
    expect(view().sort).toBeNull();
    expect(effectiveJournalSort(view())).toEqual({
      key: "openingDate",
      direction: "desc",
    });
    expect(journalApiPath(view())).toBe(
      "/api/journal?pageSize=100&page=1&sort=openingDate&order=desc",
    );
    expect(hasJournalFilters(view())).toBe(false);
  });

  it("sends every filter the URL carries", () => {
    const state = view(
      "page=2&q=%20axon&currency=USD&status=closed&type=iron_condor&underlying=AXON&from=2026-01-01&to=2026-06-30&sort=brokerPnl&order=desc",
    );
    expect(hasJournalFilters(state)).toBe(true);
    expect(journalApiPath(state)).toBe(
      "/api/journal?pageSize=100&page=2&sort=brokerPnl&order=desc&q=axon&currency=USD&status=closed&type=iron_condor&underlying=AXON&from=2026-01-01&to=2026-06-30",
    );
  });

  it("drops dates and sort keys the API would reject", () => {
    const state = view("from=soon&to=2026-02-31&sort=nope&order=sideways");
    expect(state).toMatchObject({ from: "", to: "", sort: null });
  });

  it("treats a search of only spaces as no filter but keeps the typed text", () => {
    const state = view("q=%20%20");
    expect(state.q).toBe("  ");
    expect(hasJournalFilters(state)).toBe(false);
    expect(journalApiPath(state)).not.toContain("q=");
  });

  it("links keep unrelated parameters and reset the page", () => {
    const params = new URLSearchParams(
      "page=2&q=ABC&sort=brokerPnl&order=desc",
    );
    expect(journalHref(params, { q: "X Y" })).toBe(
      "/journal?q=X+Y&sort=brokerPnl&order=desc",
    );
    expect(journalHref(params, { page: "3" })).toBe(
      "/journal?page=3&q=ABC&sort=brokerPnl&order=desc",
    );
    expect(journalHref(new URLSearchParams("page=2"), { page: "" })).toBe(
      "/journal",
    );
  });

  it("cycles other columns none, ascending, descending, none", () => {
    const asc = nextJournalSort(null, "brokerPnl");
    expect(asc).toEqual({ key: "brokerPnl", direction: "asc" });
    const desc = nextJournalSort(asc, "brokerPnl");
    expect(desc).toEqual({ key: "brokerPnl", direction: "desc" });
    expect(nextJournalSort(desc, "brokerPnl")).toBeNull();
  });

  it("toggles the open date between oldest first and the newest-first default", () => {
    const asc = nextJournalSort(null, "openingDate");
    expect(asc).toEqual({ key: "openingDate", direction: "asc" });
    expect(nextJournalSort(asc, "openingDate")).toBeNull();
  });
});
