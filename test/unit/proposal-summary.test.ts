import { expect, it } from "vitest";

it("shows merge targets, exact attachment quantities and supersession before acceptance", async () => {
  const { proposalSummary } = await import(
    "../../src/web/review/proposalSummary.js"
  );
  expect(
    proposalSummary({
      kind: "group_merge",
      payload: {
        chosenStrategyId: "target",
        mergedStrategyIds: ["first", "second"],
      },
      supersedesId: "old",
    }),
  ).toEqual(["Merge first, second into target.", "Supersedes decision old."]);
  expect(
    proposalSummary({
      kind: "lifecycle_attachment",
      payload: {
        opening: {
          strategyId: "call",
          executionKey: "execution",
          role: "open",
        },
        targets: [{ lifecycleId: "cycle", quantity: "-1" }],
      },
    }),
  ).toContain("Attach -1 contracts to lifecycle cycle.");
  expect(
    proposalSummary({
      kind: "import_exclusion",
      payload: { importId: "import-1" },
    }),
  ).toEqual(["Exclude import import-1 from the next rebuild."]);
  expect(
    proposalSummary({
      kind: "notes",
      payload: { strategyId: "s", text: "<script>private text</script>" },
    }),
  ).toEqual(["Strategy s: <script>private text</script>"]);
});

const STRATEGY = "3f9c2a1b-77aa-4c1e-9d10-000000000001";
const OTHER = "9d0e4f55-12bc-4f0a-8a11-000000000002";
const IMPORT = "0a1b2c3d-aaaa-4bbb-8ccc-000000000003";

it("shortens long identifiers and keeps the full value for a title", async () => {
  const {
    proposalSummary,
    proposalSummaryParts,
    readableProposalSummary,
    shortId,
  } = await import("../../src/web/review/proposalSummary.js");
  expect(shortId(STRATEGY)).toBe("3f9c2a1b…");
  expect(shortId("short-id")).toBe("short-id");
  const merge = {
    kind: "group_merge",
    payload: { chosenStrategyId: STRATEGY, mergedStrategyIds: [OTHER] },
    supersedesId: IMPORT,
  };
  expect(readableProposalSummary(merge)).toEqual([
    "Merge 9d0e4f55… into 3f9c2a1b….",
    "Supersedes decision 0a1b2c3d….",
  ]);
  // Approval cards keep every identifier in full.
  expect(proposalSummary(merge)).toEqual([
    `Merge ${OTHER} into ${STRATEGY}.`,
    `Supersedes decision ${IMPORT}.`,
  ]);
  expect(proposalSummaryParts(merge)).toEqual([
    [
      "Merge ",
      { text: "9d0e4f55…", title: OTHER },
      " into ",
      { text: "3f9c2a1b…", title: STRATEGY },
      ".",
    ],
    ["Supersedes decision ", { text: "0a1b2c3d…", title: IMPORT }, "."],
  ]);
});

it("uses names when the caller can resolve them", async () => {
  const { readableProposalSummary: proposalSummary, proposalSummaryParts } =
    await import("../../src/web/review/proposalSummary.js");
  const refs = {
    strategy: (id: string) =>
      id === STRATEGY ? "ACME bull put spread" : undefined,
    importName: (id: string) => (id === IMPORT ? "march.csv" : undefined),
  };
  expect(
    proposalSummary(
      { kind: "stop_loss", payload: { strategyId: STRATEGY, price: "1.50" } },
      refs,
    ),
  ).toEqual(["Set strategy ACME bull put spread stop-loss price to 1.50."]);
  expect(
    proposalSummary(
      { kind: "notes", payload: { strategyId: OTHER, text: "thesis" } },
      refs,
    ),
  ).toEqual(["Strategy 9d0e4f55…: thesis"]);
  expect(
    proposalSummaryParts(
      {
        kind: "group_explicit",
        payload: {
          source: { importId: IMPORT, rowNumber: 7 },
          strategyId: STRATEGY,
        },
      },
      refs,
    ),
  ).toEqual([
    [
      "Group ",
      { text: "march.csv", title: IMPORT },
      " row 7",
      " into strategy ",
      { text: "ACME bull put spread", title: STRATEGY },
      ".",
    ],
  ]);
  expect(
    proposalSummary(
      { kind: "import_inclusion", payload: { importId: IMPORT } },
      refs,
    ),
  ).toEqual(["Include import march.csv in the next rebuild."]);
});

it("describes rejected evidence without printing the whole hash", async () => {
  const {
    proposalSummary: exactSummary,
    readableProposalSummary: proposalSummary,
    proposalSummaryParts,
  } = await import("../../src/web/review/proposalSummary.js");
  const key = `strategy:SPREAD_CANDIDATE:${"ab12cd34".repeat(8)}`;
  const dismissed = {
    kind: "rejection",
    payload: { evidenceHash: key, reason: "Not a spread" },
  };
  expect(proposalSummary(dismissed)).toEqual([
    "Dismissed spread suggestion ab12cd34… · Not a spread",
  ]);
  expect(exactSummary(dismissed)).toEqual([
    `Dismissed spread suggestion ${key} · Not a spread`,
  ]);
  expect(proposalSummaryParts(dismissed)[0]?.[1]).toEqual({
    text: "ab12cd34…",
    title: key,
  });
  expect(
    proposalSummary({
      kind: "rejection",
      payload: { evidenceHash: "f".repeat(64) },
    }),
  ).toEqual(["Rejected evidence ffffffff…"]);
  expect(
    proposalSummary({ kind: "rejection", payload: { evidenceHash: 5 } }),
  ).toEqual(["Rejected evidence unavailable"]);
});

it("renders readable lines with the full identifier on hover", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { ProposalSummaryLines } = await import(
    "../../src/web/review/ProposalSummaryLines.js"
  );
  const html = renderToStaticMarkup(
    createElement(ProposalSummaryLines, {
      proposal: {
        kind: "notes",
        payload: { strategyId: STRATEGY, text: "<i>thesis</i>" },
      },
      refs: { strategy: () => "ACME bull put spread" },
    }),
  );
  expect(html).toBe(
    `<p>Strategy <span title="${STRATEGY}">ACME bull put spread</span>: &lt;i&gt;thesis&lt;/i&gt;</p>`,
  );
});
