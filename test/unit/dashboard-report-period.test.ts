import { describe, expect, it } from "vitest";
import {
  latestActivityPeriod,
  monthName,
  readDashboardQuery,
} from "../../src/web/dashboard/query.js";

const today = "2026-12-30";
const implicit = readDashboardQuery("?currency=USD", "reports", today);

describe("report default period", () => {
  it("marks only an unstated reports period as implicit", () => {
    expect(implicit.implicitPeriod).toBe(true);
    expect(implicit.query).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    for (const [search, view] of [
      ["?preset=this-month", "reports"],
      ["?from=2026-01-01", "reports"],
      ["", "overview"],
    ] as const)
      expect(
        readDashboardQuery(search, view, today).implicitPeriod,
      ).toBeFalsy();
  });
  it("moves an empty default month to the latest month with activity", () => {
    expect(
      latestActivityPeriod(implicit, {
        latestActivityDate: "2024-02-16",
        hasActivity: false,
      }),
    ).toEqual({ from: "2024-02-01", to: "2024-02-29" });
  });
  it("stays put when this month has activity, nothing exists, or the period was chosen", () => {
    expect(
      latestActivityPeriod(implicit, {
        latestActivityDate: "2026-12-04",
        hasActivity: true,
      }),
    ).toBeNull();
    expect(
      latestActivityPeriod(implicit, {
        latestActivityDate: null,
        hasActivity: false,
      }),
    ).toBeNull();
    expect(
      latestActivityPeriod(implicit, {
        latestActivityDate: "2026-12-04",
        hasActivity: false,
      }),
    ).toBeNull();
    expect(
      latestActivityPeriod(
        readDashboardQuery("?preset=this-month", "reports", today),
        { latestActivityDate: "2024-02-16", hasActivity: false },
      ),
    ).toBeNull();
  });
  it("names a month", () => {
    expect(monthName("2024-02")).toBe("February 2024");
  });
});

describe("report links", () => {
  it("keep an unchosen period unstated on Reports and explicit elsewhere", async () => {
    const { dashboardHref } = await import("../../src/web/dashboard/query.js");
    const href = dashboardHref("reports", implicit);
    expect(href).not.toMatch(/preset|from=|to=/);
    expect(href).toContain("currency=USD");
    expect(
      readDashboardQuery(href.split("?")[1] ?? "", "reports", today),
    ).toMatchObject({ implicitPeriod: true });
    expect(dashboardHref("overview", implicit)).toContain("preset=this-month");
  });
});
