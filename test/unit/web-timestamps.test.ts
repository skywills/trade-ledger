import { describe, expect, it } from "vitest";
import { formatDateRange, formatInstant } from "../../src/web/timestamps.js";

const utc = { locale: "en-US", timeZone: "UTC" };

describe("formatInstant", () => {
  it("formats an ISO instant as a readable date and time in the given zone", () => {
    expect(formatInstant("2026-12-30T04:05:06.789Z", utc)).toBe(
      "Dec 30, 2026, 04:05",
    );
    expect(
      formatInstant("2026-12-30T04:05:06.789Z", {
        locale: "en-US",
        timeZone: "Asia/Kuala_Lumpur",
      }),
    ).toBe("Dec 30, 2026, 12:05");
  });

  it("returns the source text when it is not a valid instant", () => {
    expect(formatInstant("yesterday", utc)).toBe("yesterday");
    expect(formatInstant("", utc)).toBe("");
  });
});

describe("formatDateRange", () => {
  it("formats calendar dates without shifting them across time zones", () => {
    expect(
      formatDateRange({ from: "2026-08-14", to: "2026-09-30" }, "en-US"),
    ).toBe("Aug 14, 2026 – Sep 30, 2026");
  });

  it("collapses a single-day range", () => {
    expect(
      formatDateRange({ from: "2026-09-03", to: "2026-09-03" }, "en-US"),
    ).toBe("Sep 3, 2026");
  });
});
