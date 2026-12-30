import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttachmentChips } from "../../src/web/chat/Composer.js";
import {
  InteractionCard,
  splitApprovalText,
} from "../../src/web/chat/InteractionCard.js";
import {
  digestPath,
  type ImportDigestView,
  localDay,
} from "../../src/web/insights/digest-api.js";
import {
  digestQuestionContext,
  ImportDigestSummary,
} from "../../src/web/insights/ImportDigest.js";

const pending = {
  kind: "approval" as const,
  requestId: "r1",
  tool: "save_period_review",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};
const answer = () => Promise.resolve(null);

describe("approval card for a drafted review", () => {
  const text = [
    "Save this period review to the journal?",
    "Period: 2026-09-01 to 2026-09-30 · Currency: USD",
    "",
    "Notes",
    "First line.",
    "  Indented <b>second</b> line.",
  ].join("\n");

  it("splits a multi-line approval into a headline and the full preview", () => {
    expect(splitApprovalText(text)).toEqual({
      headline: "Save this period review to the journal?",
      body: text.split("\n").slice(1).join("\n"),
    });
    expect(splitApprovalText("Create a backup")).toEqual({
      headline: "Create a backup",
      body: null,
    });
  });

  it("renders the whole drafted text, line breaks intact, before the buttons", () => {
    const html = renderToStaticMarkup(
      <InteractionCard pending={{ ...pending, text }} onAnswer={answer} />,
    );
    expect(html).toContain("Save this period review to the journal?");
    expect(html).toContain('class="interaction-preview"');
    expect(html).toContain(
      "First line.\n  Indented &lt;b&gt;second&lt;/b&gt; line.",
    );
    expect(html).toMatch(/aria-label="Full text that will be saved"/);
    expect(html).toContain("Nothing is saved unless you choose Allow");
    expect(html.indexOf("interaction-preview")).toBeLessThan(
      html.indexOf("approval-allow"),
    );
  });

  it("keeps a one-line approval as a single sentence", () => {
    const html = renderToStaticMarkup(
      <InteractionCard
        pending={{ ...pending, tool: "create_backup", text: "Create a backup" }}
        onAnswer={answer}
      />,
    );
    expect(html).toContain("Create a backup");
    expect(html).not.toContain("interaction-preview");
  });
});

describe("composer attachment chips", () => {
  const chip = (quarantined: number) => ({
    previewId: "p1",
    filename: "sept.csv",
    executions: 12,
    cashTransactions: 0,
    quarantined,
  });

  it("explains what quarantined means wherever the word appears", () => {
    const html = renderToStaticMarkup(
      <AttachmentChips staged={[chip(3)]} onRemove={() => undefined} />,
    );
    expect(html).toContain("3 quarantined");
    expect(html).toMatch(/title="[^"]*set aside[^"]*"/);
    expect(html).toMatch(
      /Quarantined rows could not be read as trades[^<]*not imported/,
    );
  });

  it("says nothing about quarantine when no row was set aside", () => {
    const html = renderToStaticMarkup(
      <AttachmentChips staged={[chip(0)]} onRemove={() => undefined} />,
    );
    expect(html).not.toMatch(/quarantined/i);
  });
});

const group = (pnl: string | null) => ({
  account: "SIM",
  currency: "USD",
  executions: 3,
  missing: 0,
  brokerPnl: pnl,
  knownPnl: pnl ?? "0",
  open: 1,
  closed: 1,
  closedPnl: pnl,
  unresolved: 0,
  estimated: 0,
});
const build = (id: string, pnl: string | null) => ({
  id,
  ledgerId: `l-${id}`,
  watermark: 0,
  parser: "p",
  algorithm: "a",
  createdAt: "2026-12-14T00:00:00.000Z",
  groups: [group(pnl)],
});
const digest: ImportDigestView = {
  buildId: "after-build",
  stale: false,
  generatedAt: "2026-12-14T08:00:00.000Z",
  asOf: "2026-12-14",
  latestImport: {
    id: "imp",
    filename: "december.csv",
    importedAt: "2026-12-14T07:59:00.000Z",
  },
  baselineBuildId: "before-build",
  comparison: {
    before: build("before-build", "10"),
    after: build("after-build", "25.5"),
    changedExecutions: 1234,
    breakdown: {
      added: 1200,
      removed: 0,
      revised: 0,
      allocation: 34,
      evidence: 0,
    },
  },
  comparisonUnavailable: null,
  issues: {
    total: 7,
    newCount: 2,
    byCode: [{ code: "MISSING_OPEN", count: 7, newCount: 2 }],
    items: [{ key: "k1", code: "MISSING_OPEN", severity: "warning" }],
  },
  spreadSuggestions: {
    total: 3,
    newCount: 1,
    items: [
      {
        key: "s1",
        shape: "bull_put_spread",
        underlying: "TEST",
        expiry: "2026-12-18",
        currency: "USD",
        premium: "150",
        legCount: 2,
        isNew: true,
      },
    ],
  },
  expiring: {
    withinDays: 7,
    total: 2,
    items: [
      {
        account: "SIM",
        currency: "USD",
        symbol: "TEST 100P",
        underlying: "TEST",
        assetClass: "OPT",
        expiry: "2026-12-18",
        daysLeft: 4,
        netQuantity: "-1",
      },
      {
        account: "SIM",
        currency: "USD",
        symbol: "TEST 95P",
        underlying: "TEST",
        assetClass: "OPT",
        expiry: "2026-12-14",
        daysLeft: 0,
        netQuantity: "1",
      },
    ],
    pastExpiry: 1,
    unresolved: 2,
  },
};

describe("import digest", () => {
  it("summarises changes, new issues, spread suggestions and expiries", () => {
    const html = renderToStaticMarkup(<ImportDigestSummary digest={digest} />);
    expect(html).toContain("december.csv");
    expect(html).toContain("1,234 executions changed");
    expect(html).toContain("1,200 new");
    expect(html).toContain("2 new of 7");
    expect(html).toContain("Missing open");
    expect(html).toContain("3 possible spreads");
    expect(html).toContain("1 new");
    expect(html).toContain("Bull put spread");
    expect(html).toContain("TEST 100P");
    expect(html).toContain("in 4 days");
    expect(html).toContain("today");
    expect(html).toContain("1 open position is past its expiry");
    expect(html).toContain("2 open quantities could not be matched");
    expect(html).toContain("Ask the agent about this");
    expect(html).not.toContain("NaN");
  });

  it("says Unavailable instead of zero when there is nothing to compare against", () => {
    const html = renderToStaticMarkup(
      <ImportDigestSummary
        digest={{
          ...digest,
          stale: true,
          baselineBuildId: null,
          comparison: null,
          comparisonUnavailable: "NO_BASELINE",
          issues: { ...digest.issues, newCount: null, items: [] },
          spreadSuggestions: { total: 0, newCount: null, items: [] },
          expiring: {
            ...digest.expiring,
            total: 0,
            items: [],
            pastExpiry: 0,
            unresolved: 0,
          },
        }}
      />,
    );
    expect(html).toContain("Changes unavailable");
    expect(html).toContain("no earlier build");
    expect(html).toContain("7 open");
    expect(html).toContain("new count unavailable");
    expect(html).toContain("No possible spreads");
    expect(html).toContain("Nothing expires in the next 7 days");
    expect(html).toContain("may be out of date");
    expect(html).not.toContain("0 new of");
  });

  it("hands the agent a compact context and a dated request path", () => {
    const context = digestQuestionContext(digest);
    expect(context).toMatchObject({
      buildId: "after-build",
      baselineBuildId: "before-build",
      changedExecutions: 1234,
      issues: { total: 7, newCount: 2 },
      spreadSuggestions: { total: 3 },
      expiring: { total: 2 },
    });
    expect(JSON.stringify(context).length).toBeLessThan(7200);
    expect(localDay(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
    expect(digestPath({ baseline: "b 1", today: "2026-12-14" })).toBe(
      "/api/insights/digest?baseline=b+1&today=2026-12-14",
    );
  });
});
