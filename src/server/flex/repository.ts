import type { Id } from "../../shared/domain.js";
import { type Store, write } from "../storage/database.js";

export type FlexTrigger = "manual" | "scheduled";
export type FlexRunStatus =
  | "running"
  | "staged"
  | "duplicate"
  | "failed"
  | "cancelled";

export interface FlexSettings {
  readonly enabled: boolean;
  readonly queryId: string | null;
  /** 0 means manual fetches only. */
  readonly intervalHours: number;
  readonly timezone: string | null;
  readonly lastRunAt: string | null;
  readonly lastStatus: string | null;
  readonly updatedAt: string;
}

export type FlexSettingsPatch = Partial<
  Pick<FlexSettings, "enabled" | "queryId" | "intervalHours" | "timezone">
>;

export interface FlexRun {
  readonly id: Id;
  readonly jobId: Id | null;
  readonly trigger: FlexTrigger;
  readonly queryId: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly status: FlexRunStatus;
  readonly message: string | null;
  readonly errorCode: string | null;
  readonly blocking: boolean;
  readonly previewId: Id | null;
  readonly importId: Id | null;
  readonly byteSize: number | null;
  /** State of the linked preview row, or null when it no longer exists. */
  readonly previewStatus: string | null;
  readonly previewExpiresAt: string | null;
  readonly previewImportId: Id | null;
  readonly previewFilename: string | null;
}

export interface FlexRunStart {
  readonly id: Id;
  readonly jobId: Id;
  readonly trigger: FlexTrigger;
  readonly queryId: string;
  readonly startedAt: string;
}

export interface FlexRunFinish {
  readonly status: Exclude<FlexRunStatus, "running">;
  readonly message: string;
  readonly finishedAt: string;
  readonly errorCode?: string | null;
  readonly blocking?: boolean;
  readonly previewId?: Id | null;
  readonly previewJson?: string | null;
  readonly importId?: Id | null;
  readonly sha256?: string | null;
  readonly byteSize?: number | null;
}

const RUN_RETENTION = 200;

interface SettingsRow {
  enabled: number;
  query_id: string | null;
  interval_hours: number;
  timezone: string | null;
  last_run_at: string | null;
  last_status: string | null;
  updated_at: string;
}

interface RunRow {
  id: string;
  job_id: string | null;
  trigger: FlexTrigger;
  query_id: string;
  started_at: string;
  finished_at: string | null;
  status: FlexRunStatus;
  message: string | null;
  error_code: string | null;
  blocking: number;
  preview_id: string | null;
  import_id: string | null;
  byte_size: number | null;
  preview_status: string | null;
  preview_expires_at: string | null;
  preview_import_id: string | null;
  preview_filename: string | null;
}

const RUN_SELECT = `
  SELECT r.id, r.job_id, r.trigger, r.query_id, r.started_at, r.finished_at,
         r.status, r.message, r.error_code, r.blocking, r.preview_id,
         r.import_id, r.byte_size,
         p.status AS preview_status, p.expires_at AS preview_expires_at,
         p.filename AS preview_filename,
         json_extract(p.preview_json, '$.importId') AS preview_import_id
  FROM flex_fetch_runs r
  LEFT JOIN import_previews p ON p.id = r.preview_id`;

function toRun(row: RunRow): FlexRun {
  return {
    id: row.id,
    jobId: row.job_id,
    trigger: row.trigger,
    queryId: row.query_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    status: row.status,
    message: row.message,
    errorCode: row.error_code,
    blocking: row.blocking === 1,
    previewId: row.preview_id,
    importId: row.import_id,
    byteSize: row.byte_size,
    previewStatus: row.preview_status,
    previewExpiresAt: row.preview_expires_at,
    previewImportId: row.preview_import_id,
    previewFilename: row.preview_filename,
  };
}

export function readFlexSettings(store: Store): FlexSettings {
  const row = store.db
    .prepare(
      `SELECT enabled, query_id, interval_hours, timezone, last_run_at,
              last_status, updated_at
       FROM flex_settings WHERE singleton = 1`,
    )
    .get() as SettingsRow | undefined;
  if (row === undefined) {
    throw new Error("flex_settings is missing its singleton row.");
  }
  return {
    enabled: row.enabled === 1,
    queryId: row.query_id,
    intervalHours: row.interval_hours,
    timezone: row.timezone,
    lastRunAt: row.last_run_at,
    lastStatus: row.last_status,
    updatedAt: row.updated_at,
  };
}

/** Applies a patch and stamps `updated_at`, which also lifts a schedule pause. */
export async function saveFlexSettings(
  store: Store,
  patch: FlexSettingsPatch,
  now: string,
): Promise<FlexSettings> {
  await write(store, () => {
    const next = { ...readFlexSettings(store), ...patch };
    store.db
      .prepare(
        `UPDATE flex_settings
         SET enabled = ?, query_id = ?, interval_hours = ?, timezone = ?,
             updated_at = ?
         WHERE singleton = 1`,
      )
      .run(
        next.enabled ? 1 : 0,
        next.queryId,
        next.intervalHours,
        next.timezone,
        now,
      );
  });
  return readFlexSettings(store);
}

export function startFlexRun(store: Store, run: FlexRunStart): Promise<void> {
  return write(store, () => {
    store.db
      .prepare(
        `INSERT INTO flex_fetch_runs
           (id, job_id, trigger, query_id, started_at, status)
         VALUES (?, ?, ?, ?, ?, 'running')`,
      )
      .run(run.id, run.jobId, run.trigger, run.queryId, run.startedAt);
    store.db
      .prepare(
        `UPDATE flex_settings SET last_run_at = ?, last_status = 'running'
         WHERE singleton = 1`,
      )
      .run(run.startedAt);
    store.db
      .prepare(
        `DELETE FROM flex_fetch_runs WHERE id NOT IN (
           SELECT id FROM flex_fetch_runs
           ORDER BY started_at DESC, rowid DESC LIMIT ?
         )`,
      )
      .run(RUN_RETENTION);
  });
}

export function finishFlexRun(
  store: Store,
  runId: Id,
  finish: FlexRunFinish,
): Promise<void> {
  return write(store, () => {
    store.db
      .prepare(
        `UPDATE flex_fetch_runs
         SET status = ?, message = ?, finished_at = ?, error_code = ?,
             blocking = ?, preview_id = ?, preview_json = ?, import_id = ?,
             sha256 = ?, byte_size = ?
         WHERE id = ? AND status = 'running'`,
      )
      .run(
        finish.status,
        finish.message,
        finish.finishedAt,
        finish.errorCode ?? null,
        finish.blocking === true ? 1 : 0,
        finish.previewId ?? null,
        finish.previewJson ?? null,
        finish.importId ?? null,
        finish.sha256 ?? null,
        finish.byteSize ?? null,
        runId,
      );
    store.db
      .prepare("UPDATE flex_settings SET last_status = ? WHERE singleton = 1")
      .run(finish.status);
  });
}

/** Fails runs a dead process left `running`; safe on a fresh store. */
export function recoverFlexRuns(store: Store, now: string): Promise<void> {
  return write(store, () => {
    const result = store.db
      .prepare(
        `UPDATE flex_fetch_runs
         SET status = 'failed', finished_at = ?,
             message = 'The journal stopped before this fetch finished.'
         WHERE status = 'running'`,
      )
      .run(now);
    if (result.changes === 0) return;
    store.db
      .prepare(
        `UPDATE flex_settings SET last_status = 'failed'
         WHERE singleton = 1 AND last_status = 'running'`,
      )
      .run();
  });
}

export function listFlexRuns(store: Store, limit: number): FlexRun[] {
  const rows = store.db
    .prepare(`${RUN_SELECT} ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?`)
    .all(limit) as RunRow[];
  return rows.map(toRun);
}

export function readFlexRun(store: Store, runId: Id): FlexRun | null {
  const row = store.db.prepare(`${RUN_SELECT} WHERE r.id = ?`).get(runId) as
    | RunRow
    | undefined;
  return row === undefined ? null : toRun(row);
}

export function latestFlexRun(store: Store): FlexRun | null {
  return listFlexRuns(store, 1)[0] ?? null;
}

export function readFlexRunPreviewJson(store: Store, runId: Id): string | null {
  const row = store.db
    .prepare("SELECT preview_json FROM flex_fetch_runs WHERE id = ?")
    .get(runId) as { preview_json: string | null } | undefined;
  return row?.preview_json ?? null;
}

export function findImportBySha(store: Store, sha256: string): Id | null {
  const row = store.db
    .prepare("SELECT id FROM imports WHERE sha256 = ? LIMIT 1")
    .get(sha256) as { id: string } | undefined;
  return row?.id ?? null;
}

export interface StagedFlexPreview {
  readonly previewId: Id;
  readonly previewJson: string;
}

/** An earlier fetch's preview of the same bytes that is still awaiting review. */
export function findStagedFlexPreview(
  store: Store,
  sha256: string,
  now: string,
): StagedFlexPreview | null {
  const row = store.db
    .prepare(
      `SELECT r.preview_id AS previewId, r.preview_json AS previewJson
       FROM flex_fetch_runs r
       JOIN import_previews p ON p.id = r.preview_id
       WHERE r.sha256 = ? AND r.preview_json IS NOT NULL
         AND p.status = 'staged' AND p.expires_at > ?
       ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1`,
    )
    .get(sha256, now) as StagedFlexPreview | undefined;
  return row ?? null;
}
