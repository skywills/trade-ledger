import {
  fixtures,
  buildExecutionTable,
  executionRow,
} from "../test/fixtures/scenarios.js";
import { expect, test } from "./fixtures.js";

test("first visit, preview, phone metrics and source drilldown without a model", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  const start = page.getByRole("link", { name: "Import IBKR Flex CSV" });
  await expect(start).toBeInViewport();
  await start.click();
  const file = {
    name: "spread.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(fixtures.spread),
  };
  await page.getByLabel("CSV files", { exact: true }).setInputFiles(file);
  await page.getByRole("button", { name: "Preview files" }).click();
  await expect(page.getByText(/Preview ready/)).toBeVisible();
  expect((await (await request.get("/api/imports")).json()).total).toBe(0);
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText(
    "New files: 1. Already imported: 0.",
  );
  await expect(
    page.getByRole("button", { name: "Choose more files" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Open dashboard" }).click();
  await expect(page.locator(".dashboard-kpi").first()).toContainText("-451.66");
  await expect(page.locator(".dashboard-kpi").first()).toBeInViewport({
    ratio: 1,
  });
  await expect(page.locator(".dashboard-kpi").nth(1)).toBeInViewport({
    ratio: 1,
  });
  await page.getByText("Filters and export", { exact: false }).first().click();
  await expect(page.getByLabel("P&L basis")).toBeVisible();
  await page.goto("/review");
  await expect(page.getByText(/Nothing needs attention/)).toBeVisible();
  await expect(page.getByTestId("ask-agent")).toHaveCount(0);
  await page.goto("/transactions");
  await expect(page).toHaveTitle("Transactions · TradeLedger");
  await page.getByText("Trade details").first().click();
  await expect(page.getByText(/Quantity .*Price/).first()).toBeVisible();
  await page.getByRole("button", { name: "Show full table" }).click();
  await expect(page.getByRole("table", { name: "Transactions" })).toBeVisible();
  await page.getByRole("button", { name: "Show compact list" }).click();
  await page
    .getByRole("link", { name: /View source for AXON.*row 2,/ })
    .press("Enter");
  await expect(page).toHaveTitle("Import row 2 · TradeLedger");
  await expect(page.getByTestId("import-row-detail")).toContainText("AXON");
  await page.goBack();
  await expect(page).toHaveTitle("Transactions · TradeLedger");
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "Open dashboard" }),
  ).toBeInViewport();
  await page.goto("/imports");
  await page.getByLabel("CSV files", { exact: true }).setInputFiles(file);
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText(
    "New files: 0. Already imported: 1.",
  );
  const changes = page.getByRole("region", { name: "Import changes" });
  await expect(changes).toContainText("0 executions changed");
  await expect(changes).toContainText("SIM-A · USD");
  await expect(changes.locator("dd")).toHaveText("Unavailable");
  const next = buildExecutionTable([
    executionRow({
      ClientAccountID: "SIM-B",
      AssetClass: "STK",
      Symbol: "XYZ",
      UnderlyingSymbol: "XYZ",
      Conid: "555",
      CurrencyPrimary: "ZAR",
      TradeDate: "2026-09-30",
      DateTime: "2026-09-30 10:00:00",
      Quantity: "1",
      TradePrice: "10",
      NetCash: "-10",
      FifoPnlRealized: "0",
      "Notes/Codes": "O",
      IBOrderID: "XYZ-1",
      BrokerageOrderID: "XYZ-1",
      IBExecID: "X1",
      TradeID: "XYZ1",
      Multiplier: "1",
    }),
  ]);
  await page
    .getByLabel("CSV files", { exact: true })
    .setInputFiles([
      file,
      { ...file, name: "next.csv", buffer: Buffer.from(next) },
    ]);
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText(
    "New files: 1. Already imported: 1.",
  );
  await expect(changes).toContainText("1 execution changed");
  await expect(
    changes.locator("dl div").filter({ hasText: "SIM-B" }).locator("dd"),
  ).toHaveText("0.00");
  const active = (await (await request.get("/api/imports")).json()).buildId;
  await page.getByRole("link", { name: "Compare retained builds" }).click();
  const evidence = page.getByRole("link", { name: /row 2 .new tab/ }).first();
  const opened = page.waitForEvent("popup");
  await evidence.click();
  const source = await opened;
  await expect(source.getByTestId("import-row-detail")).toContainText("XYZ");
  await source.close();
  await expect(page.getByText("Execution changes (1)")).toBeVisible();
  expect((await (await request.get("/api/imports")).json()).buildId).toBe(
    active,
  );

  await page.goto("/dashboard?account=SIM-A&currency=ZAR");
  await expect(page.locator(".position-controls")).not.toHaveAttribute(
    "open",
    "",
  );
  await expect(page.getByText(/SIM-A has no ZAR activity/)).toBeVisible();
  await page.goto("/dashboard?account=GONE");
  await expect(page.getByText(/GONE is absent/)).toBeVisible();
  await page.goto("/dashboard/open-positions");
  await expect(page.getByText("No open holdings in USD.")).toBeVisible();
  await expect(page.getByText("Reset position filters")).toHaveCount(0);
  await page.getByRole("link", { name: "View ZAR holdings" }).click();
  await expect(
    page.getByRole("table", { name: "Open positions", exact: true }),
  ).toContainText("XYZ");
  await page.goto("/dashboard/reports");
  await expect(page.getByText("Trading report", { exact: true })).toBeVisible();
  await expect(page.locator(".position-controls summary")).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".position-controls")).toBeHidden();
  await expect(page.getByText("Trading report", { exact: true })).toBeVisible();
});
