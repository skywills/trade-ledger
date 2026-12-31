import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { list } from "tar";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppContext, createApp } from "../../src/server/app.js";
import { readConfig } from "../../src/server/config.js";
import { FLEX_ALLOWED_HOSTS } from "../../src/server/flex/endpoints.js";
import type { FlexOptions } from "../../src/server/flex/index.js";
import type { FlexTransportRequest } from "../../src/server/flex/transport.js";
import {
  BACKUP_ROOTS,
  createBackup,
} from "../../src/server/maintenance/backup.js";
import { closeStore, openStore } from "../../src/server/storage/database.js";
import { CURRENT_SCHEMA_VERSION } from "../../src/server/storage/migrations.js";

const ORIGIN = "http://localhost:3000";
const TOKEN = "734918265019283746501928";
const QUERY_ID = "1099104";
const HEADER =
  "ClientAccountID,AssetClass,Symbol,CurrencyPrimary,DateTime,Quantity,NetCash,Notes/Codes,TradeID,LevelOfDetail";
const CSV = `${HEADER}\nSIM-A,OPT,AXON,USD,2026-09-03 10:00:00,+1,-100,O,TRADE-F-1,EXECUTION\n`;
const CSV_2 = `${HEADER}\nSIM-A,OPT,AXON,USD,2026-09-04 10:00:00,-1,120,C,TRADE-F-2,EXECUTION\n`;
const encoder = new TextEncoder();

const sendOk = (reference = "9988776655") =>
  `<FlexStatementResponse timestamp="x"><Status>Success</Status><ReferenceCode>${reference}</ReferenceCode><url>https://evil.example/GetStatement</url></FlexStatementResponse>`;
const ibkrFail = (code: number, message: string) =>
  `<FlexStatementResponse timestamp="x"><Status>Fail</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>${message}</ErrorMessage></FlexStatementResponse>`;

interface Harness {
  readonly app: FastifyInstance;
  readonly dataDir: string;
  readonly context: AppContext;
  readonly requests: FlexTransportRequest[];
  /** Bodies answered in order; a function may block to hold a run in flight. */
  readonly replies: Array<string | (() => Promise<string>)>;
  clock: number;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function start(
  options: { dataDir?: string; secretsDir?: string; flex?: FlexOptions } = {},
): Promise<Harness> {
  const dataDir = options.dataDir ?? tempDir("flex-fetch-");
  const requests: FlexTransportRequest[] = [];
  const replies: Harness["replies"] = [];
  let context: AppContext | undefined;
  const harness = { clock: Date.parse("2026-12-30T10:00:00.000Z") };
  const app = await createApp(
    readConfig({
      DATA_DIR: dataDir,
      ...(options.secretsDir === undefined
        ? {}
        : { JOURNAL_SECRETS_DIR: options.secretsDir }),
    }),
    {
      flex: {
        transport: async (request) => {
          requests.push(request);
          const reply = replies.shift();
          if (reply === undefined) throw new Error("Unexpected Flex request");
          const body = typeof reply === "string" ? reply : await reply();
          return { status: 200, body: encoder.encode(body) };
        },
        now: () => new Date(harness.clock),
        minRunGapMs: 0,
        client: { sleep: async () => undefined },
        ...options.flex,
      },
      onReady: (ready) => {
        context = ready;
      },
    },
  );
  cleanups.push(() => app.close());
  if (context === undefined) throw new Error("App did not become ready");
  return Object.assign(harness, { app, dataDir, context, requests, replies });
}

async function call(
  h: Harness,
  method: "GET" | "PUT" | "POST" | "DELETE",
  url: string,
  payload?: unknown,
) {
  const response = await h.app.inject({
    method,
    url,
    headers: { origin: ORIGIN },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  return {
    status: response.statusCode,
    text: response.body,
    // biome-ignore lint/suspicious/noExplicitAny: test reads loose JSON bodies
    body: (response.body === "" ? null : JSON.parse(response.body)) as any,
  };
}

async function configure(h: Harness): Promise<void> {
  expect(
    (
      await call(h, "PUT", "/api/flex/settings", {
        enabled: true,
        queryId: QUERY_ID,
        intervalHours: 24,
      })
    ).status,
  ).toBe(200);
  expect(
    (await call(h, "PUT", "/api/flex/token", { token: TOKEN })).status,
  ).toBe(200);
}

async function fetchAndWait(h: Harness) {
  const started = await call(h, "POST", "/api/flex/fetch", {});
  expect(started.status).toBe(202);
  await h.context.flex.service.idle();
  const runs = (await call(h, "GET", "/api/flex/runs")).body.runs;
  return { started: started.body, run: runs[0], runs };
}

function dumpDatabase(h: Harness): string {
  const tables = h.context.store.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>;
  return tables
    .map(({ name }) =>
      JSON.stringify(
        h.context.store.db.prepare(`SELECT * FROM "${name}"`).all(),
      ),
    )
    .join("\n");
}

function count(h: Harness, table: string): number {
  return (
    h.context.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
      n: number;
    }
  ).n;
}

describe("migration 011", () => {
  it("applies on a schema-10 database and leaves the feature off", async () => {
    const dataDir = tempDir("flex-migrate-");
    const db = new Database(join(dataDir, "journal.sqlite"));
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const migrations = fileURLToPath(
      new URL("../../src/server/storage/migrations/", import.meta.url),
    );
    const files = readdirSync(migrations).sort();
    for (const file of files.filter((name) => Number(name.slice(0, 3)) <= 10)) {
      db.exec(readFileSync(join(migrations, file), "utf8"));
      db.prepare("INSERT INTO schema_migrations VALUES (?, ?)").run(
        Number(file.slice(0, 3)),
        "2026-01-01T00:00:00.000Z",
      );
    }
    db.prepare(
      "INSERT INTO jobs (id, kind, input_snapshot, status, created_at) VALUES ('j1', 'backup', '{}', 'complete', 'x')",
    ).run();
    db.close();

    const store = openStore(dataDir);
    try {
      expect(CURRENT_SCHEMA_VERSION).toBe(12);
      expect(
        store.db
          .prepare("SELECT MAX(version) AS v FROM schema_migrations")
          .get(),
      ).toEqual({ v: 12 });
      expect(
        store.db
          .prepare(
            "SELECT enabled, query_id, interval_hours, last_run_at FROM flex_settings",
          )
          .all(),
      ).toEqual([
        { enabled: 0, query_id: null, interval_hours: 0, last_run_at: null },
      ]);
      expect(
        store.db.prepare("SELECT COUNT(*) AS n FROM flex_fetch_runs").get(),
      ).toEqual({ n: 0 });
      expect(store.db.prepare("SELECT COUNT(*) AS n FROM jobs").get()).toEqual({
        n: 1,
      });
    } finally {
      await closeStore(store);
    }
  });
});

describe("flex fetch, off by default", () => {
  it("makes no transport call and starts no timer until enabled", async () => {
    const h = await start();
    const settings = (await call(h, "GET", "/api/flex/settings")).body.settings;
    expect(settings).toMatchObject({
      enabled: false,
      queryId: null,
      tokenConfigured: false,
      tokenSource: "none",
      nextRunAt: null,
      running: false,
    });
    expect(FLEX_ALLOWED_HOSTS).toContain(new URL(settings.endpoint).host);
    expect(h.context.flex.scheduler.running).toBe(false);

    // Fully configured but still switched off.
    await call(h, "PUT", "/api/flex/settings", { queryId: QUERY_ID });
    await call(h, "PUT", "/api/flex/token", { token: TOKEN });
    const refused = await call(h, "POST", "/api/flex/fetch", {});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("FLEX_DISABLED");
    h.clock += 100 * 60 * 60 * 1000;
    await h.context.flex.scheduler.tick();
    expect(await h.context.flex.service.runScheduledIfDue()).toBe(false);
    expect(h.context.flex.scheduler.running).toBe(false);
    expect(h.requests).toHaveLength(0);
    expect(count(h, "flex_fetch_runs")).toBe(0);
  });

  it("rejects cross-origin mutations and invalid input without echoing it", async () => {
    const h = await start();
    for (const [method, url] of [
      ["PUT", "/api/flex/settings"],
      ["PUT", "/api/flex/token"],
      ["DELETE", "/api/flex/token"],
      ["POST", "/api/flex/fetch"],
    ] as const) {
      const response = await h.app.inject({
        method,
        url,
        headers: { origin: "http://evil.example" },
        payload: {},
      });
      expect(response.statusCode).toBe(403);
    }
    const badToken = await call(h, "PUT", "/api/flex/token", {
      token: `${TOKEN} with spaces`,
    });
    expect(badToken.status).toBe(400);
    expect(badToken.text).not.toContain(TOKEN);
    for (const body of [
      { queryId: "12; DROP" },
      { intervalHours: 500 },
      { timezone: "Not/AZone" },
      { token: TOKEN },
    ]) {
      expect((await call(h, "PUT", "/api/flex/settings", body)).status).toBe(
        400,
      );
    }
    expect((await call(h, "GET", "/api/flex/runs?limit=999")).status).toBe(400);
  });
});

describe("flex token storage", () => {
  it("round-trips settings and never returns or persists the token in SQLite", async () => {
    const h = await start();
    const saved = await call(h, "PUT", "/api/flex/settings", {
      enabled: true,
      queryId: QUERY_ID,
      intervalHours: 12,
      timezone: "America/New_York",
    });
    expect(saved.body.settings).toMatchObject({
      enabled: true,
      queryId: QUERY_ID,
      intervalHours: 12,
      timezone: "America/New_York",
      tokenConfigured: false,
    });
    const put = await call(h, "PUT", "/api/flex/token", { token: TOKEN });
    expect(put.body.settings).toMatchObject({
      tokenConfigured: true,
      tokenSource: "stored",
    });
    const read = await call(h, "GET", "/api/flex/settings");
    for (const response of [saved, put, read]) {
      expect(response.text).not.toContain(TOKEN);
      expect(Object.keys(response.body.settings)).not.toContain("token");
    }
    expect(dumpDatabase(h)).not.toContain(TOKEN);

    const removed = await call(h, "DELETE", "/api/flex/token");
    expect(removed.body.settings).toMatchObject({
      tokenConfigured: false,
      tokenSource: "none",
    });
    expect(existsSync(join(h.dataDir, "secrets", "ibkr-flex-token"))).toBe(
      false,
    );
  });

  it.skipIf(process.platform === "win32")(
    "writes the token to a 0600 file in a 0700 directory",
    async () => {
      const h = await start();
      await call(h, "PUT", "/api/flex/token", { token: TOKEN });
      const dir = join(h.dataDir, "secrets");
      const file = join(dir, "ibkr-flex-token");
      expect(readFileSync(file, "utf8").trim()).toBe(TOKEN);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      // Replacing keeps the mode and leaves no temporary file behind.
      await call(h, "PUT", "/api/flex/token", { token: `${TOKEN}99` });
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readdirSync(dir)).toEqual(["ibkr-flex-token"]);
    },
  );

  it("excludes the token file from a backup archive", async () => {
    const h = await start();
    await configure(h);
    h.replies.push(sendOk(), CSV);
    await fetchAndWait(h);
    expect(BACKUP_ROOTS).not.toContain("secrets");

    const archive = join(tempDir("flex-backup-"), "backup.tar");
    const manifest = await createBackup(h.context.store, archive);
    const entries: string[] = [];
    await list({
      file: archive,
      onReadEntry: (entry) => entries.push(entry.path),
    });
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((path) => /secrets|flex-token/.test(path))).toBe(false);
    expect(JSON.stringify(manifest)).not.toMatch(/secrets|flex-token/);
    // The archive is an uncompressed tar, so a stored token would be visible.
    expect(readFileSync(archive).includes(Buffer.from(TOKEN))).toBe(false);
    expect(readFileSync(archive).includes(Buffer.from("flex_settings"))).toBe(
      true,
    );
  });

  it("reads a mounted secret file and refuses to change it", async () => {
    const secretsDir = tempDir("flex-secrets-");
    writeFileSync(join(secretsDir, "ibkr-flex-token"), `${TOKEN}\n`);
    const h = await start({ secretsDir });
    const settings = (await call(h, "GET", "/api/flex/settings")).body.settings;
    expect(settings).toMatchObject({
      tokenConfigured: true,
      tokenSource: "mounted",
    });
    for (const [method, body] of [
      ["PUT", { token: `${TOKEN}11` }],
      ["DELETE", undefined],
    ] as const) {
      const response = await call(h, method, "/api/flex/token", body);
      expect(response.status).toBe(409);
      expect(response.body.code).toBe("FLEX_TOKEN_MOUNTED");
    }
    expect(existsSync(join(h.dataDir, "secrets"))).toBe(false);
  });
});

// Flex stages previews using the harness clock. The ordinary import route
// checks expiry against Date, so run the commit at the same instant.
async function commitPreview(h: Harness, previewId: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(h.clock);
    return await call(h, "POST", `/api/imports/${previewId}/commit`);
  } finally {
    vi.useRealTimers();
  }
}

describe("flex fetch runs", () => {
  it("stages a preview and stops for the user to commit", async () => {
    const h = await start();
    await configure(h);
    h.replies.push(sendOk(), CSV);
    const { started, run } = await fetchAndWait(h);

    expect(started.alreadyRunning).toBe(false);
    expect(h.requests).toHaveLength(2);
    for (const request of h.requests) {
      expect(FLEX_ALLOWED_HOSTS).toContain(new URL(request.url).host);
    }
    expect(run).toMatchObject({
      id: started.runId,
      jobId: started.jobId,
      trigger: "manual",
      status: "staged",
      previewState: "staged",
      importId: null,
    });
    expect(run.message).toMatch(/staged/i);
    const job = (await call(h, "GET", `/api/jobs/${started.jobId}`)).body.job;
    expect(job).toMatchObject({ kind: "flex-fetch", status: "complete" });
    expect(job.input).toEqual({ queryId: QUERY_ID, trigger: "manual" });

    // Staged, not committed.
    expect(count(h, "imports")).toBe(0);
    expect(
      h.context.store.db
        .prepare("SELECT id, status, filename FROM import_previews")
        .all(),
    ).toEqual([
      {
        id: run.previewId,
        status: "staged",
        filename: `flex-${QUERY_ID}-20261230T100000Z.csv`,
      },
    ]);

    const staged = (await call(h, "GET", `/api/flex/runs/${run.id}/preview`))
      .body;
    expect(staged.filename).toBe(`flex-${QUERY_ID}-20261230T100000Z.csv`);
    const preview = staged.preview;
    expect(preview).toMatchObject({ id: run.previewId, committable: true });
    expect(preview.counts.executions).toBe(1);

    // The ordinary commit route finishes the import.
    const commit = await commitPreview(h, run.previewId);
    expect(commit.status).toBe(200);
    expect(commit.body.duplicate).toBe(false);
    const after = (await call(h, "GET", "/api/flex/runs")).body.runs[0];
    expect(after).toMatchObject({
      previewState: "committed",
      importId: commit.body.importId,
    });
    expect(
      (await call(h, "GET", `/api/flex/runs/${run.id}/preview`)).status,
    ).toBe(410);
    expect(dumpDatabase(h)).not.toContain(TOKEN);
  });

  it("reports a byte-identical statement as already imported", async () => {
    const h = await start();
    await configure(h);
    h.replies.push(sendOk(), CSV);
    const first = await fetchAndWait(h);
    const commit = await commitPreview(h, first.run.previewId);

    h.replies.push(sendOk("1122334455"), CSV);
    const second = await fetchAndWait(h);
    expect(second.run).toMatchObject({
      status: "duplicate",
      importId: commit.body.importId,
      previewId: null,
      previewState: null,
    });
    expect(second.run.message).toMatch(/already imported/i);
    expect(count(h, "imports")).toBe(1);
    expect(
      h.context.store.db
        .prepare(
          "SELECT COUNT(*) AS n FROM import_previews WHERE status = 'staged'",
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(
      (await call(h, "GET", `/api/jobs/${second.started.jobId}`)).body.job
        .status,
    ).toBe("complete");
  });

  it("reuses the waiting preview when an unreviewed statement is fetched again", async () => {
    const h = await start();
    await configure(h);
    h.replies.push(sendOk(), CSV);
    const first = await fetchAndWait(h);
    h.replies.push(sendOk(), CSV);
    const second = await fetchAndWait(h);
    expect(second.run.status).toBe("staged");
    expect(second.run.previewId).toBe(first.run.previewId);
    expect(second.run.message).toMatch(/unchanged/i);
    expect(count(h, "import_previews")).toBe(1);

    h.replies.push(sendOk(), CSV_2);
    const third = await fetchAndWait(h);
    expect(third.run.previewId).not.toBe(first.run.previewId);
    expect(count(h, "import_previews")).toBe(2);
  });

  it("records a failure without the token and pauses the schedule until the token changes", async () => {
    const h = await start();
    await configure(h);
    h.replies.push(ibkrFail(1015, `Token is invalid. t=${TOKEN}`));
    const { started, run } = await fetchAndWait(h);
    expect(run).toMatchObject({
      status: "failed",
      errorCode: "FLEX_AUTH",
      previewId: null,
    });
    expect(run.message).toContain("1015");
    const job = await call(h, "GET", `/api/jobs/${started.jobId}`);
    expect(job.body.job.status).toBe("failed");
    const settings = await call(h, "GET", "/api/flex/settings");
    expect(settings.body.settings).toMatchObject({
      lastStatus: "failed",
      schedulePaused: true,
      nextRunAt: null,
    });
    for (const text of [
      job.text,
      settings.text,
      JSON.stringify(run),
      dumpDatabase(h),
    ]) {
      expect(text).not.toContain(TOKEN);
    }

    // A paused schedule does not keep presenting the rejected token.
    h.clock += 48 * 60 * 60 * 1000;
    await h.context.flex.scheduler.tick();
    expect(h.requests).toHaveLength(1);

    h.clock += 1000;
    const replaced = await call(h, "PUT", "/api/flex/token", {
      token: `${TOKEN}77`,
    });
    expect(replaced.body.settings.schedulePaused).toBe(false);
    h.replies.push(sendOk(), CSV);
    await h.context.flex.scheduler.tick();
    await h.context.flex.service.idle();
    const latest = (await call(h, "GET", "/api/flex/runs")).body.runs[0];
    expect(latest).toMatchObject({ trigger: "scheduled", status: "staged" });
  });

  it("rejects an XML statement with a CSV instruction and stages nothing", async () => {
    const h = await start();
    await configure(h);
    h.replies.push(
      sendOk(),
      '<FlexQueryResponse queryName="q" type="AF"><FlexStatements count="1"/></FlexQueryResponse>',
    );
    const { run } = await fetchAndWait(h);
    expect(run).toMatchObject({ status: "failed", errorCode: "FLEX_FORMAT" });
    expect(run.message).toMatch(/CSV/);
    expect(count(h, "import_previews")).toBe(0);
  });

  it("keeps at most one fetch in flight and honours the run gap", async () => {
    const h = await start({ flex: { minRunGapMs: 60_000 } });
    await configure(h);
    let release: (body: string) => void = () => undefined;
    h.replies.push(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
      CSV,
    );
    const [a, b] = await Promise.all([
      call(h, "POST", "/api/flex/fetch", {}),
      call(h, "POST", "/api/flex/fetch", {}),
    ]);
    expect(a.body.jobId).toBe(b.body.jobId);
    expect([a.body.alreadyRunning, b.body.alreadyRunning].sort()).toEqual([
      false,
      true,
    ]);
    expect(await h.context.flex.service.runScheduledIfDue()).toBe(false);
    const running = (await call(h, "GET", "/api/flex/runs")).body.runs;
    expect(running).toHaveLength(1);
    expect(running[0].status).toBe("running");
    expect(
      (await call(h, "GET", "/api/flex/settings")).body.settings.running,
    ).toBe(true);
    // A reset is refused while the fetch job is active.
    expect(
      (
        await call(h, "POST", "/api/maintenance/reset", {
          confirmation: "RESET",
        })
      ).status,
    ).toBe(409);
    release(sendOk());
    await h.context.flex.service.idle();
    expect(h.requests).toHaveLength(2);

    h.clock += 5_000;
    const tooSoon = await call(h, "POST", "/api/flex/fetch", {});
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.code).toBe("FLEX_RATE_LIMITED");
    expect(h.requests).toHaveLength(2);
  });

  it("cancels an in-flight fetch through its job", async () => {
    const h = await start();
    await configure(h);
    let release: (body: string) => void = () => undefined;
    h.replies.push(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const started = await call(h, "POST", "/api/flex/fetch", {});
    await call(h, "POST", `/api/jobs/${started.body.jobId}/cancel`);
    // The transport never answers: cancelling must not wait for it.
    await h.context.flex.service.idle();
    release(sendOk());
    const run = (await call(h, "GET", "/api/flex/runs")).body.runs[0];
    expect(run.status).toBe("cancelled");
    expect(h.requests).toHaveLength(1);
    expect(count(h, "import_previews")).toBe(0);
  });
});

describe("flex scheduler", () => {
  it("runs only while enabled, when due, and stops on close", async () => {
    const h = await start();
    await configure(h);
    const { scheduler, service } = h.context.flex;
    expect(scheduler.running).toBe(true);

    h.replies.push(sendOk(), CSV);
    await scheduler.tick();
    await service.idle();
    expect(h.requests).toHaveLength(2);
    expect((await call(h, "GET", "/api/flex/runs")).body.runs[0]).toMatchObject(
      { trigger: "scheduled", status: "staged" },
    );
    const next = (await call(h, "GET", "/api/flex/settings")).body.settings
      .nextRunAt;
    expect(next).toBe("2026-12-31T10:00:00.000Z");

    // Not due again until the interval has passed.
    h.clock += 23 * 60 * 60 * 1000;
    await scheduler.tick();
    expect(h.requests).toHaveLength(2);
    h.clock += 60 * 60 * 1000;
    h.replies.push(sendOk(), CSV_2);
    await scheduler.tick();
    await service.idle();
    expect(h.requests).toHaveLength(4);

    // Manual-only keeps the feature on but removes the timer.
    await call(h, "PUT", "/api/flex/settings", { intervalHours: 0 });
    expect(scheduler.running).toBe(false);
    await call(h, "PUT", "/api/flex/settings", { intervalHours: 6 });
    expect(scheduler.running).toBe(true);
    await call(h, "PUT", "/api/flex/settings", { enabled: false });
    expect(scheduler.running).toBe(false);
    await call(h, "PUT", "/api/flex/settings", { enabled: true });
    expect(scheduler.running).toBe(true);
    await h.app.close();
    expect(scheduler.running).toBe(false);
  });

  it("restarts the timer from saved settings and fails interrupted runs", async () => {
    const dataDir = tempDir("flex-restart-");
    const first = await start({ dataDir });
    await configure(first);
    first.context.store.db
      .prepare(
        "INSERT INTO flex_fetch_runs (id, trigger, query_id, started_at, status) VALUES ('stuck', 'manual', ?, '2026-12-30T09:00:00.000Z', 'running')",
      )
      .run(QUERY_ID);
    await first.app.close();

    const second = await start({ dataDir });
    expect(second.context.flex.scheduler.running).toBe(true);
    const run = (await call(second, "GET", "/api/flex/runs")).body.runs[0];
    expect(run).toMatchObject({ id: "stuck", status: "failed" });
    expect(second.requests).toHaveLength(0);
  });
});

describe("journal reset", () => {
  it("clears fetch history but keeps Flex settings and the token", async () => {
    const h = await start();
    await configure(h);
    h.replies.push(sendOk(), CSV);
    await fetchAndWait(h);
    mkdirSync(join(h.dataDir, "transcripts"), { recursive: true });

    const reset = await call(h, "POST", "/api/maintenance/reset", {
      confirmation: "RESET",
    });
    expect(reset.status).toBe(200);
    expect(count(h, "flex_fetch_runs")).toBe(0);
    expect(count(h, "import_previews")).toBe(0);
    const settings = (await call(h, "GET", "/api/flex/settings")).body.settings;
    expect(settings).toMatchObject({
      enabled: true,
      queryId: QUERY_ID,
      tokenConfigured: true,
    });
  });
});
