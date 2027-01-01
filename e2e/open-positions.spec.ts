import { aggregateAnalytics } from "../src/server/analytics/aggregate.js";
import { serializeAnalyticsCsv } from "../src/server/analytics/csv.js";
import { selectAnalyticsDetails } from "../src/server/analytics/details.js";
import {
  buildPositionBoard,
  expiryWeekStart,
} from "../src/server/analytics/position-board.js";
import {
  parseAnalyticsQuery,
  parseDetailQuery,
  parseExportQuery,
} from "../src/server/analytics/query.js";
import { PositionBoardQuerySchema } from "../src/shared/positions.js";
import {
  execution,
  type FixtureSnapshot,
  snapshot,
  strategy,
} from "../test/fixtures/analytics.js";
import {
  boardSnapshot,
  optionContract,
  stockContract,
} from "../test/fixtures/position-board.js";
import { expect, test, type Page } from "./fixtures.js";

const BUILD_CHANGED = {
  status: 409,
  json: {
    code: "ANALYTICS_BUILD_CHANGED",
    message: "The active build changed. Refresh analytics before continuing.",
  },
};

/** Serves the analytics, holdings and board routes from one synthetic build. */
async function stubRoutes(page: Page, source: FixtureSnapshot) {
  const query = (url: string) => Object.fromEntries(new URL(url).searchParams);
  await page.route("**/api/analytics/export?*", (route) =>
    route.fulfill({
      contentType: "text/csv",
      body: serializeAnalyticsCsv(
        source,
        parseExportQuery(query(route.request().url())),
      ).csv,
    }),
  );
  await page.route("**/api/analytics?*", (route) =>
    route.fulfill({
      json: aggregateAnalytics(
        source,
        parseAnalyticsQuery(query(route.request().url())),
      ),
    }),
  );
  await page.route("**/api/analytics/details?*", (route) => {
    const q = parseDetailQuery(query(route.request().url()));
    if (q.expectedBuildId && q.expectedBuildId !== source.buildId)
      return route.fulfill(BUILD_CHANGED);
    return route.fulfill({ json: selectAnalyticsDetails(source, q) });
  });
  await page.route("**/api/positions/board?*", (route) => {
    const { expectedBuildId, ...q } = PositionBoardQuerySchema.parse(
      query(route.request().url()),
    );
    if (expectedBuildId && expectedBuildId !== source.buildId)
      return route.fulfill(BUILD_CHANGED);
    return route.fulfill({ json: buildPositionBoard(source, q) });
  });
}

function localDay(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Two short-put strategies in one contract, a second strike on the same
 * expiry, an expired put with no closing event, a far-dated long call and
 * stock. Expiries are relative to today because the page asks "as of today".
 */
function boardFixture() {
  const soon = localDay(2);
  // More than a week before `soon`, so the two never share an expiry week.
  const expired = localDay(-8);
  const far = localDay(40);
  const source = boardSnapshot([
    {
      id: "csp-a",
      instrument: optionContract({ expiry: soon }),
      opened: "-1",
      netCash: "100",
    },
    {
      id: "csp-b",
      instrument: optionContract({ expiry: soon }),
      opened: "-2",
      netCash: "260",
    },
    {
      id: "csp-90",
      instrument: optionContract({ expiry: soon, strike: "90" }),
      opened: "-1",
      netCash: "45",
    },
    {
      id: "stale-put",
      instrument: optionContract({ expiry: expired, strike: "80" }),
      opened: "-1",
      netCash: "30",
    },
    {
      id: "long-call",
      instrument: optionContract({ expiry: far, putCall: "C" }),
      opened: "1",
      netCash: "-1250.5",
    },
    {
      id: "shares",
      instrument: stockContract,
      opened: "100",
      netCash: "-5000",
    },
  ]);
  return { source, soon, expired, far };
}
const weekTitle = (day: string) => {
  const start = expiryWeekStart(day);
  const end = new Date(`${start}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  return `Week of ${start} to ${end.toISOString().slice(0, 10)}`;
};

async function stubPositions(page: Page) {
  const source = snapshot();
  source.projection.strategies = [
    strategy({
      id: "open",
      description: "A open stock",
      status: "open",
      closeDate: null,
      positions: [{ instrumentKey: "STK:A", quantity: "12" }],
    }),
    strategy({
      id: "partial",
      description: "A partial stock",
      status: "partially_closed",
      closeDate: null,
      positions: [{ instrumentKey: "STK:A", quantity: "3" }],
    }),
    strategy({ id: "closed", description: "Closed stock" }),
  ];
  source.ledger.executions = [execution()];
  source.projection.allocations = source.projection.strategies.map((s) => ({
    strategyId: s.id,
    executionKey: "e",
    quantity: "1",
    netCash: "-100",
    brokerPnl: "0",
    pnlEstimated: false,
    role: "open" as const,
  }));
  source.projection.lifecycles = {
    version: 1,
    lifecycles: source.projection.strategies.map((s) => ({
      ...s,
      id: `cycle-${s.id}`,
      account: "SIM",
      underlyingKey: "STK:A",
      originStrategyType: s.type,
      stage: s.status === "closed" ? "closed" : "assigned_stock",
      campaignId: null,
      coveredShares: "0",
      uncoveredShares: "0",
      componentIds: [s.id],
    })),
    members: source.projection.allocations.map((a) => ({
      lifecycleId: `cycle-${a.strategyId}`,
      allocation: {
        strategyId: a.strategyId,
        executionKey: a.executionKey,
        role: a.role,
      },
      quantity: a.quantity,
      netCash: a.netCash,
      brokerPnl: a.brokerPnl,
      estimated: false,
      sources: [],
    })),
    campaigns: [],
    suggestions: [],
    issues: [],
    valuations: [],
  };
  await stubRoutes(page, source);
}

test("open positions include partial trades outside the period and paginate on their own tab", async ({
  page,
}) => {
  await stubPositions(page);
  await page.goto(
    "/dashboard?unit=strategy&currency=USD&preset=custom&from=2026-10-01&to=2026-10-20",
  );
  await page.getByRole("link", { name: "Open Positions", exact: true }).click();
  await expect(page).toHaveURL(/dashboard\/open-positions/);
  await expect(
    page.getByRole("link", { name: "Open Positions", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const table = page.getByRole("table", {
    name: "Open positions",
    exact: true,
  });
  await expect(table).toContainText("A open stock");
  await expect(table).toContainText("A partial stock");
  await expect(table).not.toContainText("Closed stock");
  await expect(
    table.getByRole("columnheader", { name: "Remaining quantity" }),
  ).toBeVisible();
  await expect(table).toContainText("12");
  await expect(table).toContainText("2026-09-01");
  await expect(
    table.getByRole("link", { name: "A open stock" }),
  ).toHaveAttribute("href", "/strategies/open?expectedBuildId=build");
  await expect(
    page.getByText(/period bounds do not filter this list/),
  ).toBeVisible();
  await page.goto(`${page.url()}&pageSize=1`);
  await expect(table).toContainText("A open stock");
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page).toHaveURL(/open-positions.*page=2/);
  await expect(table).toContainText("A partial stock");
  await page.reload();
  await expect(table).toContainText("A partial stock");
  // The symbol filter lists current holdings only, not every traded contract.
  await expect(
    page.getByLabel("Symbol", { exact: true }).locator("option"),
  ).toHaveText(["All open holdings", "A"]);
  await page.getByLabel("Underlying", { exact: true }).selectOption("value:A");
  await expect(page).toHaveURL(/open-positions.*underlying=value%3AA/);
  await expect(table).toContainText("A open stock");
  await expect(page.getByText("Page 1 of 1")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Next page" })).toHaveCount(0);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("open positions discard closed-trade drill-down filters and show an empty state", async ({
  page,
}) => {
  await stubPositions(page);
  await page.goto(
    "/dashboard/analysis?unit=strategy&currency=USD&kind=strategies&scope=closed&outcome=win&page=8",
  );
  await page.getByRole("link", { name: "Open Positions", exact: true }).click();
  await expect(
    page.getByRole("table", { name: "Open positions", exact: true }),
  ).toContainText("A open stock");
  expect(new URL(page.url()).searchParams.has("outcome")).toBe(false);
  await page.goto(
    "/dashboard/open-positions?unit=strategy&currency=USD&symbol=MISSING",
  );
  await expect(page.getByText("No matching records.")).toBeVisible();
});

test("open positions use lifecycle links by default and export the current open scope", async ({
  page,
}) => {
  await stubPositions(page);
  await page.goto("/dashboard/open-positions?currency=USD");
  const table = page.getByRole("table", {
    name: "Open positions",
    exact: true,
  });
  await expect(
    table.getByRole("link", { name: "A open stock" }),
  ).toHaveAttribute("href", "/lifecycles/cycle-open?expectedBuildId=build");
  await expect(table).toContainText("A partial stock");
  await expect(page.getByLabel("Export data", { exact: true })).toHaveValue(
    "strategies",
  );
  const request = page.waitForRequest("**/api/analytics/export?*");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV", exact: true }).click();
  const params = new URL((await request).url()).searchParams;
  expect(params.get("scope")).toBe("current-open");
  expect(params.get("dataset")).toBe("strategies");
  expect(params.get("expectedBuildId")).toBe("build");
  await download;
  await page.goto("/dashboard/open-positions?currency=USD&expectedBuildId=old");
  await expect(
    page.getByRole("button", { name: "Refresh analytics", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Refresh analytics", exact: true })
    .click();
  await expect(page).toHaveURL(/dashboard\/open-positions/);
  await expect(table).toContainText("A open stock");
});

test("puts holdings before secondary controls on a phone at enlarged text size", async ({
  page,
}) => {
  await stubPositions(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/dashboard/open-positions?unit=strategy&currency=USD");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const heading = page.getByRole("heading", {
    name: "Open positions",
    exact: true,
  });
  await expect(heading).toBeVisible();
  await expect(heading).toBeInViewport();
  await expect(page.getByText(/2 current holdings/)).toBeInViewport();
  await expect(
    page.getByRole("combobox", { name: "Period", exact: true }),
  ).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.getByText("Position filters and export", { exact: true }).click();
  await expect(page.getByLabel("Underlying", { exact: true })).toBeVisible();
});

test("expiry and risk board shows one row per contract grouped by expiry week", async ({
  page,
}) => {
  const { source, soon, expired, far } = boardFixture();
  await stubRoutes(page, source);
  const boardRequest = page.waitForRequest("**/api/positions/board?*");
  await page.goto(
    "/dashboard/open-positions?unit=strategy&currency=USD&account=SIM",
  );
  const params = new URL((await boardRequest).url()).searchParams;
  expect(params.get("account")).toBe("SIM");
  expect(params.get("currency")).toBe("USD");
  expect(params.get("expectedBuildId")).toBe("build");
  expect(params.get("asOf")).toBe(localDay(0));

  const board = page.getByRole("article", { name: "Expiry and risk board" });
  await expect(board).toBeVisible();
  await expect(board).toContainText(`5 contracts · as of ${localDay(0)}`);
  // The board sits above the strategy-level holdings table.
  const holdings = page.getByRole("heading", { name: "Holdings", exact: true });
  await expect(holdings).toBeVisible();
  const boardBox = await board.boundingBox();
  const holdingsBox = await holdings.boundingBox();
  expect(boardBox && holdingsBox && boardBox.y < holdingsBox.y).toBe(true);

  // Two strategies in the same contract are one row with their net quantity.
  const soonTable = board.getByRole("table", {
    name: `${weekTitle(soon)} positions`,
    exact: true,
  });
  await expect(soonTable.locator("tbody tr")).toHaveCount(2);
  const netted = soonTable.locator("tbody tr").first();
  await expect(netted).toContainText("100 P");
  await expect(netted).toContainText("-3");
  await expect(netted).toContainText("360.00");
  await expect(netted).toContainText("premium received");
  // 100 − 360 / (3 × 100)
  await expect(netted).toContainText("98.80");
  await expect(netted).toContainText("30,000.00");
  await expect(netted).toContainText("Expiring within 7 days");
  await expect(netted).toContainText("in 2 days");
  await expect(
    netted.getByRole("link", { name: "csp-a trade" }),
  ).toHaveAttribute("href", "/strategies/csp-a?expectedBuildId=build");
  await expect(netted.getByRole("link", { name: "csp-b trade" })).toBeVisible();
  const soonGroup = board
    .locator(".position-group")
    .filter({ hasText: weekTitle(soon) });
  await expect(soonGroup).toContainText("Premium received 405.00");
  await expect(soonGroup).toContainText("Cash-secured notional 39,000.00");
  await expect(soonGroup).toContainText("not margin");

  // Past expiry with nothing imported: flagged, still held, never "closed".
  const expiredTable = board.getByRole("table", {
    name: `${weekTitle(expired)} positions`,
    exact: true,
  });
  await expect(expiredTable.locator("tbody tr")).toHaveCount(1);
  await expect(
    expiredTable.getByText("Expired — no closing or expiry event imported", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(expiredTable).toContainText("8 days ago");
  await expect(expiredTable).toContainText("-1");
  await expect(board).not.toContainText(/\bclosed\b/i);

  await expect(
    board.getByRole("table", {
      name: `${weekTitle(far)} positions`,
      exact: true,
    }),
  ).toContainText("1,250.50");
  const stockTable = board.getByRole("table", {
    name: "No expiry date positions",
    exact: true,
  });
  await expect(stockTable).toContainText("5,000.00");
  await expect(stockTable).toContainText("cost basis");

  // Sorting applies inside every expiry week.
  const quantity = soonTable.getByRole("columnheader", {
    name: /Net quantity/,
  });
  await quantity.getByRole("button").click();
  await expect(quantity).toHaveAttribute("aria-sort", "ascending");
  await expect(soonTable.locator("tbody tr").first()).toContainText("100 P");
  await quantity.getByRole("button").click();
  await expect(quantity).toHaveAttribute("aria-sort", "descending");
  await expect(soonTable.locator("tbody tr").first()).toContainText("90 P");
});

test("expiry and risk board stacks into cards on a phone and waits out a stale build", async ({
  page,
}) => {
  const { source, soon } = boardFixture();
  await stubRoutes(page, source);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/dashboard/open-positions?unit=strategy&currency=USD");
  const board = page.getByRole("article", { name: "Expiry and risk board" });
  const soonTable = board.getByRole("table", {
    name: `${weekTitle(soon)} positions`,
    exact: true,
  });
  const firstCard = soonTable.locator("tbody tr").first();
  await expect(firstCard).toContainText("100 P");
  expect(await firstCard.evaluate((row) => getComputedStyle(row).display)).toBe(
    "block",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  // Column headers are not clickable on cards, so sorting has its own control.
  await board.getByLabel("Sort contracts by").selectOption("quantity");
  await board.getByRole("button", { name: "Ascending", exact: true }).click();
  await expect(soonTable.locator("tbody tr").first()).toContainText("90 P");

  await page.goto(
    "/dashboard/open-positions?unit=strategy&currency=USD&expectedBuildId=old",
  );
  await expect(
    page.getByText(
      "The expiry and risk board is waiting for refreshed analytics.",
    ),
  ).toBeVisible();
  await expect(board).toHaveCount(0);
  await page
    .getByRole("button", { name: "Refresh analytics", exact: true })
    .click();
  await expect(board).toBeVisible();
  await expect(soonTable.locator("tbody tr")).toHaveCount(2);
});

test("long weeks and holdings start compact and older weeks can expand", async ({
  page,
}) => {
  const source = boardSnapshot(
    Array.from({ length: 14 }, (_, i) => ({
      id: `put-${i}`,
      instrument: optionContract({
        expiry: localDay(i === 0 ? -14 : 2),
        strike: String(80 + i),
      }),
      opened: "-1",
      netCash: "80",
    })),
  );
  await stubRoutes(page, source);
  await page.goto("/dashboard/open-positions?unit=strategy&currency=USD");
  const board = page.getByRole("article", { name: "Expiry and risk board" });
  await expect(board.locator("tbody tr")).toHaveCount(10);
  await expect(
    page
      .getByRole("table", { name: "Open positions", exact: true })
      .locator("tbody tr"),
  ).toHaveCount(10);
  await board.getByRole("button", { name: "Show more contracts" }).click();
  await expect(board.locator("tbody tr")).toHaveCount(13);
  await board.getByRole("button", { name: weekTitle(localDay(-14)) }).click();
  await expect(board.locator("tbody tr")).toHaveCount(14);
});

test("portfolio warnings and assignment simulator use full holdings without editing the journal", async ({
  page,
}) => {
  const { source } = boardFixture();
  await stubRoutes(page, source);
  await page.goto(
    "/dashboard/open-positions?unit=strategy&currency=USD&account=SIM",
  );
  const panel = page.getByRole("article", { name: "Portfolio exposure USD" });
  await expect(panel).toContainText("47,000.00");
  await panel.getByText("Concentration and warning limits").click();
  await panel.getByLabel("Underlying limit (%)").fill("80");
  await panel.getByLabel("Assignment cash budget").fill("40000");
  await expect(panel).toContainText("XYZ exceeds 80%");
  await expect(panel).toContainText(
    "All puts exceed the budget by 7,000.00 USD",
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await panel.getByText("Assignment simulator").click();
  await expect(
    panel
      .getByRole("table", { name: "Assignment scenario" })
      .locator("tbody td")
      .nth(3),
  ).toHaveText("600");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await panel.getByRole("checkbox", { name: "XYZ" }).uncheck();
  await expect(panel).toContainText("Cash required 0.00 USD");
  await page.reload();
  await expect(panel).toContainText(
    "All puts exceed the budget by 7,000.00 USD",
  );
});
