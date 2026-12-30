import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  IncomeResponse,
  IncomeUnderlying,
} from "../../src/shared/income.js";
import {
  headlineUnderlyings,
  IncomeView,
} from "../../src/web/dashboard/Income.js";
import { CampaignDividendsCard } from "../../src/web/lifecycles/CampaignDetail.js";

const empty = {
  dividend: null,
  payment_in_lieu: null,
  withholding_tax: null,
  interest: null,
  fee: null,
  deposit_withdrawal: null,
  other: null,
};
function response(patch: Partial<IncomeResponse> = {}): IncomeResponse {
  return {
    buildId: "b",
    ledgerId: "l",
    stale: false,
    generatedAt: "2026-12-30T00:00:00.000Z",
    filters: { account: null, currency: null, from: null, to: null },
    options: { accounts: ["SIM"], currencies: ["USD"] },
    currencies: [
      {
        currency: "USD",
        netIncome: "43.5",
        categories: [
          {
            category: "dividend",
            total: "50",
            credits: "50",
            debits: null,
            count: 1,
          },
          {
            category: "payment_in_lieu",
            total: null,
            credits: null,
            debits: null,
            count: 0,
          },
          {
            category: "withholding_tax",
            total: "-15",
            credits: null,
            debits: "-15",
            count: 1,
          },
          {
            category: "interest",
            total: "3",
            credits: "4.25",
            debits: "-1.25",
            count: 2,
          },
          {
            category: "fee",
            total: "-4.5",
            credits: null,
            debits: "-4.5",
            count: 1,
          },
          {
            category: "deposit_withdrawal",
            total: "1000",
            credits: "1000",
            debits: null,
            count: 1,
          },
          {
            category: "other",
            total: "7",
            credits: "7",
            debits: null,
            count: 1,
          },
        ],
        byMonth: [
          {
            ...empty,
            month: "2026-10",
            netIncome: null,
            deposit_withdrawal: "1000",
            count: 1,
          },
          {
            ...empty,
            month: "2026-11",
            netIncome: "48",
            dividend: "50",
            count: 4,
          },
        ],
        byUnderlying: [
          {
            underlying: "SYN",
            dividends: "50",
            withholdingTax: "-15",
            net: "35",
            count: 2,
          },
          {
            underlying: null,
            dividends: "1",
            withholdingTax: null,
            net: "1",
            count: 1,
          },
        ],
      },
    ],
    coverage: {
      total: 12,
      classified: 6,
      other: 3,
      ambiguous: 2,
      invalid: 1,
      restated: 0,
      otherCodes: [
        { code: "ADJ", count: 2, documented: true, meaning: "Adjustment" },
        { code: "ZZZ", count: 1, documented: false, meaning: null },
      ],
    },
    ...patch,
  };
}

describe("income view", () => {
  it("shows category cards, monthly rows and never counts deposits as income", () => {
    const html = renderToStaticMarkup(<IncomeView data={response()} />);
    expect(html).toMatch(/data-testid="income-net"[\s\S]*?43\.50/);
    expect(html).toMatch(/data-testid="income-dividend"[\s\S]*?50\.00/);
    expect(html).toMatch(
      /data-testid="income-payment_in_lieu"[\s\S]*?None recorded/,
    );
    expect(html).toMatch(
      /data-testid="income-interest"[\s\S]*?in [\s\S]*?4\.25[\s\S]*?out [\s\S]*?1\.25/,
    );
    expect(html).toMatch(
      /data-testid="income-deposit_withdrawal"[\s\S]*?Not counted as income/,
    );
    expect(html).toContain("Monthly net income");
    expect(html).toContain('aria-label="Cash activity by month (USD)"');
    expect(html).toContain("No instrument named");
  });

  it("lists unclassified codes and excluded rows in a visible coverage note", () => {
    const html = renderToStaticMarkup(<IncomeView data={response()} />);
    expect(html).toContain(
      "6 of 12 Statement of Funds cash rows are classified",
    );
    expect(html).toMatch(/<code>ADJ<\/code> ×2 \(Adjustment\)/);
    expect(html).toMatch(
      /<code>ZZZ<\/code> ×1 \(not in IBKR(&#x27;|')s activity code reference\)/,
    );
    expect(html).toContain("2 rows ambiguous");
    expect(html).toContain("1 row left out because the amount");
    expect(html).not.toContain("base-currency");
  });

  it("says income is unavailable rather than showing zero", () => {
    const html = renderToStaticMarkup(
      <IncomeView
        data={response({
          currencies: [],
          coverage: { ...response().coverage, total: 0 },
        })}
      />,
    );
    expect(html).toContain('data-testid="income-empty"');
    expect(html).not.toContain("0.00");
  });

  it("caps a long underlying breakdown to the largest and smallest", () => {
    const rows: IncomeUnderlying[] = Array.from({ length: 30 }, (_, i) => ({
      underlying: `U${String(i).padStart(2, "0")}`,
      dividends: String(i),
      withholdingTax: null,
      net: String(i),
      count: 1,
    }));
    expect(headlineUnderlyings(rows.slice(0, 20))).toBeNull();
    const keys = headlineUnderlyings(rows);
    expect(keys?.size).toBe(20);
    expect(keys?.has("U15")).toBe(false);
    const base = response();
    const usd = base.currencies[0];
    if (!usd) throw new Error("fixture");
    const html = renderToStaticMarkup(
      <IncomeView
        data={response({ currencies: [{ ...usd, byUnderlying: rows }] })}
      />,
    );
    expect(html).toContain("Show all 30");
    expect(html).not.toContain(">U15<");
  });
});

describe("campaign dividends card", () => {
  it("labels dividends as income alongside P&L with the outside-shares caveat", () => {
    const html = renderToStaticMarkup(
      <CampaignDividendsCard
        dividends={{
          currency: "USD",
          from: "2026-09-01",
          to: null,
          dividends: "20",
          withholdingTax: "-6",
          net: "14",
          count: 2,
          excluded: 1,
        }}
      />,
    );
    expect(html).toContain("Dividends (income, not in P&amp;L)");
    expect(html).toContain("14.00");
    expect(html).toContain("2 rows from 2026-09-01 onwards");
    expect(html).toContain("1 matching row is ambiguous or unreadable");
    expect(html).toContain("held outside this campaign can be included");
  });
  it("shows Unavailable or an explicit none, never a zero amount", () => {
    expect(
      renderToStaticMarkup(<CampaignDividendsCard dividends={null} />),
    ).toContain("Unavailable");
    const none = renderToStaticMarkup(
      <CampaignDividendsCard
        dividends={{
          currency: "USD",
          from: "2026-09-01",
          to: "2026-10-16",
          dividends: null,
          withholdingTax: null,
          net: null,
          count: 0,
          excluded: 0,
        }}
      />,
    );
    expect(none).toContain("No dividend rows from 2026-09-01 to 2026-10-16");
    expect(none).not.toContain("0.00");
  });
});
