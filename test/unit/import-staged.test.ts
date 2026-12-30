import { describe, expect, it } from "vitest";
import {
  importLeaveWarning,
  parseStagedPreview,
} from "../../src/web/imports/staged.js";

const preview = {
  id: "preview-1",
  hash: "h",
  capabilities: [],
  counts: {
    total: 1,
    executions: 1,
    lots: 0,
    summaries: 0,
    markers: 0,
    quarantined: 0,
  },
  issues: [],
  committable: true,
  accounts: ["U1"],
  activity: { from: "2026-08-14", to: "2026-09-30" },
};

describe("staged Flex preview", () => {
  it("reads a fetched statement with the page's own preview schema", () => {
    const parsed = parseStagedPreview({ filename: "flex.csv", preview });
    expect(parsed).toMatchObject({
      ok: true,
      filename: "flex.csv",
      preview: { id: "preview-1", accounts: ["U1"], committable: true },
    });
  });

  it("names a fetched statement that arrived without a filename", () => {
    const parsed = parseStagedPreview({ filename: "  ", preview });
    expect(parsed.ok && parsed.filename).toBe("Fetched IBKR statement");
  });

  it("refuses a preview it cannot read instead of showing part of it", () => {
    const parsed = parseStagedPreview({
      filename: "flex.csv",
      preview: { id: "preview-1", committable: true },
    });
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.message).toMatch(/could not be read/);
  });

  it("refuses a statement with errors, which cannot be committed", () => {
    const parsed = parseStagedPreview({
      filename: "flex.csv",
      preview: { ...preview, committable: false },
    });
    expect(parsed).toMatchObject({ ok: true, preview: { committable: false } });
  });
});

describe("leaving the import form", () => {
  const idle = { busy: false, fileCount: 0, staged: false, done: false };

  it("does not warn when nothing is pending", () => {
    expect(importLeaveWarning(idle)).toBeNull();
  });

  it("warns about selected files that were not imported", () => {
    expect(importLeaveWarning({ ...idle, fileCount: 2 })).toMatch(
      /selected files have not been imported/,
    );
  });

  it("warns about a fetched statement under review", () => {
    expect(importLeaveWarning({ ...idle, staged: true })).toMatch(
      /stays staged/,
    );
  });

  it("never warns while a confirmed import is running: it finishes in the background", () => {
    expect(
      importLeaveWarning({ ...idle, busy: true, fileCount: 2 }),
    ).toBeNull();
    expect(
      importLeaveWarning({ ...idle, busy: true, staged: true }),
    ).toBeNull();
  });

  it("does not warn once the import finished", () => {
    expect(
      importLeaveWarning({ ...idle, fileCount: 2, done: true }),
    ).toBeNull();
  });
});
