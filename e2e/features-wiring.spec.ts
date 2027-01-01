import { incomeHeaders, incomeRow } from "../test/fixtures/cash-ledger.js";
import { fundsCsv } from "../test/fixtures/settlements.js";
import { fixtures } from "../test/fixtures/scenarios.js";
import { type APIRequestContext, expect, test } from "./fixtures.js";

async function importRoll(
  request: APIRequestContext,
  origin: string,
  csv = fixtures.roll,
) {
  const headers = { Origin: origin };
  const response = await request.post("/api/imports/preview", {
    headers,
    multipart: {
      file: {
        name: "roll.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv),
      },
    },
  });
  const { previews } = await response.json();
  expect(
    (
      await request.post(`/api/imports/${previews[0].id}/commit`, { headers })
    ).ok(),
  ).toBe(true);
  const { jobId } = await (
    await request.post("/api/builds", { headers, data: { mode: "full" } })
  ).json();
  await expect
    .poll(
      async () =>
        (await (await request.get(`/api/jobs/${jobId}`)).json()).job.status,
    )
    .toBe("complete");
}

test("mounts the income tab and the roll chain", async ({
  request,
  page,
  baseURL,
}) => {
  await importRoll(request, baseURL);

  await page.goto("/dashboard?preset=all&currency=USD");
  await page
    .getByRole("navigation", { name: "Dashboard views" })
    .getByRole("link", { name: "Income" })
    .click();
  await expect(page).toHaveURL(/\/dashboard\/income/);
  await expect(page.getByTestId("income-empty")).toContainText(
    "No Statement of Funds cash rows",
  );

  const journal = await (await request.get("/api/journal?pageSize=100")).json();
  const rolled: string[] = [];
  for (const { id } of journal.items) {
    const { chain } = await (
      await request.get(`/api/strategies/${encodeURIComponent(id)}/roll-chain`)
    ).json();
    if (chain) rolled.push(id);
  }
  expect(rolled.length).toBeGreaterThan(0);
  await page.goto(`/strategies/${encodeURIComponent(rolled[0] ?? "")}`);
  await expect(page.getByTestId("roll-chain")).toBeVisible();
});

test("cash-only currencies survive reload and stay out of trade analytics", async ({
  page,
  request,
  baseURL,
}) => {
  const cash = fundsCsv(
    [
      incomeRow({
        ClientAccountID: "CASHONLY",
        CurrencyPrimary: "EUR",
        ActivityCode: "CINT",
        ActivityDescription: "EUR credit interest",
        Credit: "42.50",
        AssetClass: "",
        Symbol: "",
      }),
    ],
    incomeHeaders,
  );
  await importRoll(request, baseURL, Buffer.from(cash));
  await page.goto("/dashboard/income?preset=all&currency=USD");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await expect(page.getByRole("region", { name: "EUR income" })).toContainText(
    "42.50",
  );
  await page.reload();
  await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("EUR");
  await page.getByLabel("Account", { exact: true }).selectOption("CASHONLY");
  await expect(page).toHaveURL(/currency=EUR/);
  await expect(page.getByRole("region", { name: "EUR income" })).toContainText(
    "42.50",
  );
  await page
    .getByRole("navigation", { name: "Dashboard views" })
    .getByRole("link", { name: "Overview" })
    .click();
  await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("USD");
});

test("premium calendar links a short roll to both transaction legs", async ({
  request, page, baseURL,
}) => {
  await importRoll(request, baseURL);
  await page.goto("/dashboard/analysis?unit=strategy&preset=custom&from=2026-08-01&to=2026-10-31&currency=USD");
  await page.getByRole("link", { name: "Option premiums" }).click();
  const month = page.getByRole("combobox", { name: "Premium month" });
  await expect(month).toHaveValue("2026-09");
  await expect(page.getByRole("table", { name: "Premium history" })).toContainText("33.33");
  await month.selectOption("2026-08");
  await expect(page.getByRole("link", { name: /2026-09-03/ })).toHaveCount(0);
  await month.selectOption("2026-09");
  await page.setViewportSize({width:375,height:812});
  const day = page.getByRole("link", { name: /2026-09-03.*Net 100.00/ });
  await expect(day).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await day.click();
  await expect(page).toHaveURL(/date=2026-09-03/);
  await expect(page.getByRole("table", { name: "Transaction details" }).locator("tbody tr")).toHaveCount(2);
});
