import { fixtures } from "../test/fixtures/scenarios.js";
import { expect, test } from "./fixtures.js";

test("a completed job without activation offers recovery, and missing lifecycle data does not retry", async ({
  page,
}) => {
  await page.goto("/imports");
  const submit = async () => {
    await page
      .getByLabel("CSV files", { exact: true })
      .setInputFiles({
        name: "spread.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(fixtures.spread),
      });
    await page.getByRole("button", { name: "Confirm import" }).click();
  };
  await expect(page.getByText(/No files imported yet/).first()).toBeVisible();
  await page.route(
    "**/api/imports?pageSize=100&*",
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...(await response.json()), buildId: null },
      });
    },
    { times: 1 },
  );
  await submit();
  await expect(page.getByRole("alert")).toContainText("No build is active");
  await expect(page.getByTestId("import-result")).not.toContainText(
    "Build complete",
  );
  await expect(
    page.getByRole("link", { name: "Go to rebuild" }),
  ).toHaveAttribute("href", "/maintenance#rebuild");
  await expect(page.getByRole("link", { name: "Open dashboard" })).toHaveCount(
    0,
  );
  await page.route("**/api/insights/compare/*/summary", (route) =>
    route.fulfill({
      status: 409,
      json: { code: "LIFECYCLE_REBUILD_REQUIRED" },
    }),
  );
  await submit();
  await expect(page.getByText(/lacks lifecycle data/)).toBeVisible();
  await expect(page.getByText(/active build changed/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
});
