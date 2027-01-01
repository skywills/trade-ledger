import {
  buildExecutionTable,
  executionRow,
} from "../test/fixtures/scenarios.js";
import { type APIRequestContext, expect, test } from "./fixtures.js";

type Suggestion = {
  key: string;
  candidateMetadata: { underlying: string; strategyIds: string[] };
};
type JournalItem = { id: string; type: string };

/** A short 100 put and a long 95 put, same day and expiry, two order ids. */
function separateOrderLegs(symbol: string) {
  const leg = (order: string, strike: string, quantity: string, cash: string) =>
    executionRow({
      ClientAccountID: "SIM-S",
      AssetClass: "OPT",
      Symbol: `${symbol} ${strike}P`,
      UnderlyingSymbol: symbol,
      Conid: `${symbol}-${strike}`,
      CurrencyPrimary: "USD",
      TradeDate: "2026-09-03",
      DateTime: `2026-09-03 10:00:${order === "SHORT" ? "00" : "30"}`,
      Quantity: quantity,
      TradePrice: "2",
      NetCash: cash,
      "Notes/Codes": "O",
      IBOrderID: `${symbol}-ORDER-${order}`,
      BrokerageOrderID: `${symbol}-ORDER-${order}`,
      IBExecID: `${symbol}-EXEC-${order}`,
      TradeID: `${symbol}-TRADE-${order}`,
      Expiry: "2026-12-18",
      Strike: strike,
      "Put/Call": "P",
      Multiplier: "100",
    });
  return buildExecutionTable([
    leg("SHORT", "100", "-1", "250"),
    leg("LONG", "95", "+1", "-100"),
  ]);
}

async function importLegs(
  request: APIRequestContext,
  origin: string,
  symbol: string,
) {
  const headers = { Origin: origin };
  const preview = await request.post("/api/imports/preview", {
    headers,
    multipart: {
      file: {
        name: `${symbol}.csv`,
        mimeType: "text/csv",
        buffer: Buffer.from(separateOrderLegs(symbol)),
      },
    },
  });
  const { previews } = await preview.json();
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

async function suggestionsFor(request: APIRequestContext, symbol: string) {
  const body = await (
    await request.get("/api/review?code=SPREAD_CANDIDATE&pageSize=100")
  ).json();
  return (body.items as Suggestion[]).filter(
    (item) => item.candidateMetadata.underlying === symbol,
  );
}

/** The one open suggestion for an underlying and its two leg strategy ids. */
async function onlySuggestion(request: APIRequestContext, symbol: string) {
  const [suggestion, ...others] = await suggestionsFor(request, symbol);
  expect(others).toEqual([]);
  const [first, second] = suggestion?.candidateMetadata.strategyIds ?? [];
  if (first === undefined || second === undefined)
    throw new Error(`No two-leg spread suggestion for ${symbol}.`);
  return { first, second, legIds: [first, second] };
}

async function strategiesById(request: APIRequestContext, ids: string[]) {
  const body = await (await request.get("/api/journal?pageSize=100")).json();
  return (body.items as JournalItem[]).filter((item) => ids.includes(item.id));
}

test("separately ordered legs are suggested, combined and journaled as one spread", async ({
  page,
  request,
  baseURL,
}) => {
  await importLegs(request, baseURL, "COMBO");
  const { legIds } = await onlySuggestion(request, "COMBO");
  expect(
    (await strategiesById(request, legIds)).map((item) => item.type).sort(),
  ).toEqual(["long_put", "short_put"]);

  await page.goto("/review");
  const section = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  await expect(
    section.getByRole("heading", { name: "Possible spreads (1)" }),
  ).toBeVisible();
  await expect(section).toContainText("Bull put spread");
  await expect(section).toContainText("Sell 1 · 100 put · exp 2026-12-18");
  await expect(section).toContainText("Buy 1 · 95 put · exp 2026-12-18");
  await expect(section).toContainText("Net credit 150.00 USD");
  // One suggestion does not need a bulk action.
  await expect(
    section.getByRole("button", { name: /^Combine all/ }),
  ).toHaveCount(0);
  // The suggestion is not also listed as a generic review row.
  await expect(
    page.getByRole("table", { name: "Review items", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("No review issues in the active build.", { exact: false }),
  ).toBeVisible();

  const name = "COMBO Bull put spread, opened 2026-09-03";
  await section
    .getByRole("button", { name: `Combine into one trade: ${name}` })
    .click();
  await section
    .getByRole("button", { name: `Confirm combine: ${name}` })
    .click();
  await expect(section).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);

  expect(await suggestionsFor(request, "COMBO")).toEqual([]);
  const combined = await strategiesById(request, legIds);
  expect(combined.map((item) => item.type)).toEqual(["bull_put_spread"]);

  await page.goto("/journal");
  await expect(
    page.locator('[data-column="type"]', { hasText: "Bull put spread" }),
  ).toHaveCount(1);
});

test("a dismissed suggestion disappears and leaves both trades as they were", async ({
  page,
  request,
  baseURL,
}) => {
  await importLegs(request, baseURL, "SOLO");
  const { legIds } = await onlySuggestion(request, "SOLO");
  const before = await strategiesById(request, legIds);
  expect(before.map((item) => item.type).sort()).toEqual([
    "long_put",
    "short_put",
  ]);

  await page.goto("/review");
  const section = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  await section
    .getByRole("button", {
      name: "Not a spread: SOLO Bull put spread, opened 2026-09-03",
    })
    .click();
  await expect(section).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);

  expect(await suggestionsFor(request, "SOLO")).toEqual([]);
  expect(await strategiesById(request, legIds)).toEqual(before);
  // Still dismissed after a later full rebuild.
  const { jobId } = await (
    await request.post("/api/builds", {
      headers: { Origin: baseURL },
      data: { mode: "full" },
    })
  ).json();
  await expect
    .poll(
      async () =>
        (await (await request.get(`/api/jobs/${jobId}`)).json()).job.status,
    )
    .toBe("complete");
  expect(await suggestionsFor(request, "SOLO")).toEqual([]);
});

async function record(
  request: APIRequestContext,
  origin: string,
  kind: "notes" | "stop_loss" | "strategy_tags",
  strategyId: string,
  payload: Record<string, string>,
) {
  const response = await request.post("/api/decisions", {
    headers: { Origin: origin },
    data: {
      kind,
      clientRequestId: `e2e-${kind}-${strategyId}`,
      author: "user",
      sources: [],
      strategyIds: [strategyId],
      supersedesId: null,
      payload: {
        strategyId,
        ...(kind === "strategy_tags" ? { tags: [], mistakes: [] } : {}),
        ...payload,
      },
    },
  });
  expect(response.status()).toBe(201);
}

test("notes and stop prices on the legs are carried into the combined trade", async ({
  page,
  request,
  baseURL,
}) => {
  await importLegs(request, baseURL, "NOTED");
  const { first, second } = await onlySuggestion(request, "NOTED");
  await record(request, baseURL, "notes", first, { text: "first leg thesis" });
  await record(request, baseURL, "notes", second, {
    text: "second leg thesis",
  });
  await record(request, baseURL, "stop_loss", second, { price: "3.10" });
  await record(request, baseURL, "stop_loss", first, { price: "0.40" });

  await page.goto("/review");
  const section = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  const name = "NOTED Bull put spread, opened 2026-09-03";
  await section
    .getByRole("button", { name: `Combine into one trade: ${name}` })
    .click();
  // The first leg with a stop price survives; the other leg's records move.
  const notice = section.getByRole("note");
  await expect(notice).toContainText("second leg thesis");
  await expect(notice).toContainText("Stop price 3.10");
  await expect(notice).not.toContainText("first leg thesis");
  await section
    .getByRole("button", { name: `Confirm combine: ${name}` })
    .click();
  await expect(section).toHaveCount(0);

  const combined = await strategiesById(request, [first, second]);
  expect(combined).toMatchObject([{ id: first, type: "bull_put_spread" }]);
  const detail = await (
    await request.get(`/api/strategies/${encodeURIComponent(first)}`)
  ).json();
  expect(detail.metadata.stopLoss).toBe("0.40");
  expect(detail.metadata.notes).toContain("first leg thesis");
  expect(detail.metadata.notes).toContain("second leg thesis");
  expect(detail.metadata.notes).toContain("Stop price before combining");
  expect(detail.metadata.notes).toContain("3.10");
});

test("combine all confirms the counts and rebuilds once", async ({
  page,
  request,
  baseURL,
}) => {
  await importLegs(request, baseURL, "BULKA");
  await importLegs(request, baseURL, "BULKB");
  const legIds = [
    ...(await suggestionsFor(request, "BULKA")),
    ...(await suggestionsFor(request, "BULKB")),
  ].flatMap((item) => item.candidateMetadata.strategyIds);
  expect(legIds).toHaveLength(4);

  await page.goto("/review");
  const section = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  await section
    .getByRole("button", { name: "Combine all 2 suggested", exact: true })
    .click();
  const confirm = section.getByRole("region", {
    name: "Combine all suggested spreads",
    exact: true,
  });
  await expect(confirm).toContainText("BULKA · Bull put spread × 1");
  await expect(confirm).toContainText("BULKB · Bull put spread × 1");
  // Nothing is recorded before the confirmation.
  expect(await suggestionsFor(request, "BULKA")).toHaveLength(1);

  const builds: string[] = [];
  page.on("request", (sent) => {
    if (sent.method() === "POST" && sent.url().endsWith("/api/builds"))
      builds.push(sent.url());
  });
  await confirm
    .getByRole("button", { name: "Confirm combine all 2", exact: true })
    .click();
  await expect(section).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(builds).toHaveLength(1);
  expect(
    (await strategiesById(request, legIds)).map((item) => item.type),
  ).toEqual(["bull_put_spread", "bull_put_spread"]);
});

test("undo a retained dismissal after rebuilding", async ({
  page,
  request,
  baseURL,
}) => {
  await importLegs(request, baseURL, "RESTORE");
  await page.goto("/review");
  await page.getByRole("button", { name: /Not a spread: RESTORE/ }).click();
  const undo = page
    .getByRole("listitem")
    .filter({ hasText: "RESTORE" })
    .getByRole("button", { name: "Undo dismissal" });
  await expect(undo).toBeVisible();
  await importLegs(request, baseURL, "OTHER");
  await page.reload();
  const active = await (
    await request.get("/api/review/spread-dismissals")
  ).json();
  const dismissal = active.find((row: { legs: string[] }) =>
    row.legs.some((leg) => leg.includes("RESTORE")),
  );
  const withdraw = (hash: string) =>
    request.post("/api/decisions", {
      headers: { Origin: baseURL },
      data: {
        kind: "spread_dismissal_withdrawal",
        clientRequestId: crypto.randomUUID(),
        author: "user",
        supersedesId: dismissal.id,
        payload: { evidenceHash: hash },
      },
    });
  expect((await withdraw(dismissal.evidenceHash + "wrong")).status()).toBe(409);
  await undo.click();
  await expect(
    page.getByRole("button", { name: /Not a spread: RESTORE/ }),
  ).toBeVisible();
  await expect(undo).toHaveCount(0);
  expect((await withdraw(dismissal.evidenceHash)).status()).toBe(409);
  expect(await suggestionsFor(request, "RESTORE")).toHaveLength(1);
});

test("combine an explicit selection across pages and filters", async ({
  page,
  request,
  baseURL,
}) => {
  for (const symbol of [
    "AA",
    "AB",
    "AC",
    "AD",
    "AE",
    "AF",
    "AG",
    "AH",
    "AI",
    "AJ",
    "ZZ",
  ])
    await importLegs(request, baseURL, symbol);
  await page.goto("/review");
  const region = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  await region.getByRole("checkbox", { name: /Select AA / }).check();
  await region.getByRole("button", { name: "Next", exact: true }).click();
  await region.getByRole("checkbox", { name: /Select ZZ / }).check();
  await region.getByLabel("Underlying", { exact: true }).selectOption("AB");
  await expect(region).toContainText("2 outside filters");
  await region.getByRole("button", { name: "Combine selected (2)" }).click();
  await expect(region).toContainText("4 trades become 2");
  await region
    .getByRole("button", { name: "Confirm combine selected 2" })
    .click();
  await expect(region).toContainText("0 selected");
  expect(await suggestionsFor(request, "AA")).toHaveLength(0);
  expect(await suggestionsFor(request, "ZZ")).toHaveLength(0);
  expect(await suggestionsFor(request, "AB")).toHaveLength(1);
});

test("rejects a selection if a note changes during confirmation", async ({
  page,
  request,
  baseURL,
}) => {
  await importLegs(request, baseURL, "CONFLICT");
  const { first } = await onlySuggestion(request, "CONFLICT");
  await page.goto("/review");
  const region = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  await region.getByRole("checkbox", { name: /Select CONFLICT / }).check();
  await region.getByRole("button", { name: "Combine selected (1)" }).click();
  await expect(
    region.getByText("2 trades become 1.", { exact: false }),
  ).toBeVisible();
  await record(request, baseURL, "notes", first, { text: "Later note" });
  await region
    .getByRole("button", { name: "Confirm combine selected 1" })
    .click();
  await expect(region.getByRole("alert")).toContainText("Combined 0 of 1");
  expect(await suggestionsFor(request, "CONFLICT")).toHaveLength(1);
});

test("preview is read-only and leg stops can be edited independently after merging", async ({
  page,
  request,
  baseURL,
}) => {
  await importLegs(request, baseURL, "DUAL");
  const { first, second } = await onlySuggestion(request, "DUAL");
  await record(request, baseURL, "stop_loss", first, { price: "2.50" });
  await record(request, baseURL, "stop_loss", second, { price: "1.50" });
  await record(request, baseURL, "strategy_tags", first, { setup: "breakout" });
  await record(request, baseURL, "strategy_tags", second, {
    setup: "pullback",
  });
  const journal = async () => (await request.get("/api/journal")).json();
  const before = await journal();
  const revisionCount = async () =>
    (await (await request.get("/api/decisions")).json()).total;
  const initial = await revisionCount();
  await page.goto("/review");
  const region = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  if (before.total > 2)
    await region.getByLabel("Underlying", { exact: true }).selectOption("DUAL");
  await region
    .getByRole("button", { name: /Combine into one trade: DUAL/ })
    .click();
  const preview = region.getByRole("region", { name: "Grouping preview" });
  await expect(preview).toContainText("SIM-S · USD");
  await expect(
    preview.getByRole("row", { name: /^Strategies/ }).getByRole("cell"),
  ).toHaveText([String(before.total), String(before.total - 1)]);
  expect((await journal()).buildId).toBe(before.buildId);
  expect(await revisionCount()).toBe(initial);
  await region
    .getByLabel("Keep separate notes and stop prices per leg")
    .check();
  await region.getByRole("button", { name: /Confirm combine: DUAL/ }).click();
  await expect(preview).toHaveCount(0);
  await expect.poll(async () => (await journal()).total).toBe(before.total - 1);
  await page.goto(`/strategies/${first}`);
  const legs = page.getByRole("region", { name: "Leg notes and stops" });
  await expect(legs).toContainText("2.50");
  const original = page.getByRole("region", { name: "From combined trades" });
  await expect(original).toContainText("pullback");
  await expect(original).not.toContainText("Stop price");
  const leg = legs.locator("details").filter({ hasText: "1.50" });
  await leg.locator("summary").click();
  await leg.getByLabel("Stop price", { exact: true }).fill("1.25");
  await leg.getByRole("button", { name: "Save stop price" }).click();
  await expect(legs).toContainText("1.25");
  const detail = await (await request.get(`/api/strategies/${first}`)).json();
  expect(detail.legRecords).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ strategyId: first, stopLoss: "2.50" }),
      expect.objectContaining({ strategyId: second, stopLoss: "1.25" }),
    ]),
  );
});

test("a failed second preview cannot refresh the first confirmation's watermark", async ({
  page,
  request,
  baseURL,
}) => {
  await importLegs(request, baseURL, "AAA");
  await importLegs(request, baseURL, "AAB");
  const { first, second } = await onlySuggestion(request, "AAA");
  await record(request, baseURL, "stop_loss", first, { price: "2.50" });
  await record(request, baseURL, "notes", second, { text: "leg note" });
  await page.goto("/review");
  const region = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  await region
    .getByRole("button", { name: /Combine into one trade: AAA/ })
    .click();
  const confirm = region.getByRole("button", { name: /Confirm combine: AAA/ });
  await expect(confirm).toBeVisible();
  await record(request, baseURL, "notes", first, { text: "new thesis" });
  await page.route("**/api/review/spread-preview", (r) => r.abort());
  await region
    .getByRole("button", { name: /Combine into one trade: AAB/ })
    .click();
  await expect(region.getByRole("alert")).toContainText("Could not preview");
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/decisions") && r.request().method() === "POST",
  );
  await confirm.click();
  expect((await saved).status()).toBe(409);
  const detail = await (await request.get("/api/strategies/" + first)).json();
  expect(detail.metadata.notes).toBe("new thesis");
});
