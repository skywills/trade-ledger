import { buildExecutionTable, executionRow } from "../test/fixtures/scenarios.js";
import { expect, test, type APIRequestContext, type Page } from "./fixtures.js";

// The queue is a collapsed summary; choosing an underlying opens it on that one.
async function openConnections(page: Page, symbol: string) {
  await page.getByRole("button", { name: new RegExp(`^Review ${symbol}: `) }).click();
  return page.getByRole("region", { name: `${symbol} connection reviews`, exact: true });
}

async function importConnections(request: APIRequestContext, origin: string, symbol: string, overlapping = false) {
  const rows = ([
    ["shares", "STK", "1", "100", "-10000", "O", "1"],
    ["early", "OPT", "2", "-1", "100", "O", "2"],
    ["early-close", "OPT", "3", "1", "-50", "C", "2"],
    ["late", "OPT", "4", "-1", "100", "O", "3"],
  ] as const).map(([id, asset, day, quantity, cash, action, conid]) => executionRow({
    ClientAccountID: "A", CurrencyPrimary: "USD", AssetClass: asset,
    Symbol: asset === "OPT" ? `${symbol} CALL ${conid}` : symbol,
    UnderlyingSymbol: symbol, Conid: `${symbol}-${conid}`,
    TradeDate: `2024-06-0${overlapping && id === "late" ? "2" : day}`, DateTime: `2024-06-0${overlapping && id === "late" ? "2" : day} ${overlapping && id === "late" ? "13" : "12"}:00:00`,
    Quantity: quantity, NetCash: cash, IBExecID: `${symbol}-${id}`, IBOrderID: `${symbol}-${id}`,
    "Notes/Codes": action, Multiplier: asset === "OPT" ? "100" : "1",
    Expiry: asset === "OPT" ? "2024-06-21" : "",
    Strike: asset === "OPT" ? (conid === "2" ? "105" : "110") : "",
    "Put/Call": asset === "OPT" ? "C" : "",
  }));
  const headers = { Origin: origin };
  const imported = await request.post("/api/imports/preview", {
    headers, multipart: { file: { name: `${symbol}.csv`, mimeType: "text/csv", buffer: Buffer.from(buildExecutionTable(rows)) } },
  });
  const { previews } = await imported.json();
  expect((await request.post(`/api/imports/${previews[0].id}/commit`, { headers })).ok()).toBe(true);
  const { jobId } = await (await request.post("/api/builds", { headers, data: { mode: "full" } })).json();
  await expect.poll(async () => (await (await request.get(`/api/jobs/${jobId}`)).json()).job.status).toBe("complete");
  return (await request.get("/api/lifecycles")).json();
}

test("batch review enforces earlier connections and recovers a lost save response in date order", async ({ page, request, baseURL }) => {
  const before = await importConnections(request, baseURL, "BATCH");
  const target = before.lifecycles.suggestions[0].candidateLifecycleIds[0];
  await page.goto("/lifecycles");
  const section = await openConnections(page, "BATCH");
  const rows = section.getByRole("checkbox");
  await expect(rows).toHaveCount(3); // select all plus two contract groups
  await expect(section.getByRole("listitem").nth(0)).toContainText("2024-06-02");
  await expect(section.getByRole("listitem").nth(1)).toContainText("2024-06-04");
  await rows.nth(2).check();
  await section.getByRole("button", { name: "Connect selected", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect BATCH connections" });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(rows.nth(2)).toBeChecked();
  const trigger = section.getByRole("button", { name: "Connect selected", exact: true });
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole("button", { name: "Confirm connections", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("earlier connection");
  expect((await (await request.get("/api/lifecycles")).json()).watermark).toBe(before.watermark);
  await dialog.getByRole("button", { name: "Close review", exact: true }).click();
  await section.getByRole("checkbox", { name: "Select all BATCH connections", exact: true }).check();
  await section.getByRole("button", { name: "Connect selected", exact: true }).click();
  await expect(dialog.getByLabel("Share lifecycle")).toHaveValue(target);
  let saves = 0;
  await page.route("**/api/decisions", async (route) => {
    saves++;
    if (saves === 2) {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort("failed");
    } else await route.fallback();
  });
  await dialog.getByRole("button", { name: "Confirm connections", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("status")).toContainText("1 of 2 connections resolved");
  await dialog.getByRole("button", { name: "Retry remaining connections", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("2 of 2 connections resolved");
  const after = await (await request.get("/api/lifecycles")).json();
  expect(after.watermark).toBe(before.watermark + 2);
  expect(after.lifecycles.suggestions).toHaveLength(0);
  expect(new Set(after.lifecycles.members.map((m: { lifecycleId: string }) => m.lifecycleId))).toEqual(new Set([target]));
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(section).not.toBeVisible();
});

test("selected connections can be kept separate with one confirmation", async ({ page, request, baseURL }) => {
  const before = await importConnections(request, baseURL, "SEPARATE");
  await page.goto("/lifecycles");
  const section = await openConnections(page, "SEPARATE");
  await section.getByRole("checkbox", { name: "Select all SEPARATE connections", exact: true }).check();
  await section.getByRole("button", { name: "Keep selected separate", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Keep SEPARATE connections separate" });
  await dialog.getByRole("button", { name: "Confirm separate trades", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("2 of 2 connections resolved");
  const after = await (await request.get("/api/lifecycles")).json();
  expect(after.watermark).toBe(before.watermark + 2);
  expect(after.lifecycles.suggestions).toHaveLength(0);
  const owners = new Map(after.lifecycles.members.map((m: { allocation: { executionKey: string }; lifecycleId: string }) => [m.allocation.executionKey, m.lifecycleId]));
  for (const member of before.lifecycles.members)
    expect(owners.get(member.allocation.executionKey)).toBe(member.lifecycleId);
});

test("grouped review and its confirmation fit a narrow Review page", async ({ page, request, baseURL }) => {
  await importConnections(request, baseURL, "MOBILE");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/review");
  const section = await openConnections(page, "MOBILE");
  await section.getByRole("checkbox", { name: "Select all MOBILE connections", exact: true }).check();
  await section.getByRole("button", { name: "Connect selected", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect MOBILE connections" });
  await expect(dialog.getByRole("button", { name: "Confirm connections", exact: true })).toBeVisible();
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: "/tmp/trade-ledger-batch-mobile.png" });
  await dialog.getByRole("button", { name: "Confirm connections", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("2 of 2 connections resolved");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(section).not.toBeVisible();
  await expect(page.getByText("No review issues in the active build. Nothing needs attention.")).toBeVisible();
});


test("overlapping connections remain available when the selection exceeds share coverage", async ({ page, request, baseURL }) => {
  const before = await importConnections(request, baseURL, "OVERLAP", true);
  await page.goto("/lifecycles");
  const section = await openConnections(page, "OVERLAP");
  await section.getByRole("checkbox", { name: "Select all OVERLAP connections", exact: true }).check();
  await section.getByRole("button", { name: "Connect selected", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect OVERLAP connections" });
  await dialog.getByRole("button", { name: "Confirm connections", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("No decisions were saved");
  // The error names the call that cannot be covered and why.
  await expect(dialog.getByRole("alert")).toContainText("can't be covered");
  await expect(dialog.getByRole("alert")).toContainText("still held the shares");
  await expect(dialog.getByRole("button", { name: "Retry remaining connections", exact: true })).toHaveCount(0);
  const after = await (await request.get("/api/lifecycles")).json();
  expect(after.watermark).toBe(before.watermark);
  expect(after.lifecycles.suggestions).toHaveLength(2);
  await dialog.getByRole("button", { name: "Close review", exact: true }).click();
  await expect(section.getByRole("checkbox")).toHaveCount(3);
});


test("a single connection leaves competing calls visible for an explicit separate decision", async ({ page, request, baseURL }) => {
  const before = await importConnections(request, baseURL, "SINGLE", true);
  await page.goto("/lifecycles");
  const section = await openConnections(page, "SINGLE");
  await section.getByRole("link", { name: "Review connection", exact: true }).first().click();
  await page.getByRole("button", { name: "Review connection", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Connect SINGLE trades" });
  await dialog.getByRole("button", { name: "Confirm connection", exact: true }).click();
  await expect(dialog).toContainText("Connection confirmed");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto("/lifecycles");
  await openConnections(page, "SINGLE");
  // The blocked call is recommended to be kept separate, naming the call holding the shares.
  await expect(section).toContainText("Keep separate");
  await expect(section).toContainText("still held the shares");
  await expect(section.getByRole("checkbox")).toHaveCount(2);
  await section.getByRole("checkbox", { name: "Select all SINGLE connections", exact: true }).check();
  await expect(section.getByRole("button", { name: "Connect selected", exact: true })).toBeDisabled();
  const after = await (await request.get("/api/lifecycles")).json();
  expect(after.watermark).toBe(before.watermark + 1);
  const pending = after.lifecycles.suggestions.filter((s: { callOpening: { executionKey: string } }) => s.callOpening.executionKey === "txn:A:exec:SINGLE-late");
  expect(pending).toHaveLength(1);
  expect(pending[0].candidateLifecycleIds).toEqual([]);
  await section.getByRole("button", { name: "Keep selected separate", exact: true }).click();
  const separate = page.getByRole("dialog", { name: "Keep SINGLE connections separate" });
  await separate.getByRole("button", { name: "Confirm separate trades", exact: true }).click();
  await expect(separate.getByRole("status")).toContainText("1 of 1 connections resolved");
  await separate.getByRole("button", { name: "Done", exact: true }).click();
  await expect(section).not.toBeVisible();
});

test("Advanced adjustments can reject a blocked connection without changing its trade ownership", async ({ page, request, baseURL }) => {
  const before = await importConnections(request, baseURL, "ADVANCED", true);
  const opening = before.lifecycles.suggestions.find((s: { callOpening: { executionKey: string } }) => s.callOpening.executionKey === "txn:A:exec:ADVANCED-early");
  const saved = await request.post("/api/decisions", {
    headers: { Origin: baseURL },
    data: {
      kind: "lifecycle_attachment", clientRequestId: "advanced-reserve-shares", author: "user", expectedWatermark: before.watermark,
      payload: { opening: opening.callOpening, targets: [{ lifecycleId: opening.candidateLifecycleIds[0], quantity: "-1" }] },
    },
  });
  expect(saved.status()).toBe(201);
  const { jobId } = await (await request.post("/api/builds", { headers: { Origin: baseURL }, data: { mode: "full" } })).json();
  await expect.poll(async () => (await (await request.get(`/api/jobs/${jobId}`)).json()).job.status).toBe("complete");
  const blocked = await (await request.get("/api/lifecycles")).json();
  const member = blocked.lifecycles.members.find((m: { allocation: { executionKey: string } }) => m.allocation.executionKey === "txn:A:exec:ADVANCED-late");
  await page.goto(`/lifecycles/${member.lifecycleId}`);
  await expect(page.getByText(/Still unconnected/)).toBeVisible();
  await page.getByText("Advanced adjustments", { exact: true }).click();
  await page.getByLabel("Reason to keep call independent").fill("Independent call position");
  const response = page.waitForResponse((r) => r.url().endsWith("/api/decisions") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Reject attachment and rebuild", exact: true }).click();
  expect((await response).status()).toBe(201);
  await expect(page.getByRole("status").filter({ hasText: "Decision saved and journal rebuilt" })).toBeVisible();
  const after = await (await request.get("/api/lifecycles")).json();
  expect(after.watermark).toBe(before.watermark + 2);
  expect(after.lifecycles.suggestions.some((s: { callOpening: { executionKey: string } }) => s.callOpening.executionKey === "txn:A:exec:ADVANCED-late")).toBe(false);
  expect(after.lifecycles.members).toEqual(blocked.lifecycles.members);
});

test("closing after a confirmed save leaves the decision saved and the background rebuild running", async ({ page, request, baseURL }) => {
  const before = await importConnections(request, baseURL, "CLOSE");
  await page.goto("/lifecycles");
  const section = await openConnections(page, "CLOSE");
  await section.getByRole("checkbox", { name: "Select all CLOSE connections", exact: true }).check();
  await section.getByRole("button", { name: "Connect selected", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect CLOSE connections" });

  let releaseBuild = () => {};
  const buildGate = new Promise<void>((resolve) => {
    releaseBuild = resolve;
  });
  await page.route("**/api/builds", async (route) => {
    if (route.request().method() === "POST") await buildGate;
    await route.fallback();
  });

  await dialog.getByRole("button", { name: "Confirm connections", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Updating journal");
  await expect(dialog.getByRole("button", { name: "Close review", exact: true })).toBeEnabled();
  await expect(dialog).toContainText("journal rebuild continues in the background");

  await dialog.getByRole("button", { name: "Close review", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  releaseBuild();

  await expect.poll(async () => {
    const after = await (await request.get("/api/lifecycles")).json();
    return {
      watermark: after.watermark,
      suggestions: after.lifecycles.suggestions.length,
    };
  }).toEqual({
    watermark: before.watermark + 1,
    suggestions: before.lifecycles.suggestions.length - 1,
  });
});

test("closing stays blocked while a later save is unconfirmed", async ({ page, request, baseURL }) => {
  await importConnections(request, baseURL, "PENDING");
  await page.goto("/lifecycles");
  const section = await openConnections(page, "PENDING");
  await section.getByRole("checkbox", { name: "Select all PENDING connections", exact: true }).check();
  await section.getByRole("button", { name: "Connect selected", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect PENDING connections" });

  let decisions = 0;
  let releaseSave = () => {};
  const saveGate = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route("**/api/decisions", async (route) => {
    decisions++;
    if (decisions === 2) await saveGate;
    await route.fallback();
  });

  await dialog.getByRole("button", { name: "Confirm connections", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Saving connection 2 of 2");
  await expect(dialog.getByRole("button", { name: "Close review", exact: true })).toBeDisabled();

  releaseSave();
  await expect(dialog.getByRole("status")).toContainText("2 of 2 connections resolved");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).not.toBeVisible();
});

test("the lifecycle table leads the page and the connection queue is a collapsed summary with one apply-all review", async ({ page, request, baseURL }) => {
  const before = await importConnections(request, baseURL, "SUMMARY");
  await page.goto("/lifecycles");
  const table = page.getByRole("table", { name: "Trade lifecycles" });
  const queue = page.getByRole("region", { name: "Trade connections to review", exact: true });
  await expect(queue).toContainText(/connections? needs? review/);
  await expect(queue.getByRole("checkbox")).toHaveCount(0);
  const tableTop = (await table.boundingBox())?.y ?? Infinity;
  const queueTop = (await queue.boundingBox())?.y ?? 0;
  expect(tableTop).toBeLessThan(queueTop);

  // The in-page link above the table opens the queue.
  await page.getByRole("link", { name: /trade connections? needs? review/ }).click();
  await expect(queue.getByRole("button", { name: "Hide connection reviews", exact: true })).toBeVisible();
  await expect(queue.getByRole("listitem").filter({ has: page.getByRole("checkbox") })).not.toHaveCount(0);

  const section = await openConnections(page, "SUMMARY");
  const row = section.getByRole("checkbox").nth(1);
  const label = section.locator("label.connection-selection").nth(1);
  const box = await label.boundingBox();
  const input = await row.boundingBox();
  // Checkbox and its text share one line.
  expect(input && box && input.y >= box.y && input.y + input.height <= box.y + box.height).toBe(true);
  await label.locator("strong").click();
  await expect(row).toBeChecked();

  await queue.getByRole("button", { name: /^Apply all recommended: / }).click();
  const dialog = page.getByRole("dialog", { name: /^Apply all recommended: / });
  await expect(dialog).toContainText(/This saves \d+ decisions? across \d+ underlyings?/);
  await expect(dialog.getByRole("heading", { name: /^SUMMARY · / })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect((await (await request.get("/api/lifecycles")).json()).watermark).toBe(before.watermark);
});
