import { describe, expect, it } from "vitest";
import {
  accountsLabel,
  awaitingFirstListing,
  ScopedPreviewResponseSchema,
} from "../../src/web/imports/preview.js";
import { isDraftDirty } from "../../src/web/maintenance/ModelsPanel.js";

const preview = {
  id: "p",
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
};

describe("import preview scope", () => {
  it("reads the accounts and activity range from the preview", () => {
    const parsed = ScopedPreviewResponseSchema.parse({
      previews: [
        {
          ...preview,
          accounts: ["U1"],
          activity: { from: "2026-08-14", to: "2026-09-30" },
        },
      ],
    });
    expect(parsed.previews[0]?.accounts).toEqual(["U1"]);
    expect(parsed.previews[0]?.activity).toEqual({
      from: "2026-08-14",
      to: "2026-09-30",
    });
  });

  it("treats a preview without scope as unknown instead of failing", () => {
    const parsed = ScopedPreviewResponseSchema.parse({ previews: [preview] });
    expect(parsed.previews[0]?.accounts).toEqual([]);
    expect(parsed.previews[0]?.activity).toBeNull();
  });

  it("labels one, several and no accounts", () => {
    expect(accountsLabel(["U1"])).toBe("Account U1");
    expect(accountsLabel(["U1", "U2"])).toBe("Accounts U1, U2");
    expect(accountsLabel([])).toBe("Account not found in file");
  });
});

describe("imports list while a build is in flight", () => {
  it("shows building instead of empty only while this import is committing or rebuilding", () => {
    expect(awaitingFirstListing("building", 0)).toBe(true);
    expect(awaitingFirstListing("committing", 0)).toBe(true);
    expect(awaitingFirstListing("uploading", 0)).toBe(false);
    expect(awaitingFirstListing("idle", 0)).toBe(false);
    expect(awaitingFirstListing("building", 3)).toBe(false);
  });
});

describe("model profile draft", () => {
  const draft = { name: "", endpoint: "http://x", supportsTools: true };
  it("is clean until a field differs from what was loaded", () => {
    expect(isDraftDirty(draft, { ...draft })).toBe(false);
    expect(isDraftDirty({ ...draft, name: "local" }, draft)).toBe(true);
    expect(isDraftDirty({ ...draft, supportsTools: false }, draft)).toBe(true);
  });
});
