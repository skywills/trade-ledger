import { randomUUID } from "node:crypto";
import type { Id } from "../../shared/domain.js";
import { AppError } from "../../shared/errors.js";
import type { ImportPreview } from "../imports/service.js";
import type { JobService } from "../jobs/service.js";
import type { Store } from "../storage/database.js";
import type { FlexClientOptions } from "./client.js";
import { FLEX_BASE_PATH, FLEX_HOST, redactFlexSecrets } from "./endpoints.js";
import { FlexError } from "./errors.js";
import {
  type FlexRun,
  type FlexRunFinish,
  type FlexSettingsPatch,
  type FlexTrigger,
  finishFlexRun,
  latestFlexRun,
  listFlexRuns,
  readFlexRun,
  readFlexRunPreviewJson,
  readFlexSettings,
  saveFlexSettings,
  startFlexRun,
} from "./repository.js";
import { runFlexFetch } from "./run.js";
import { isScheduledRunDue, scheduleState } from "./schedule.js";
import type { FlexTokenSource, FlexTokenStore } from "./token-store.js";
import type { FlexTransport } from "./transport.js";

export const FLEX_JOB_KIND = "flex-fetch";
/** IBKR allows 10 requests a minute per token; one fetch may use six. */
const DEFAULT_MIN_RUN_GAP_MS = 60_000;

export interface FlexServiceDeps {
  readonly store: Store;
  readonly jobs: JobService;
  readonly tokens: FlexTokenStore;
  readonly transport: FlexTransport;
  /** Statement size guard; the same limit an uploaded file must respect. */
  readonly limitBytes: number;
  readonly now?: () => Date;
  readonly minRunGapMs?: number;
  /** Test seam for the client's sleep, clock and budgets. */
  readonly client?: Partial<Omit<FlexClientOptions, "transport">>;
  readonly onSettingsChanged?: () => void;
}

/** What the API may say about settings. The token itself is never included. */
export interface FlexSettingsView {
  readonly enabled: boolean;
  readonly queryId: string | null;
  readonly intervalHours: number;
  readonly timezone: string | null;
  readonly tokenConfigured: boolean;
  readonly tokenSource: FlexTokenSource;
  readonly lastRunAt: string | null;
  readonly lastStatus: string | null;
  readonly schedulePaused: boolean;
  readonly nextRunAt: string | null;
  readonly running: boolean;
  /** The only place the token and query ID are ever sent. */
  readonly endpoint: string;
}

export type FlexPreviewState = "staged" | "committed" | "gone";

export interface FlexRunView {
  readonly id: Id;
  readonly jobId: Id | null;
  readonly trigger: FlexTrigger;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly status: FlexRun["status"];
  readonly message: string | null;
  readonly errorCode: string | null;
  readonly progress: string | null;
  readonly previewId: Id | null;
  /** Null unless the run staged a preview. */
  readonly previewState: FlexPreviewState | null;
  readonly importId: Id | null;
}

export interface FlexStagedPreview {
  /** Exactly what `POST /api/imports/preview` returned for these bytes. */
  readonly preview: ImportPreview;
  readonly filename: string;
}

export interface FlexFetchStart {
  readonly jobId: Id;
  readonly runId: Id;
  /** True when a fetch was already in flight and this call joined it. */
  readonly alreadyRunning: boolean;
}

interface ActiveRun {
  readonly ids: Promise<{ jobId: Id; runId: Id }>;
  readonly controller: AbortController;
  done: Promise<void>;
}

const FLEX_ENDPOINT = `https://${FLEX_HOST}${FLEX_BASE_PATH}`;

function notReady(message: string): AppError {
  return new AppError("FLEX_NOT_CONFIGURED", message, 409);
}

/**
 * Owns Flex fetch settings, the write-only token and fetch runs. A fetch is a
 * persisted job that downloads one statement and stages it as an ordinary
 * import preview; committing stays a user action. At most one fetch is in
 * flight, and nothing is ever sent unless the feature is enabled.
 */
export class FlexService {
  private active: ActiveRun | null = null;
  private readonly now: () => Date;

  constructor(private readonly deps: FlexServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  settings(): FlexSettingsView {
    const settings = readFlexSettings(this.deps.store);
    const token = this.deps.tokens.status();
    const schedule = scheduleState(
      settings,
      token.configured,
      latestFlexRun(this.deps.store),
      this.now(),
    );
    return {
      enabled: settings.enabled,
      queryId: settings.queryId,
      intervalHours: settings.intervalHours,
      timezone: settings.timezone,
      tokenConfigured: token.configured,
      tokenSource: token.source,
      lastRunAt: settings.lastRunAt,
      lastStatus: settings.lastStatus,
      schedulePaused: schedule.paused,
      nextRunAt: schedule.nextRunAt,
      running: this.active !== null,
      endpoint: FLEX_ENDPOINT,
    };
  }

  async updateSettings(patch: FlexSettingsPatch): Promise<FlexSettingsView> {
    await saveFlexSettings(this.deps.store, patch, this.now().toISOString());
    return this.changed();
  }

  async setToken(token: string): Promise<FlexSettingsView> {
    this.deps.tokens.write(token);
    return this.updateSettings({});
  }

  async removeToken(): Promise<FlexSettingsView> {
    this.deps.tokens.remove();
    return this.updateSettings({});
  }

  /** True while a timer should exist: enabled with a non-manual interval. */
  wantsSchedule(): boolean {
    const settings = readFlexSettings(this.deps.store);
    return settings.enabled && settings.intervalHours > 0;
  }

  runs(limit: number): FlexRunView[] {
    const now = this.now().toISOString();
    return listFlexRuns(this.deps.store, limit).map((run) =>
      this.toView(run, now),
    );
  }

  /** The staged preview of a run, in the shape the import preview route returns. */
  runPreview(runId: Id): FlexStagedPreview {
    const run = readFlexRun(this.deps.store, runId);
    if (run === null) {
      throw new AppError("FLEX_RUN_NOT_FOUND", "No such Flex fetch.", 404);
    }
    const json = readFlexRunPreviewJson(this.deps.store, runId);
    const state = previewState(run, this.now().toISOString());
    if (state !== "staged" || json === null) {
      throw new AppError(
        "FLEX_PREVIEW_GONE",
        state === "committed"
          ? "This statement has already been imported."
          : "The staged preview has expired or was discarded. Fetch the statement again.",
        410,
      );
    }
    return {
      preview: JSON.parse(json) as ImportPreview,
      filename: run.previewFilename ?? "",
    };
  }

  /**
   * Starts a fetch and resolves with its job as soon as it is recorded. A
   * second call while one is in flight joins it instead of starting another.
   */
  async fetchNow(trigger: FlexTrigger = "manual"): Promise<FlexFetchStart> {
    // Everything up to the assignment of `active` is synchronous, so two
    // callers can never both start a run.
    const settings = readFlexSettings(this.deps.store);
    if (!settings.enabled) {
      throw new AppError(
        "FLEX_DISABLED",
        "IBKR Flex fetch is turned off. Turn it on before fetching.",
        409,
      );
    }
    if (this.active !== null) {
      return { ...(await this.active.ids), alreadyRunning: true };
    }
    if (settings.queryId === null)
      throw notReady("Enter a Flex query ID first.");
    const token = this.deps.tokens.read();
    if (token === null) throw notReady("Save a Flex token first.");
    this.assertRunGap(settings.lastRunAt);

    const controller = new AbortController();
    const queryId = settings.queryId;
    const ids = this.begin(trigger, queryId, controller);
    const active: ActiveRun = { ids, controller, done: Promise.resolve() };
    active.done = ids
      .then(({ jobId, runId }) =>
        this.execute(
          { jobId, runId, token, queryId, controller },
          settings.timezone,
        ),
      )
      .catch(() => undefined)
      .finally(() => {
        if (this.active === active) this.active = null;
      });
    this.active = active;
    return { ...(await ids), alreadyRunning: false };
  }

  /** Scheduler entry point: fetches only when a scheduled run is due. */
  async runScheduledIfDue(): Promise<boolean> {
    if (this.active !== null) return false;
    const now = this.now();
    const state = scheduleState(
      readFlexSettings(this.deps.store),
      this.deps.tokens.status().configured,
      latestFlexRun(this.deps.store),
      now,
    );
    if (!isScheduledRunDue(state, now)) return false;
    await this.fetchNow("scheduled");
    return true;
  }

  /** Resolves once no fetch is in flight. */
  async idle(): Promise<void> {
    while (this.active !== null) await this.active.done;
  }

  /** Aborts an in-flight fetch and waits for it to record its outcome. */
  async close(): Promise<void> {
    this.active?.controller.abort();
    await this.idle();
  }

  private changed(): FlexSettingsView {
    this.deps.onSettingsChanged?.();
    return this.settings();
  }

  private assertRunGap(lastRunAt: string | null): void {
    const gap = this.deps.minRunGapMs ?? DEFAULT_MIN_RUN_GAP_MS;
    const last = lastRunAt === null ? Number.NaN : Date.parse(lastRunAt);
    const waitMs = last + gap - this.now().getTime();
    if (Number.isNaN(last) || waitMs <= 0) return;
    throw new AppError(
      "FLEX_RATE_LIMITED",
      `IBKR limits how often a token may be used. Wait ${Math.ceil(waitMs / 1000)} seconds before fetching again.`,
      429,
    );
  }

  private async begin(
    trigger: FlexTrigger,
    queryId: string,
    controller: AbortController,
  ): Promise<{ jobId: Id; runId: Id }> {
    const { jobs, store } = this.deps;
    // The job record holds the query ID and trigger only, never the token.
    const jobId = await jobs.create(FLEX_JOB_KIND, { queryId, trigger });
    jobs.register(jobId, controller);
    const runId = randomUUID();
    try {
      await startFlexRun(store, {
        id: runId,
        jobId,
        trigger,
        queryId,
        startedAt: this.now().toISOString(),
      });
    } catch (error) {
      await jobs.finishIfRunning(
        jobId,
        "failed",
        "Could not record the fetch.",
      );
      throw error;
    }
    return { jobId, runId };
  }

  private async execute(
    run: {
      jobId: Id;
      runId: Id;
      token: string;
      queryId: string;
      controller: AbortController;
    },
    timezone: string | null,
  ): Promise<void> {
    const { jobs, store } = this.deps;
    const finish = await this.attempt(run, timezone);
    await finishFlexRun(store, run.runId, finish);
    const jobStatus =
      finish.status === "failed" || finish.status === "cancelled"
        ? finish.status
        : "complete";
    await jobs.finishIfRunning(
      run.jobId,
      jobStatus,
      jobStatus === "complete" ? undefined : finish.message,
    );
  }

  private async attempt(
    run: {
      jobId: Id;
      token: string;
      queryId: string;
      controller: AbortController;
    },
    timezone: string | null,
  ): Promise<FlexRunFinish> {
    const { jobs, store } = this.deps;
    try {
      const outcome = await runFlexFetch({
        store,
        token: run.token,
        queryId: run.queryId,
        timezone,
        limitBytes: this.deps.limitBytes,
        now: this.now(),
        signal: run.controller.signal,
        client: { ...this.deps.client, transport: this.deps.transport },
        onProgress: (progress) => {
          jobs.progress(run.jobId, progress).catch(() => undefined);
        },
      });
      return { ...outcome, finishedAt: this.now().toISOString() };
    } catch (error) {
      return this.failure(error, run.token, run.controller.signal.aborted);
    }
  }

  private failure(
    error: unknown,
    token: string,
    aborted: boolean,
  ): FlexRunFinish {
    const cancelled =
      aborted || (error instanceof FlexError && error.kind === "cancelled");
    const message =
      error instanceof AppError
        ? error.message
        : "The Flex fetch failed unexpectedly.";
    return {
      status: cancelled ? "cancelled" : "failed",
      // Defence in depth: every recorded message is redacted once more.
      message: redactFlexSecrets(message, token),
      finishedAt: this.now().toISOString(),
      errorCode: error instanceof AppError ? error.code : "FLEX_UNEXPECTED",
      blocking: error instanceof FlexError && error.blocking,
    };
  }

  private toView(run: FlexRun, now: string): FlexRunView {
    const job =
      run.status === "running" && run.jobId !== null
        ? this.deps.jobs.read(run.jobId)
        : null;
    const state = run.status === "staged" ? previewState(run, now) : null;
    return {
      id: run.id,
      jobId: run.jobId,
      trigger: run.trigger,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      status: run.status,
      message: run.message,
      errorCode: run.errorCode,
      progress: job?.progress ?? null,
      previewId: run.previewId,
      previewState: state,
      importId: run.importId ?? run.previewImportId,
    };
  }
}

function previewState(run: FlexRun, now: string): FlexPreviewState {
  if (run.previewStatus === "committed") return "committed";
  if (
    run.previewStatus === "staged" &&
    run.previewExpiresAt !== null &&
    run.previewExpiresAt > now
  )
    return "staged";
  return "gone";
}
