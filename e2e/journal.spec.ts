import { Buffer } from "node:buffer";
import { expect, type Page, test } from "./fixtures.js";
import { createGate } from "./gate.js";
import {
  buildExecutionTable,
  executionRow,
  fixtures,
  type ExecutionFields,
} from "../test/fixtures/scenarios.js";

/**
 * End-to-end acceptance for the journal/import/ledger/review UI. Every test
 * in this file shares one server and one throwaway data dir, so the scenario
 * runs serially and later steps build on earlier imports. Other files are isolated.
 */
test.describe.configure({ mode: "serial" });

const CSV = { name: "spread.csv", mimeType: "text/csv" };

function csvFile(name: string, bytes: Uint8Array) {
  return { name, mimeType: "text/csv", buffer: Buffer.from(bytes) };
}

function optionLeg(
  order: string,
  tradeId: string,
  overrides: Partial<ExecutionFields> = {},
): ExecutionFields {
  return executionRow({
    ClientAccountID: "SIM-Z",
    AssetClass: "OPT",
    Symbol: "TEST",
    UnderlyingSymbol: "TEST",
    Conid: `9${overrides.Strike ?? "100"}${overrides["Put/Call"] ?? "C"}${(
      overrides.Expiry ?? "2026-12-18"
    ).replaceAll("-", "")}`,
    CurrencyPrimary: "USD",
    TradeDate: overrides.TradeDate ?? "2026-09-03",
    DateTime: `${overrides.TradeDate ?? "2026-09-03"} 10:00:00`,
    Quantity: overrides.Quantity ?? "+1",
    TradePrice: overrides.TradePrice ?? "2",
    NetCash: overrides.NetCash ?? "-200",
    "Notes/Codes": overrides["Notes/Codes"] ?? "O",
    IBOrderID: order,
    BrokerageOrderID: order,
    IBExecID: `EXEC-${tradeId}`,
    TradeID: tradeId,
    Expiry: overrides.Expiry ?? "2026-12-18",
    Strike: overrides.Strike ?? "100",
    "Put/Call": overrides["Put/Call"] ?? "C",
    Multiplier: overrides.Multiplier ?? "100",
    ...overrides,
  });
}

async function confirmImport(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.goto("/imports");
  await page.getByLabel("CSV files").setInputFiles(files);
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText("complete", {
    timeout: 30_000,
  });
}

test("journal shows the no-active-build state before any import", async ({
  page,
}) => {
  await page.goto("/journal");
  await expect(page.getByText("No active build")).toBeVisible();
});

test("imports a Flex CSV and renders the AXON journal row", async ({ page }) => {
  await page.goto("/journal");
  await page.getByRole("link", { name: "Journal" }).click();
  await page.getByRole("link", { name: "Imports" }).click();
  await page
    .getByLabel("CSV files")
    .setInputFiles({ ...CSV, buffer: Buffer.from(fixtures.spread) });
  await page.getByRole("button", { name: "Confirm import" }).click();
  await expect(page.getByTestId("import-result")).toContainText("complete", {
    timeout: 30_000,
  });
  await page.getByRole("link", { name: "Journal" }).click();

  const row = page.getByRole("row").filter({ hasText: "AXON" });
  await expect(row).toContainText("-451.66");
  await expect(row.locator('[data-column="debitCredit"]')).toContainText(
    "-284.50",
  );
  await expect(row.locator('[data-column="closeDate"]')).toContainText(
    "2026-09-25",
  );
  await expect(row.locator('[data-column="status"]')).toContainText("Closed");
});

test("journal deep link loads directly", async ({ page }) => {
  await page.goto("/journal");
  await expect(page.getByRole("row").filter({ hasText: "AXON" })).toContainText(
    "-451.66",
  );
});

test("duplicate upload adds no extra strategy row", async ({ page }) => {
  await confirmImport(page, [
    { ...CSV, buffer: Buffer.from(fixtures.spread) },
  ]);
  await expect(page.getByTestId("import-result")).toContainText(
    "Already imported",
  );
  await page.getByRole("link", { name: "Journal" }).click();
  await expect(
    page.getByRole("row").filter({ hasText: "AXON" }),
  ).toHaveCount(1);
});

test("drills from a strategy allocation to the source import row", async ({
  page,
}) => {
  await page.goto("/journal");
  await page.getByRole("link", { name: /AXON/ }).first().click();
  await page.getByRole("tab", { name: "Lots" }).click();
  const lots = page.getByRole("table", { name: "Lots", exact: true });
  await expect(lots.getByRole("link", { name: "View source" })).toHaveCount(2);
  await expect(
    lots.getByRole("link", { name: "View source" }).first(),
  ).toHaveAttribute("href", /row=6$/);
  await page.getByRole("tab", { name: "Allocations" }).click();
  await page.getByRole("link", { name: "View source" }).first().click();
  await expect(page.getByTestId("import-row-detail")).toBeVisible();
  await expect(page.getByTestId("import-row-detail")).toContainText("AXON");
});

test("multi-currency filter shows rows without a global summed P/L", async ({
  page,
}) => {
  const rows = buildExecutionTable([
    optionLeg("USD-OPEN", "T-U", {
      Symbol: "USDX",
      UnderlyingSymbol: "USDX",
      Conid: "6010001",
      CurrencyPrimary: "USD",
      Quantity: "+1",
      NetCash: "-1000",
      TradePrice: "10",
    }),
    optionLeg("EUR-OPEN", "T-E", {
      Symbol: "EURO",
      UnderlyingSymbol: "EURO",
      Conid: "6020001",
      CurrencyPrimary: "EUR",
      Quantity: "+1",
      NetCash: "-900",
      TradePrice: "9",
    }),
  ]);
  await confirmImport(page, [csvFile("mixed.csv", rows)]);
  await page.getByRole("link", { name: "Journal" }).click();
  await expect(page.getByTestId("journal-total")).toHaveCount(0);
  await page.getByLabel("Currency").selectOption("EUR");
  await expect(page.getByRole("row").filter({ hasText: "EURO" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "USDX" })).toHaveCount(
    0,
  );
  await page.getByLabel("Currency").selectOption("");
});

test("unknown P/L displays Unavailable, never zero", async ({ page }) => {
  const rows = buildExecutionTable([
    optionLeg("NULL-OPEN", "T-N1", {
      Symbol: "NULLA",
      UnderlyingSymbol: "NULLA",
      Conid: "7000100",
      Quantity: "-1",
      "Put/Call": "P",
      Strike: "100",
      NetCash: "500",
      TradePrice: "5",
      "Notes/Codes": "O",
    }),
    optionLeg("NULL-ASSIGN", "T-N2", {
      Symbol: "NULLA",
      UnderlyingSymbol: "NULLA",
      Conid: "7000100",
      Quantity: "+1",
      "Put/Call": "P",
      Strike: "100",
      NetCash: "0",
      TradePrice: "0",
      "Notes/Codes": "A",
    }),
  ]);
  await confirmImport(page, [csvFile("nulla.csv", rows)]);
  await page.getByRole("link", { name: "Journal" }).click();
  const row = page.getByRole("row").filter({ hasText: "NULLA" });
  await expect(row.locator('[data-column="brokerPnl"]')).toContainText(
    "Unavailable",
  );
  await expect(row.locator('[data-column="brokerPnl"]')).not.toContainText(
    "0.00",
  );
});

test("partial close shows status and expiry year, stock shows no year", async ({
  page,
}) => {
  const partial = buildExecutionTable([
    optionLeg("PART-ALL", "T-P1", {
      Symbol: "PART",
      UnderlyingSymbol: "PART",
      Conid: "6100001",
      Quantity: "+2",
      NetCash: "-200",
      TradePrice: "1",
      "Notes/Codes": "O",
    }),
    optionLeg("PART-ALL", "T-P2", {
      Symbol: "PART",
      UnderlyingSymbol: "PART",
      Conid: "6100001",
      Quantity: "-1",
      NetCash: "150",
      TradePrice: "1.5",
      TradeDate: "2026-09-10",
      "Notes/Codes": "C",
    }),
  ]);
  const expiry = buildExecutionTable([
    optionLeg("YEAR-OPEN", "T-Y1", {
      Symbol: "YEAR27",
      UnderlyingSymbol: "YEAR27",
      Conid: "6200001",
      Quantity: "+1",
      NetCash: "-1000",
      TradePrice: "10",
      Expiry: "2027-01-15",
      "Notes/Codes": "O",
    }),
  ]);
  const stock = buildExecutionTable([
    executionRow({
      ClientAccountID: "SIM-Z",
      AssetClass: "STK",
      Symbol: "STOCK",
      UnderlyingSymbol: "STOCK",
      Conid: "6300001",
      CurrencyPrimary: "USD",
      TradeDate: "2026-09-03",
      DateTime: "2026-09-03 10:00:00",
      Quantity: "+100",
      TradePrice: "20",
      NetCash: "-2000",
      "Notes/Codes": "O",
      IBOrderID: "STK-OPEN",
      BrokerageOrderID: "STK-OPEN",
      IBExecID: "EXEC-STK-1",
      TradeID: "T-S1",
      Multiplier: "1",
    }),
  ]);
  await confirmImport(page, [
    csvFile("partial.csv", partial),
    csvFile("expiry.csv", expiry),
    csvFile("stock.csv", stock),
  ]);
  await page.getByRole("link", { name: "Journal" }).click();

  const partialRow = page.getByRole("row").filter({ hasText: "PART" });
  await expect(partialRow.locator('[data-column="status"]')).toContainText(
    "Partially",
  );

  const expiryRow = page.getByRole("row").filter({ hasText: "YEAR27" });
  await expect(expiryRow.locator('[data-column="year"]')).toContainText("2027");

  const stockRow = page.getByRole("row").filter({ hasText: "STOCK" });
  await expect(stockRow.locator('[data-column="year"]')).toContainText("—");
});

test("mixed-expiry strategies show Mixed and actual dates in detail", async ({
  page,
}) => {
  const mixed = buildExecutionTable([
    optionLeg("MIX-OPEN", "T-MIX1", {
      Symbol: "MIXEXP",
      UnderlyingSymbol: "MIXEXP",
      Conid: "6400001",
      Expiry: "2026-12-18",
      Quantity: "+1",
      NetCash: "-200",
      TradePrice: "2",
      "Notes/Codes": "O",
    }),
    optionLeg("MIX-OPEN", "T-MIX2", {
      Symbol: "MIXEXP",
      UnderlyingSymbol: "MIXEXP",
      Conid: "6400002",
      Expiry: "2027-01-15",
      Strike: "110",
      Quantity: "-1",
      NetCash: "150",
      TradePrice: "1.5",
      "Notes/Codes": "O",
    }),
  ]);
  await confirmImport(page, [csvFile("mixed-expiry.csv", mixed)]);
  await page.getByRole("link", { name: "Journal" }).click();

  const row = page.getByRole("row").filter({ hasText: "MIXEXP" });
  await expect(row.locator('[data-column="expiry"]')).toContainText("Mixed");
  await expect(row.locator('[data-column="year"]')).toContainText("—");

  await row.getByRole("link", { name: /MIXEXP/ }).click();
  const dates = page.getByTestId("actual-expiries");
  await expect(dates).toContainText("2026-12-18");
  await expect(dates).toContainText("2027-01-15");
});

test("notes and stop loss survive a full rebuild", async ({ page }) => {
  await page.goto("/review");
  await page.getByLabel("What do you want to do?").selectOption("notes");
  await page.getByLabel("Notes").fill("first note");
  await page.getByRole("button", { name: "Save note" }).click();
  const first = await page.getByTestId("decision-result").textContent();
  const firstSequence = Number(/decision #(\d+)/.exec(first ?? "")?.[1]);
  await expect(page.getByTestId("revision-history")).toContainText(
    "first note",
  );
  await page.reload();
  await expect(page.getByTestId("revision-history")).toContainText(
    "first note",
  );

  await page.getByLabel("What do you want to do?").selectOption("stop_loss");
  await page.getByLabel("Stop loss price").fill("1.25");
  await page.getByRole("button", { name: "Save stop price" }).click();
  const second = await page.getByTestId("decision-result").textContent();
  const secondSequence = Number(/decision #(\d+)/.exec(second ?? "")?.[1]);
  expect(secondSequence).toBeGreaterThan(firstSequence);

  await page.getByRole("link", { name: "Maintenance" }).click();
  await page.getByRole("button", { name: "Rebuild full" }).click();
  await expect(page.getByTestId("job-status")).toContainText("complete", {
    timeout: 30_000,
  });

  await page.getByRole("link", { name: "Review" }).click();
  await page.getByLabel("What do you want to do?").selectOption("notes");
  await page.getByLabel("Notes").fill("after rebuild");
  await page.getByRole("button", { name: "Save note" }).click();
  const third = await page.getByTestId("decision-result").textContent();
  const thirdSequence = Number(/decision #(\d+)/.exec(third ?? "")?.[1]);
  // Decisions were retained across the rebuild, so the water mark kept rising.
  expect(thirdSequence).toBeGreaterThan(secondSequence);
});

test("financially consequential decisions preview before confirmation", async ({
  page,
}) => {
  await page.goto("/review");
  await page.getByLabel("What do you want to do?").selectOption("import_exclusion");
  await page.getByLabel("Import").selectOption({ label: "spread.csv" });
  await page.getByRole("button", { name: "Preview change" }).click();
  const preview = page.getByTestId("decision-preview");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("spread.csv");
  await page.getByRole("button", { name: "Confirm change" }).click();
  await expect(page.getByTestId("decision-result")).toContainText("Saved");
});

test("a stale write is rejected and can be refreshed", async ({ page }) => {
  await page.goto("/review");
  await page.getByLabel("What do you want to do?").selectOption("notes");
  await page.getByLabel("Notes").fill("prime the watermark");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByTestId("decision-result")).toContainText("Saved");

  // A concurrent append moves the server watermark out from under the editor.
  const strategyId = await page.evaluate(async () => {
    const response = await fetch("/api/journal?pageSize=100");
    const body = (await response.json()) as {
      items: Array<{ id: string; description: string }>;
    };
    return body.items.find((item) => item.description.includes("AXON"))?.id;
  });
  await page.evaluate(async (id) => {
    await fetch("/api/decisions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "notes",
        clientRequestId: `out-of-band-${Date.now()}`,
        sources: [],
        strategyIds: [id],
        supersedesId: null,
        author: "test",
        payload: { strategyId: id, text: "out of band" },
      }),
    });
  }, strategyId);

  await page.getByLabel("Notes").fill("stale attempt");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("alert")).toContainText("Inputs changed");

  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByTestId("decision-result")).toContainText("Saved");
});

test("the journal reports a stale build after inputs change", async ({
  page,
}) => {
  await page.goto("/review");
  const strategyId = await page.evaluate(async () => {
    const response = await fetch("/api/journal?pageSize=100");
    const body = (await response.json()) as {
      items: Array<{ id: string; description: string }>;
    };
    return body.items.find((item) => item.description.includes("AXON"))?.id;
  });
  await page.evaluate(async (id) => {
    await fetch("/api/decisions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "notes",
        clientRequestId: `stale-${Date.now()}`,
        sources: [],
        strategyIds: [id],
        supersedesId: null,
        author: "test",
        payload: { strategyId: id, text: "make stale" },
      }),
    });
  }, strategyId);

  await page.goto("/journal");
  await expect(page.getByTestId("build-stale")).toBeVisible();
});

test("shows a loading state while the journal is fetched", async ({ page }) => {
  const requested = createGate();
  const release = createGate();
  await page.route("**/api/journal**", async (route) => {
    requested.open();
    await release.wait;
    await route.continue();
  });
  try {
    await page.goto("/journal");
    await requested.wait;
    await expect(page.getByTestId("journal-loading")).toBeVisible();
    release.open();
    await expect(page.getByTestId("journal-loading")).toBeHidden({
      timeout: 10_000,
    });
  } finally {
    release.open();
  }
});

test("shows a failure state with a retry", async ({ page }) => {
  await page.route("**/api/journal**", async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ code: "INTERNAL_ERROR", message: "boom" }),
    });
  });
  await page.goto("/journal");
  await expect(page.getByRole("alert")).toContainText("boom");
  await page.unroute("**/api/journal**");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("row").filter({ hasText: "AXON" })).toBeVisible();
});

test("decision validation failure shows a focused error summary", async ({
  page,
}) => {
  await page.goto("/review");
  await page.getByLabel("What do you want to do?").selectOption("notes");
  await page.getByLabel("Notes").fill("");
  await page.getByRole("button", { name: "Save note" }).click();
  const summary = page.getByTestId("error-summary");
  await expect(summary).toBeVisible();
  await expect(summary).toBeFocused();
});

test("keyboard focus reaches the labelled CSV file input", async ({ page }) => {
  await page.goto("/imports");
  const input = page.getByLabel("CSV files");
  await expect(input).toBeVisible();
  await input.focus();
  await expect(input).toBeFocused();
});

test("imports same-origin directly from the browser", async ({ page }) => {
  const csv = Buffer.from(
    buildExecutionTable([
      optionLeg("BROWSER-OPEN", "T-BROWSER", {
        Symbol: "BROWSERX",
        UnderlyingSymbol: "BROWSERX",
        Conid: "6550001",
        Quantity: "+1",
        NetCash: "-250",
        TradePrice: "2.5",
        "Notes/Codes": "O",
      }),
    ]),
  ).toString("utf8");

  await page.goto("/imports");
  const result = await page.evaluate(async (bytes) => {
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "text/csv" }), "browser.csv");
    const preview = await fetch("/api/imports/preview?timezone=UTC", {
      method: "POST",
      body: form,
    });
    const previewBody = (await preview.json()) as {
      previews: Array<{ id: string }>;
    };
    const commit = await fetch(
      `/api/imports/${previewBody.previews[0]?.id}/commit`,
      { method: "POST" },
    );
    const commitBody = (await commit.json()) as { duplicate: boolean };
    return {
      previewStatus: preview.status,
      commitStatus: commit.status,
      duplicate: commitBody.duplicate,
    };
  }, csv);

  expect(result.previewStatus).toBe(201);
  expect(result.commitStatus).toBe(200);
  expect(result.duplicate).toBe(false);
});

test("static fallback serves the SPA but leaves unknown API routes as JSON", async ({
  request,
}) => {
  const deep = await request.get("/review");
  expect(deep.status()).toBe(200);
  expect(deep.headers()["content-type"]).toContain("text/html");

  const api = await request.get("/api/does-not-exist");
  expect(api.status()).toBe(404);
  expect(api.headers()["content-type"]).toContain("application/json");
  expect(await api.json()).toMatchObject({ code: "NOT_FOUND" });

  const asset = await request.get("/assets/missing.js");
  expect(asset.status()).toBe(404);
  expect(asset.headers()["content-type"]).toContain("application/json");
});

test("confirm import stays disabled until a file is chosen", async ({
  page,
}) => {
  await page.goto("/imports");
  await expect(
    page.getByRole("button", { name: "Confirm import" }),
  ).toBeDisabled();
  await page
    .getByLabel("CSV files")
    .setInputFiles({ ...CSV, buffer: Buffer.from(fixtures.spread) });
  await expect(
    page.getByRole("button", { name: "Confirm import" }),
  ).toBeEnabled();
  await expect(page.getByLabel("Selected files")).toContainText("spread.csv");
});

test("journal search narrows rows and offers a way back", async ({ page }) => {
  await page.goto("/journal");
  const rows = page.getByRole("table", { name: "Journal" }).getByRole("row");
  await expect(rows.filter({ hasText: "AXON" }).first()).toBeVisible();
  const before = await rows.count();

  await page.getByLabel("Search strategies").fill("AXON");
  await expect(rows.filter({ hasText: "AXON" }).first()).toBeVisible();
  await expect(page.getByTestId("journal-no-matches")).toHaveCount(0);

  await page.getByLabel("Search strategies").fill("no-such-symbol-zzz");
  await expect(page.getByTestId("journal-no-matches")).toBeVisible();

  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(before);
});

test("journal columns sort with aria-sort feedback", async ({ page }) => {
  await page.goto("/journal");
  const header = page.getByRole("columnheader", { name: /Debit \/ credit/ });
  await expect(header).toHaveAttribute("aria-sort", "none");
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "ascending");
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "descending");
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "none");
});

test("strategy tabs are operable with the arrow keys", async ({ page }) => {
  await page.goto("/journal");
  await page.getByRole("link", { name: /AXON/ }).first().click();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole("tab", { name: "History" })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  const summary = page.getByRole("tab", { name: "Summary" });
  await summary.focus();
  await page.keyboard.press("ArrowRight");
  const allocations = page.getByRole("tab", { name: "Allocations" });
  await expect(allocations).toHaveAttribute("aria-selected", "true");
  await expect(allocations).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("tab", { name: "History" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("rollback requires an explicit confirmation", async ({
  page,
  request,
  baseURL,
}) => {
  for (const mode of ["full", "projection"]) {
    const response = await request.post("/api/builds", {
      headers: { origin: baseURL! },
      data: { mode },
    });
    const { jobId } = await response.json();
    await expect
      .poll(
        async () =>
          (await (await request.get(`/api/jobs/${jobId}`)).json()).job.status,
      )
      .toBe("complete");
  }
  await page.goto("/maintenance");
  const picker = page.getByRole("combobox", { name: "Build to restore" });
  await expect(page.getByRole("button", { name: "Rollback" })).toBeDisabled();
  const previous = picker.locator("option:not([disabled])").last();
  const buildId = await previous.getAttribute("value");
  expect(buildId).toBeTruthy();
  await picker.selectOption(buildId!);
  await page.getByRole("button", { name: "Rollback" }).click();
  await expect(
    page.getByRole("button", { name: "Confirm rollback" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Keep current build" }).click();
  await expect(
    page.getByRole("button", { name: "Confirm rollback" }),
  ).toHaveCount(0);
});

test("Berkshire aliases find the journal entry while transactions retain the contract symbol", async ({ page }) => {
  const symbol = "BRK B  261218C00500000";
  await confirmImport(page, [csvFile("berkshire.csv", buildExecutionTable([
    optionLeg("BRK-NORMALIZE", "BRK-NORMALIZE-1", {
      Symbol: symbol,
      UnderlyingSymbol: "BRK B",
      Conid: "999500",
      Strike: "500",
      TradeDate: "2020-01-02",
    }),
  ]))]);
  await page.goto("/journal");
  for (const alias of ["BRK B", "BRK.B", "BRK-B"]) {
    await page.getByRole("searchbox", { name: "Search strategies" }).fill(alias);
    await expect(page.getByRole("link", { name: "BRK.B Dec18'26 500 Long Call", exact: true })).toBeVisible();
  }
  await page.goto("/transactions");
  const table = page.getByRole("table", { name: "Transactions", exact: true });
  await expect(table.getByRole("columnheader", { name: "Underlying", exact: true })).toBeVisible();
  const row = table.getByRole("row").filter({ has: page.getByRole("cell", { name: symbol, exact: true }) });
  await expect(row.getByRole("cell", { name: symbol, exact: true })).toBeVisible();
  await expect(row.getByRole("cell", { name: "BRK.B", exact: true })).toBeVisible();
});

test("browses retained rows beyond the first hundred on a phone", async ({ page }) => {
  const rows = Array.from({ length: 106 }, (_, i) =>
    optionLeg(`PAGE-${i}`, `PAGE-${i}`),
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await confirmImport(page, [csvFile("paged.csv", buildExecutionTable(rows))]);
  await page.getByRole("row").filter({ hasText: "paged.csv" })
    .getByRole("link", { name: "View rows" }).click();
  await page.getByRole("link", { name: "Next", exact: true }).click();
  await page.getByRole("link", { name: "Next", exact: true }).click();
  const rowLink = page.getByRole("link", { name: /^Row \d+$/ }).last();
  const label = await rowLink.innerText();
  await rowLink.click();
  await expect(page.getByTestId("import-row-detail")).toContainText(label.replace("Row", "Import row"));
  await page.getByRole("link", { name: "Browse source rows" }).click();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();

  const menu = page.getByRole("button", { name: "Menu", exact: true });
  await menu.click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole("link", { name: "Transactions", exact: true }).click();
  await page.getByRole("link", { name: "Next", exact: true }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await page.getByRole("link", { name: "View source" }).last().click();
  await expect(page.getByTestId("import-row-detail")).toBeVisible();
});

test("searches and ranks the full journal and restores a filtered page on Back", async ({
  page,
}) => {
  const rows = Array.from({ length: 150 }, (_, i) => {
    const symbol = i === 149 ? "GLOBALNEEDLE" : `GLOBAL${i}`;
    const contract = {
      Symbol: symbol,
      UnderlyingSymbol: symbol,
      Conid: String(800000 + i),
      CurrencyPrimary: i === 149 ? "GBP" : "USD",
    };
    return [
      optionLeg(`GLOBAL-OPEN-${i}`, `GLOBAL-O-${i}`, {
        ...contract,
        TradeDate: i === 149 ? "2026-09-10" : "2026-09-01",
        TradePrice: "10.123456789",
      }),
      optionLeg(`GLOBAL-CLOSE-${i}`, `GLOBAL-C-${i}`, {
        ...contract,
        TradeDate: "2026-09-11",
        Quantity: "-1",
        NetCash: String(200 + i),
        FifoPnlRealized: String(i),
        "Notes/Codes": "C",
      }),
    ];
  }).flat();
  await confirmImport(page, [
    csvFile("large-journal.csv", buildExecutionTable(rows)),
  ]);
  await page.goto("/journal");
  const search = page.getByLabel("Search strategies");
  await search.fill("GLOBALNEEDLE");
  const needle = page.getByRole("link", { name: /GLOBALNEEDLE/ });
  await expect(needle).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(needle).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[data-column="brokerPnl"]')).toContainText("GBP");
  await needle.click();
  await page.getByRole("tab", { name: "Lots", exact: true }).click();
  await expect(
    page.getByText("No linked closing lots for this strategy."),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Allocations", exact: true }).click();
  const evidence = page.getByRole("table", {
    name: "Allocations",
    exact: true,
  });
  await expect(evidence.getByRole("link", { name: "View source" })).toHaveCount(
    2,
  );
  await evidence.getByRole("link", { name: "View source" }).first().click();
  await expect(page.getByTestId("import-row-detail")).toContainText(
    "GLOBALNEEDLE",
  );
  await page.goBack();
  await page.goBack();
  // The phone layout is a card list with a "Sort by" menu; the column
  // headers and table rows below belong to the wide layout.
  await expect(
    page.getByRole("list", { name: "Journal", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Journal", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByLabel("Currency", { exact: true }).selectOption("GBP");
  await page.getByLabel("Status", { exact: true }).selectOption("closed");
  await expect(page.getByRole("status")).toContainText("1 matching strategy");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await search.fill("GLOBAL");
  const sort = page.getByRole("button", { name: /Broker realized P.L/ });
  await sort.click();
  await sort.click();
  const table = page.getByRole("table", { name: "Journal", exact: true });
  await expect(table.locator("tbody tr").first()).toContainText("GLOBALNEEDLE");
  await expect(page.getByRole("status")).toContainText(
    "150 matching strategies",
  );
  await page.getByRole("link", { name: "Next", exact: true }).click();
  await expect(table.locator("tbody tr")).toHaveCount(50);
  const url = page.url();
  const first = table.getByRole("link").first();
  const label = await first.innerText();
  await first.click();
  await page.goBack();
  await expect(page).toHaveURL(url);
  await expect(search).toHaveValue("GLOBAL");
  await expect(table.getByRole("link").first()).toHaveText(label);
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
});

test("preserves fill precision in the ledger and the matching analysis drilldown", async ({
  page,
}) => {
  // Oldest first, as the ledger was ordered when this page was chosen.
  await page.goto("/transactions?sort=date&order=asc&page=2");
  const ledger = page.getByRole("table", { name: "Transactions", exact: true });
  const fill = ledger
    .getByRole("row")
    .filter({ hasText: "10.123456789" })
    .first();
  await expect(fill).toBeVisible();
  await expect(fill.getByRole("link", { name: "View source" })).toHaveAttribute(
    "href",
    /row=\d+/,
  );
  await page.goto(
    "/dashboard/analysis?kind=transactions&currency=GBP&symbol=GLOBALNEEDLE&preset=all&section=transactions",
  );
  const details = page.getByRole("table", { name: "Transaction details" });
  await expect(
    details.getByRole("cell", { name: "10.123456789", exact: true }),
  ).toBeVisible();
});

test("the transactions ledger opens newest first and keeps search, filters and sort in the URL", async ({
  page,
}) => {
  await page.goto("/transactions");
  const table = page.getByRole("table", { name: "Transactions", exact: true });
  const count = page.getByTestId("transactions-count");
  await expect(
    table.getByRole("columnheader", { name: /Date/ }),
  ).toHaveAttribute("aria-sort", "descending");
  await expect(
    table.getByRole("columnheader", { name: /Commission/ }),
  ).toBeVisible();
  await expect(count).toHaveText(/^[\d,]+ transactions$/);

  await page.getByLabel("Search transactions").fill("GLOBALNEEDLE");
  await expect(count).toHaveText("2 matching transactions");
  await page.getByLabel("Side", { exact: true }).selectOption("sell");
  await expect(count).toHaveText("1 matching transaction");
  await expect(page).toHaveURL(/q=GLOBALNEEDLE/);
  await expect(page).toHaveURL(/side=sell/);

  await page.reload();
  await expect(page.getByLabel("Search transactions")).toHaveValue(
    "GLOBALNEEDLE",
  );
  await expect(table.locator("tbody tr")).toHaveCount(1);

  await page.getByRole("button", { name: "Clear filters" }).click();
  const quantity = table.getByRole("columnheader", { name: /Quantity/ });
  await quantity.getByRole("button").click();
  await expect(quantity).toHaveAttribute("aria-sort", "descending");
  await expect(page).toHaveURL(/sort=quantity&order=desc/);
  await page.getByRole("link", { name: "Next", exact: true }).click();
  await expect(page).toHaveURL(/sort=quantity&order=desc&page=2/);
});

test("the journal opens newest first and filters by underlying and type from the URL", async ({
  page,
}) => {
  await page.goto("/journal");
  const count = page.locator(".toolbar-count");
  await expect(
    page.getByRole("columnheader", { name: /Open date/ }),
  ).toHaveAttribute("aria-sort", "descending");
  await page
    .getByLabel("Underlying", { exact: true })
    .selectOption("GLOBALNEEDLE");
  await expect(count).toHaveText("1 matching strategy");
  await expect(page).toHaveURL(/underlying=GLOBALNEEDLE/);
  await page.reload();
  await expect(page.getByLabel("Underlying", { exact: true })).toHaveValue(
    "GLOBALNEEDLE",
  );
  await expect(count).toHaveText("1 matching strategy");
  const type = await page
    .getByRole("table", { name: "Journal", exact: true })
    .locator('tbody [data-column="type"]')
    .innerText();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page
    .getByLabel("Strategy type", { exact: true })
    .selectOption({ label: type });
  await expect(count).toHaveText(/matching strateg/);
  await expect(page).toHaveURL(/type=/);
});

test("a trader adds a note on the strategy page and keeps the text when saving fails", async ({
  page,
}) => {
  await page.goto("/journal?q=GLOBALNEEDLE");
  await page.getByRole("link", { name: /GLOBALNEEDLE/ }).click();
  const form = page.getByTestId("strategy-note-form");
  const note = form.getByLabel("Note", { exact: true });
  // No kind picker and no identifiers: the form is already about this trade.
  await expect(page.getByLabel("What do you want to do?")).toHaveCount(0);
  await note.fill("Held through earnings");

  await page.route(
    "**/api/decisions",
    (route) =>
      route.fulfill({
        status: 500,
        json: { code: "INTERNAL_ERROR", message: "disk full" },
      }),
    { times: 1 },
  );
  await form.getByRole("button", { name: "Add note" }).click();
  await expect(form.getByRole("alert")).toContainText("disk full");
  await expect(note).toHaveValue("Held through earnings");

  await form.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByTestId("note-saved")).toBeVisible();
  await expect(page.getByTestId("strategy-notes")).toHaveText(
    "Held through earnings",
  );

  await page.getByText("Advanced corrections", { exact: true }).click();
  await expect(page.getByLabel("What do you want to do?")).toHaveValue(
    "group_explicit",
  );
  await expect(page.getByRole("option", { name: "Add a note" })).toHaveCount(
    0,
  );
});

test("a trader tags a trade, sees the tags on its journal row and filters by one", async ({
  page,
}) => {
  await page.goto("/journal?q=GLOBALNEEDLE");
  await page.getByRole("link", { name: /GLOBALNEEDLE/ }).click();
  const form = page.getByTestId("strategy-tags-form");
  const setup = form.getByLabel("Setup", { exact: true });
  await setup.fill("Breakout");
  const mistakes = form.getByLabel("Mistake categories", { exact: true });
  await mistakes.fill("FOMO");
  await mistakes.press("Enter");
  await expect(form.getByRole("button", { name: "Remove fomo" })).toBeVisible();
  // A comma ends a tag, so a typed list becomes chips.
  await form.getByLabel("Tags", { exact: true }).fill("Earnings, swing,");
  await expect(
    form.getByRole("button", { name: "Remove earnings" }),
  ).toBeVisible();
  await expect(form.getByRole("button", { name: "Remove swing" })).toBeVisible();

  await page.route(
    "**/api/decisions",
    (route) =>
      route.fulfill({
        status: 500,
        json: { code: "INTERNAL_ERROR", message: "disk full" },
      }),
    { times: 1 },
  );
  await form.getByRole("button", { name: "Save tags" }).click();
  await expect(form.getByRole("alert")).toContainText("disk full");
  await expect(setup).toHaveValue("Breakout");
  await expect(form.getByRole("button", { name: "Remove fomo" })).toBeVisible();

  await form.getByRole("button", { name: "Save tags" }).click();
  await expect(page.getByTestId("tags-saved")).toBeVisible();
  await expect(page.getByTestId("tags-rebuild-note")).toContainText(
    "after the next rebuild",
  );
  await expect(
    page
      .getByTestId("tags-rebuild-note")
      .getByRole("button", { name: "Rebuild journal" }),
  ).toBeVisible();

  // The labels are stored lower-cased and shown on the journal row.
  await page.goto("/journal?q=GLOBALNEEDLE");
  const chips = page
    .getByRole("table", { name: "Journal", exact: true })
    .getByTestId("journal-tags");
  await expect(chips).toContainText("breakout");
  await expect(chips).toContainText("fomo");
  await expect(chips).toContainText("earnings");

  await page.goto("/journal");
  await page.getByLabel("Tag", { exact: true }).selectOption("earnings");
  await expect(page).toHaveURL(/tag=earnings/);
  await expect(page.locator(".toolbar-count")).toHaveText(
    "1 matching strategy",
  );
  await expect(
    page.getByRole("link", { name: /GLOBALNEEDLE/ }),
  ).toBeVisible();

  // The editor reopens with what was saved.
  await page.getByRole("link", { name: /GLOBALNEEDLE/ }).click();
  await expect(
    page.getByTestId("strategy-tags-form").getByLabel("Setup", { exact: true }),
  ).toHaveValue("breakout");
  await expect(
    page
      .getByTestId("strategy-tags-form")
      .getByRole("button", { name: "Remove swing" }),
  ).toBeVisible();
});
