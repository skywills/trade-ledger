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
  const comparison = page.getByRole("link", { name: "Compare retained builds" });
  await expect(comparison).toHaveCount(0);
  const { buildId } = await (await request.get("/api/imports")).json();
  await submit();
  await expect(comparison).toHaveAttribute("href", `/maintenance?compare=${buildId}`);
  const rollback = await request.post(`/api/builds/${buildId}/rollback`, {
    headers: { Origin: baseURL },
  });
  expect(rollback.ok()).toBe(true);
  await submit();
  await comparison.click();
  await expect(page.getByLabel("Compare with active build")).toHaveValue(buildId);
});
