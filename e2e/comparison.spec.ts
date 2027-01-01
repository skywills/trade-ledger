import { aggregateAnalytics } from "../src/server/analytics/aggregate.js";
import { snapshot, strategy } from "../test/fixtures/analytics.js";
import { expect, test } from "./fixtures.js";

test("compares closed groups, preserves selection on reload and links to the same build", async ({
  page,
}) => {
  const s = snapshot();
  s.projection.strategies = [
    strategy({ id: "one", brokerPnl: "100" }),
    strategy({ id: "two", brokerPnl: "-20" }),
    strategy({ id: "three", brokerPnl: "70", type: "short_put" }),
    strategy({ id: "four", brokerPnl: null, type: "long_put" }),
  ];
  const data = aggregateAnalytics(s, {
    basis: "broker",
    currency: "USD",
    unit: "strategy",
  });
  await page.route("**/api/analytics?*", (r) => r.fulfill({ json: data }));
  await page.goto("/dashboard/analysis?preset=all&unit=strategy&currency=USD");
  await page.getByRole("link", { name: "Compare", exact: true }).click();
  const side = page.getByRole("table", { name: "Side-by-side performance" });
  await expect(side).toContainText("All closes");
  await page
    .getByRole("combobox", { name: "Against", exact: true })
    .selectOption("value:short_put");
  await expect(side.getByRole("row", { name: /P&L per close/ })).toContainText(
    "-30.00",
  );
  await expect(side.getByRole("row", { name: /Win rate/ })).toContainText(
    "-50.00 pp",
  );
  await page.getByLabel("Rank by").selectOption("averagePnl");
  await page
    .getByRole("combobox", { name: "Period", exact: true })
    .selectOption("this-month");
  await expect(page).toHaveURL(/preset=this-month/);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    right: "value:short_put",
    rank: "averagePnl",
  });
  await page.reload();
  await expect(
    page.getByRole("combobox", { name: "Against", exact: true }),
  ).toHaveValue("value:short_put");
  const breakdown = page.getByRole("table", { name: "Performance breakdown" });
  await expect(breakdown.locator("tbody tr").first()).toContainText(
    /Short put/i,
  );
  await expect(breakdown.locator("tbody tr").last()).toContainText(
    "Unavailable",
  );
  const href = await side
    .getByRole("link", { name: /Short put/i })
    .getAttribute("href");
  const params = new URL(href ?? "", page.url()).searchParams;
  expect(Object.fromEntries(params)).toMatchObject({
    groupBy: "strategyType",
    group: "value:short_put",
    expectedBuildId: "build",
    basis: "broker",
    unit: "strategy",
    currency: "USD",
  });
  await page.getByLabel("Minimum known results").selectOption("5");
  await expect(page.getByText(/No groups meet/)).toBeVisible();
  await page.getByLabel("Minimum known results").selectOption("0");
  await page.setViewportSize({ width: 375, height: 812 });
  await page
    .locator(".comparison")
    .getByLabel("Group by")
    .selectOption("underlying");
  await expect(side).toContainText("Unknown");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
