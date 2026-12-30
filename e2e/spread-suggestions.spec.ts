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
  await section.getByRole("button", { name: `Confirm combine: ${name}` }).click();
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
  kind: "notes" | "stop_loss",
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
      payload: { strategyId, ...payload },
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
  await record(request, baseURL, "notes", second, { text: "second leg thesis" });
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
  await section.getByRole("button", { name: `Confirm combine: ${name}` }).click();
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
