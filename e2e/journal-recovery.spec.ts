import { fixtures } from "../test/fixtures/scenarios.js";
import { expect, test } from "./fixtures.js";

test("home retries a failed lookup and offers recovery for saved files without a build", async ({
  page,
}) => {
  let failed = false;
  await page.route("**/api/imports?pageSize=1", (route) => {
    if (!failed) {
      failed = true;
      return route.fulfill({ status: 503, json: {} });
    }
    return route.fulfill({
      json: {
        items: [],
        page: 1,
        pageSize: 1,
        total: 1,
        buildId: null,
        stale: false,
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("link", { name: "Go to rebuild" }).click();
  await expect(page.locator("#rebuild")).toBeFocused();
});

test("comparison conflicts and expired baselines leave the import receipt intact", async ({
  page,
}) => {
  await page.goto("/imports");
  let conflict = true;
  await page.route("**/api/insights/compare/*/summary", (route) =>
    route.fulfill({
      status: conflict ? 409 : 404,
      json: { code: conflict ? "BUILD_CHANGED" : "BUILD_NOT_FOUND" },
    }),
  );
  for (const duplicates of [0, 1]) {
    await page.getByLabel("CSV files", { exact: true }).setInputFiles({
      name: "spread.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(fixtures.spread),
    });
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByTestId("import-result")).toContainText(
      `Already imported: ${duplicates}`,
    );
  }
  await expect(page.getByRole("alert")).toContainText(
    "The active build changed",
  );
  conflict = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(
    page.getByText(/previous build is no longer available/),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Compare retained builds" }),
  ).toHaveCount(0);
  await expect(page.getByTestId("import-result")).toContainText(
    "Build complete",
  );
});

test("invalid dates reveal collapsed mobile controls and focus the start date", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/dashboard?preset=custom&from=2026-10-20&to=2026-10-01");
  await expect(page.getByRole("alert")).toContainText("Start date");
  await expect(page.getByLabel("From", { exact: true })).toBeFocused();
});

test("titles match the rendered route, including incomplete links", async ({
  page,
}) => {
  for (const url of [
    "/strategies",
    "/campaigns",
    "/dashboard/reports/extra",
  ]) {
    await page.goto(url);
    await expect(
      page.getByRole("heading", { name: "Not found" }),
    ).toBeVisible();
    await expect(page).toHaveTitle("Not found · TradeLedger");
  }
  await page.goto("/imports?row=2");
  await expect(
    page.getByRole("heading", { name: "Imports", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Imports · TradeLedger");
});
