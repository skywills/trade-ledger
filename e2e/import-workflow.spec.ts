import { fixtures } from "../test/fixtures/scenarios.js";
import { expect, test } from "./fixtures.js";

test("a failed batch validation leaves all files uncommitted and can be retried", async ({
  page,
}) => {
  const good = {
    name: "spread.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(fixtures.spread),
  };
  const bad = {
    ...good,
    name: "broken.csv",
    buffer: Buffer.from("one,two\na,b\n"),
  };
  await page.goto("/imports");
  for (const files of [
    [good, bad],
    [bad, good],
  ]) {
    await page.getByLabel("CSV files").setInputFiles(files);
    await page.getByRole("button", { name: "Confirm import" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "No files were committed",
    );
    await expect(page.getByTestId("import-preview")).toContainText(
      "broken.csv",
    );
    const list = await page.request.get("/api/imports");
    expect((await list.json()).total).toBe(0);
  }
  await page.getByLabel("CSV files").setInputFiles(good);
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText(
    "Build complete",
  );
  await expect(page.getByTestId("import-scope")).toContainText(
    "Account SIM-A · Activity",
  );
  // The list shows a readable time and keeps the exact instant for machines.
  await expect(
    page.getByRole("table", { name: "Imports", exact: true }).locator("time"),
  ).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
  await page.getByRole("link", { name: "View rows" }).click();
  await expect(page.getByRole("heading", { name: "spread.csv" })).toBeVisible();
});

test("all destinations are disclosed in tablet portrait and phone landscape", async ({
  page,
}) => {
  for (const [width, height] of [
    [768, 1024],
    [812, 375],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/imports");
    const menu = page.getByRole("button", { name: "Menu" });
    await menu.click({ timeout: 3000 });
    await expect(
      page.getByRole("navigation", { name: "Primary" }).getByRole("link"),
    ).toHaveCount(8);
    await page.getByRole("link", { name: "Maintenance" }).click();
    await expect(
      page.getByRole("heading", { name: "Maintenance", exact: true }),
    ).toBeVisible();
  }
});

test("an import past the first page retains its filename, row issues, and return page", async ({
  page,
  request,
  baseURL,
}) => {
  const headers = { origin: baseURL };
  for (let index = 0; index < 101; index++) {
    const csv = [
      "ClientAccountID,AssetClass,Symbol,CurrencyPrimary,DateTime,Quantity,NetCash,TradeID,LevelOfDetail",
      `SIM,STK,TEST,USD,2026-09-03 10:00:00,1,-10,T${index},MYSTERY`,
    ].join("\n");
    const uploaded = await request.post("/api/imports/preview", {
      headers,
      multipart: {
        file: {
          name: `source-${index}.csv`,
          mimeType: "text/csv",
          buffer: Buffer.from(csv),
        },
      },
    });
    expect(uploaded.ok()).toBe(true);
    const { previews } = await uploaded.json();
    expect(
      (
        await request.post(`/api/imports/${previews[0].id}/commit`, { headers })
      ).ok(),
    ).toBe(true);
  }
  await page.goto("/imports");
  await page.getByRole("link", { name: "Next", exact: true }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  const row = page
    .getByRole("table", { name: "Imports", exact: true })
    .locator("tbody tr")
    .last();
  const filename = await row.getByRole("cell").first().innerText();
  await row.getByRole("link", { name: "View rows" }).click();
  await page.getByRole("link", { name: "Row 2", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: filename })).toBeVisible();
  await expect(page.getByRole("region", { name: "Row issues" })).toContainText(
    "Unknown level of detail",
  );
  await page.getByRole("link", { name: "← Imports" }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
});

test("previews historical Conid enrichment before committing the second file", async ({
  page,
}) => {
  const header =
    "ClientAccountID,AssetClass,Symbol,CurrencyPrimary,DateTime,Quantity,NetCash,TradeID,LevelOfDetail";
  const row = "SIM,STK,TEST,USD,2026-09-03 10:00:00,1,-10,T1,EXECUTION";
  await page.goto("/imports");
  const upload = async (suffix: string, conid: string) =>
    page
      .getByLabel("CSV files")
      .setInputFiles({
        name: `trade${suffix}.csv`,
        mimeType: "text/csv",
        buffer: Buffer.from(header + suffix + "\n" + row + conid),
      });
  await upload("", "");
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText(
    "Build complete",
  );
  await upload(",Conid", ",123");
  await page.getByRole("button", { name: "Preview files" }).click();
  await expect(page.getByTestId("import-preview")).toContainText(
    "1 missing Conid filled",
  );
  await expect(page.getByTestId("import-preview")).toContainText(
    "0 new executions",
  );
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText(
    "Build complete",
  );
});

test("a masked replay requires confirmation and adds only the position summary", async ({
  page,
}) => {
  const file = (account: string, summary: string) => ({
    name: "annual.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "ClientAccountID,AssetClass,Symbol,Conid,CurrencyPrimary,TradeDate,DateTime,Quantity,TradePrice,NetCash,IBExecID,TradeID,Notes/Codes\n" +
        `${account},STK,ABC,123,USD,20260903,2026-09-03 10:00:00,1,10,-10,EXEC-A,TRADE-A,O${summary}\n`,
    ),
  });
  await page.goto("/imports");
  await page.getByLabel("CSV files").setInputFiles(file("U1234567", ""));
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText(
    "Build complete",
  );
  const count = async () => (await (await page.request.get("/api/imports")).json()).total;
  const originalCount = await count();
  await page.reload();
  await page
    .getByLabel("CSV files")
    .setInputFiles(
      file(
        "U123XXXX",
        "\nClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity,MarkPrice,PositionValue,FifoPnlUnrealized\nU123XXXX,20260903,USD,STK,ABC,123,1,12,12,2",
      ),
    );
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(
    page.getByRole("region", { name: "Position backfill" }),
  ).toContainText("U123XXXX → U1234567");
  expect(await count()).toBe(originalCount);
  await page.getByRole("button", { name: "Confirm positions only" }).click();
  await expect(page.getByTestId("import-result")).toContainText(
    "Build complete",
  );
  await page.goto("/dashboard/open-positions?currency=USD");
  await page.getByText("IBKR position reconciliation", { exact: true }).click();
  await expect(page.getByText("1 matched · 0 to check")).toBeVisible();
});
