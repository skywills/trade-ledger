import { fixtures } from "../test/fixtures/scenarios.js";
import { expect, test } from "./fixtures.js";

test("import uses the active build even after rollback in another tab", async ({
  page,
  request,
  baseURL,
}) => {
  async function submit() {
    await page.getByLabel("CSV files", { exact: true }).setInputFiles({
      name: "spread.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(fixtures.spread),
    });
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByTestId("import-result")).toBeVisible();
  }
  await page.goto("/imports");
  await submit();
  const comparison = page.getByRole("link", {
    name: "Compare retained builds",
  });
  await expect(comparison).toHaveCount(0);
  const { buildId } = await (await request.get("/api/imports")).json();
  await submit();
  const active = (await (await request.get("/api/imports")).json()).buildId;
  await expect(comparison).toHaveAttribute(
    "href",
    `/maintenance?compare=${buildId}&expectedBuildId=${active}`,
  );
  const rollback = await request.post(`/api/builds/${buildId}/rollback`, {
    headers: { Origin: baseURL },
  });
  expect(rollback.ok()).toBe(true);
  await submit();
  await expect(comparison).toBeVisible();
  const other = await page.context().newPage();
  await other.goto("/imports");
  await other.getByLabel("CSV files", { exact: true }).setInputFiles({
    name: "other.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(fixtures.assignment),
  });
  await other.getByRole("button", { name: "Confirm import" }).click();
  await expect(other.getByTestId("import-result")).toContainText(
    "Build complete",
  );
  await comparison.click();
  await expect(
    page.getByText(/active build changed since this import/),
  ).toBeVisible();
  await expect(page.getByText(/Execution changes \(/)).toHaveCount(0);
  await page
    .getByRole("link", { name: "Refresh comparison with current build" })
    .click();
  await expect(page.getByText(/Execution changes \(/)).toBeVisible();
  await expect(page.getByLabel("Compare with active build")).toHaveValue(
    buildId,
  );
});
