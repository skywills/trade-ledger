import { fixtures } from "../test/fixtures/scenarios.js";
import { expect, test } from "./fixtures.js";
test("compares builds, checks quality and retrieves saved reports after reload", async ({
  request,
  page,
  baseURL,
}) => {
  const headers = { Origin: baseURL };
  const response = await request.post("/api/imports/preview", {
    headers,
    multipart: {
      file: {
        name: "spread.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(fixtures.spread),
      },
    },
  });
  const { previews } = await response.json();
  expect(
    (
      await request.post(`/api/imports/${previews[0].id}/commit`, { headers })
    ).ok(),
  ).toBe(true);
  for (const mode of ["full", "projection"]) {
    const { jobId } = await (
      await request.post("/api/builds", { headers, data: { mode } })
    ).json();
    await expect
      .poll(
        async () =>
          (await (await request.get("/api/jobs/" + jobId)).json()).job.status,
      )
      .toBe("complete");
  }
  await page.goto("/maintenance?compare=previous");
  await expect(
    page.getByText("No execution or allocation changes."),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Create backup", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Verify backup", exact: true })
    .click();
  await expect(page.getByText(/Verified ·/)).toBeVisible();
  await page.goto("/review");
  await page.getByText("Journal quality", { exact: true }).click();
  await expect(page.getByText(/Executions missing broker P&L/)).toBeVisible();
  await page.goto("/dashboard/reports?preset=all&currency=USD&unit=strategy");
  await page
    .getByRole("combobox", { name: "Period", exact: true })
    .selectOption("this-week");
  await expect(page).toHaveURL(/preset=this-week/);
  await page
    .getByRole("combobox", { name: "Period", exact: true })
    .selectOption("all");
  await expect(page).toHaveURL(/preset=all/);
  await page.getByLabel("Unsaved review notes").fill("Watch the exit");
  await page.getByLabel("Trade thesis").fill("Spread entry");
  await page.getByRole("button", { name: "Save review" }).click();
  await expect(page.getByText("Review saved.")).toBeVisible();
  await page.getByLabel("Unsaved review notes").fill("New draft");
  await expect(page.getByText("Review saved.")).toHaveCount(0);
  await page.getByRole("button", { name: "Draft report question" }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await page.goBack();
  await expect(page.getByLabel("Unsaved review notes")).toHaveValue(
    "New draft",
  );
  await expect(page.getByLabel("Trade thesis")).toHaveValue("Spread entry");
  await page.reload();
  await page.getByText(/Saved reviews \(1\)/).click();
  await expect(page.getByText("Watch the exit")).toBeVisible();
  await expect(page.getByText(/Spread entry/)).toBeVisible();
  await page.goto("/dashboard/insights?preset=all&currency=USD&unit=strategy");
  await expect(
    page.getByRole("heading", { name: "Holding periods" }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Option premium income" }),
  ).toContainText("AXON");
  await expect(
    page.getByRole("heading", { name: "Assignments" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Wheel performance" }),
  ).toBeVisible();
  // The only closed short option here is one leg of a spread, so seller
  // metrics stay unavailable and the exclusion is explained.
  const selling = page.getByRole("region", { name: "Selling options" });
  await expect(selling.getByText("Return on collateral", { exact: true })).toBeVisible();
  await expect(selling.getByText("Annualised yield")).toBeVisible();
  await expect(selling.getByText("Premium capture")).toBeVisible();
  await expect(selling.getByText("Fee drag")).toBeVisible();
  await expect(selling).toContainText(
    "Covers 0 of 1 closed short option trades.",
  );
  await expect(selling).toContainText("used more than one contract");
  await expect(selling).toContainText(
    "No closed single-leg short options in this selection.",
  );
  await expect(
    page.getByRole("table", { name: "Review discipline" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("link", { name: /2026-09-25/ }).click();
  await expect(page).toHaveURL(/date=2026-09-25/);
  await expect(
    page.getByRole("table").filter({ hasText: "AXON" }).first(),
  ).toBeVisible();
  const reset = await request.post("/api/maintenance/reset", {
    headers,
    data: { confirmation: "RESET" },
  });
  expect(reset.ok()).toBe(true);
  expect(
    (await (await request.get("/api/insights/reviews")).json()).total,
  ).toBe(0);
});
