import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../src/server/app.js";
import { readConfig } from "../src/server/config.js";
import {
  buildExecutionTable,
  executionRow,
} from "../test/fixtures/scenarios.js";

const count = Number(process.argv[2]);
const fills = Number(process.argv[3] ?? 19);
const groupSize = fills + 1;
assert(
  Number.isSafeInteger(fills) &&
    fills > 0 &&
    Number.isSafeInteger(count) &&
    count > 0 &&
    count % groupSize === 0,
  "Execution count must be a positive multiple of opening fills plus one close",
);

function generateCsv() {
  return buildExecutionTable(
    Array.from({ length: count }, (_, i) => {
      const group = Math.floor(i / groupSize);
      const symbol = "SIM" + (group % 100);
      const date = new Date(Date.UTC(2024, 0, 1 + Math.floor(group / 100)))
        .toISOString()
        .slice(0, 10);
      const close = i % groupSize === fills;
      return executionRow({
        ClientAccountID: "SIM-A",
        AssetClass: "STK",
        Symbol: symbol,
        UnderlyingSymbol: symbol,
        Conid: String(9100000 + (group % 100)),
        CurrencyPrimary: "USD",
        TradeDate: date,
        DateTime: date + (close ? " 14:00:00" : " 10:00:00"),
        Quantity: close ? String(-fills) : "1",
        TradePrice: close ? "101" : "100",
        NetCash: close ? String(101 * fills) : "-100",
        FifoPnlRealized: close ? String(fills) : "0",
        "Notes/Codes": close ? "C" : "O",
        TradeID: String(i + 1),
        IBOrderID: String(group * 2 + (close ? 2 : 1)),
        Multiplier: "1",
      });
    }),
  );
}

function report(step: string, start: number, bytes?: number) {
  console.log({
    step,
    ms: Math.round(performance.now() - start),
    bytes,
    peakKiB: process.resourceUsage().maxRSS,
  });
}

async function run(dataDir: string) {
  const config = readConfig({ DATA_DIR: dataDir, NODE_ENV: "test" });
  const app = await createApp(config);
  try {
    await app.ready();
    const origin = config.allowedOrigin;
    async function post(
      url: string,
      payload?: Buffer | object,
      contentType = "application/json",
    ) {
      const result = await app.inject({
        method: "POST",
        url,
        headers: {
          origin,
          ...(payload ? { "content-type": contentType } : {}),
        },
        ...(payload ? { payload } : {}),
      });
      assert(result.statusCode < 300, result.body.slice(0, 500));
      return result.json();
    }
    async function upload() {
      const payload = Buffer.concat([
        Buffer.from(
          '--bench\r\nContent-Disposition: form-data; name="file"; filename="synthetic.csv"\r\nContent-Type: text/csv\r\n\r\n',
        ),
        generateCsv(),
        Buffer.from("\r\n--bench--\r\n"),
      ]);
      console.log({
        node: process.version,
        count,
        fills,
        uploadBytes: payload.length,
      });
      const start = performance.now();
      const { previews } = await post(
        "/api/imports/preview?timezone=America%2FNew_York",
        payload,
        "multipart/form-data; boundary=bench",
      );
      report("preview", start);
      const commit = performance.now();
      await post(`/api/imports/${previews[0].id}/commit`);
      report("commit", commit);
    }
    await upload();
    const start = performance.now();
    const { jobId } = await post("/api/builds", { mode: "full" });
    for (;;) {
      await delay(20);
      const { job } = (await app.inject(`/api/jobs/${jobId}`)).json();
      if (job.status === "running") continue;
      assert.equal(job.status, "complete", JSON.stringify(job));
      break;
    }
    report("full build", start);

    async function get(path: string) {
      const start = performance.now();
      const response = await app.inject("/api/" + path);
      report(path, start, response.rawPayload.length);
      assert.equal(response.statusCode, 200, response.body.slice(0, 500));
      return response;
    }
    const transactions = (await get("transactions")).json();
    assert.equal(transactions.total, count);
    assert(transactions.buildId && !transactions.stale);
    for (const path of ["journal", "lifecycles?page=1"]) {
      const response = await get(path);
      const page = response.json();
      if (path.startsWith("lifecycles")) {
        // Fixed synthetic rows allow a size budget without a flaky wall-clock limit.
        assert(response.rawPayload.length <= 32 * 1024, "Lifecycle page exceeded 32 KiB");
        assert.equal(page.items.length, Math.min(25, count / groupSize));
        assert.equal(page.lifecycles.members.length, 0);
      }
      assert.equal(page.total, count / groupSize);
      assert.equal(page.buildId, transactions.buildId);
    }
    const review = await get("review?pageSize=100");
    assert.equal(review.json().total, 0);
    assert.equal(review.json().buildId, transactions.buildId);
    const units = ["strategy", "lifecycle"];
    const scope = (unit: string) => `unit=${unit}&currency=USD&basis=broker`;
    for (const unit of units) {
      const filters = scope(unit);
      const query = filters + `&expectedBuildId=${transactions.buildId}`;
      const summary = (await get("analytics?" + filters)).json();
      assert.equal(summary.transactions.executions, count);
      const details = (
        await get("analytics/details?kind=transactions&" + query)
      ).json();
      assert.equal(details.total, count);
      const csv = await get("analytics/export?dataset=transactions&" + query);
      assert.equal(csv.body.trimEnd().split("\n").length, count + 1);
    }
    for (const unit of units) {
      const insights = (
        await get(
          `analytics/insights?${scope(unit)}&expectedBuildId=${transactions.buildId}`,
        )
      ).json();
      assert.equal(insights.buildId, transactions.buildId);
      assert.equal(insights.duration.buckets[0].closed, count / groupSize);
    }
    const quality = (await get("insights/quality")).json();
    assert.equal(quality.buildId, transactions.buildId);
  } finally {
    await app.close();
  }
}

const dir = mkdtempSync(join(tmpdir(), "trade-ledger-benchmark-"));
try {
  await run(dir);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
