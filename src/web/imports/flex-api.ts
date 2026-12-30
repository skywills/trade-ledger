import { z } from "zod";
import { request, requestJson } from "../api.js";

/**
 * Browser client for IBKR Flex fetch. The token is write-only: it is sent by
 * `saveToken` and no response schema here has a field that could carry it.
 */

export const FlexSettingsSchema = z.object({
  enabled: z.boolean(),
  queryId: z.string().nullable(),
  intervalHours: z.number().int(),
  timezone: z.string().nullable(),
  tokenConfigured: z.boolean(),
  tokenSource: z.enum(["none", "stored", "mounted"]),
  lastRunAt: z.string().nullable(),
  lastStatus: z.string().nullable(),
  schedulePaused: z.boolean(),
  nextRunAt: z.string().nullable(),
  running: z.boolean(),
  endpoint: z.string(),
});

export const FlexRunSchema = z.object({
  id: z.string(),
  jobId: z.string().nullable(),
  trigger: z.enum(["manual", "scheduled"]),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  status: z.enum(["running", "staged", "duplicate", "failed", "cancelled"]),
  message: z.string().nullable(),
  errorCode: z.string().nullable(),
  progress: z.string().nullable(),
  previewId: z.string().nullable(),
  previewState: z.enum(["staged", "committed", "gone"]).nullable(),
  importId: z.string().nullable(),
});

/**
 * A staged preview exactly as `POST /api/imports/preview` returns it. Unknown
 * fields pass through untouched so the Imports page can validate it with its
 * own preview schema.
 */
export const FlexStagedPreviewSchema = z.object({
  filename: z.string(),
  preview: z.looseObject({ id: z.string(), committable: z.boolean() }),
});

const SettingsEnvelope = z.object({ settings: FlexSettingsSchema });
const RunsEnvelope = z.object({ runs: z.array(FlexRunSchema) });
const FetchStartSchema = z.object({
  jobId: z.string(),
  runId: z.string(),
  alreadyRunning: z.boolean(),
});

export type FlexSettings = z.infer<typeof FlexSettingsSchema>;
export type FlexRun = z.infer<typeof FlexRunSchema>;
export type FlexStagedPreview = z.infer<typeof FlexStagedPreviewSchema>;
export type FlexFetchStart = z.infer<typeof FetchStartSchema>;

export interface FlexSettingsPatch {
  enabled?: boolean;
  queryId?: string | null;
  intervalHours?: number;
}

export interface FlexApi {
  settings(signal?: AbortSignal): Promise<FlexSettings>;
  saveSettings(patch: FlexSettingsPatch): Promise<FlexSettings>;
  saveToken(token: string): Promise<FlexSettings>;
  removeToken(): Promise<FlexSettings>;
  fetchNow(): Promise<FlexFetchStart>;
  runs(signal?: AbortSignal): Promise<FlexRun[]>;
  runPreview(runId: string): Promise<FlexStagedPreview>;
}

const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

export const flexApi: FlexApi = {
  async settings(signal) {
    const body = await request("/api/flex/settings", SettingsEnvelope, {
      ...withSignal(signal),
    });
    return body.settings;
  },
  async saveSettings(patch) {
    return (
      await requestJson("/api/flex/settings", SettingsEnvelope, "PUT", patch)
    ).settings;
  },
  async saveToken(token) {
    return (
      await requestJson("/api/flex/token", SettingsEnvelope, "PUT", { token })
    ).settings;
  },
  async removeToken() {
    return (await requestJson("/api/flex/token", SettingsEnvelope, "DELETE"))
      .settings;
  },
  fetchNow() {
    return requestJson("/api/flex/fetch", FetchStartSchema, "POST", {});
  },
  async runs(signal) {
    const body = await request("/api/flex/runs?limit=10", RunsEnvelope, {
      ...withSignal(signal),
    });
    return body.runs;
  },
  runPreview(runId) {
    return request(
      `/api/flex/runs/${encodeURIComponent(runId)}/preview`,
      FlexStagedPreviewSchema,
    );
  },
};

export const FLEX_INTERVAL_OPTIONS: ReadonlyArray<{
  hours: number;
  label: string;
}> = [
  { hours: 0, label: "Only when I choose Fetch now" },
  { hours: 6, label: "Every 6 hours" },
  { hours: 12, label: "Every 12 hours" },
  { hours: 24, label: "Once a day" },
  { hours: 168, label: "Once a week" },
];

export const FLEX_QUERY_ID = /^[0-9]{1,20}$/;
export const FLEX_TOKEN = /^[A-Za-z0-9_-]{8,256}$/;

export type FlexTone = "neutral" | "success" | "warn" | "danger" | "accent";

export interface FlexRunLabel {
  readonly label: string;
  readonly tone: FlexTone;
}

/** The outcome badge for one fetch, following what happened to its preview. */
export function flexRunLabel(run: FlexRun): FlexRunLabel {
  if (run.status === "running") return { label: "Fetching", tone: "accent" };
  if (run.status === "failed") return { label: "Failed", tone: "danger" };
  if (run.status === "cancelled")
    return { label: "Cancelled", tone: "neutral" };
  if (run.status === "duplicate")
    return { label: "Already imported", tone: "neutral" };
  if (run.previewState === "committed")
    return { label: "Imported", tone: "success" };
  if (run.previewState === "gone")
    return { label: "Preview expired", tone: "neutral" };
  return { label: "Staged for review", tone: "warn" };
}

/** Why "Fetch now" is unavailable, or null when it can run. */
export function flexFetchBlocker(settings: FlexSettings): string | null {
  if (!settings.enabled) return "Turn on IBKR fetch first.";
  if (settings.queryId === null) return "Save a Flex query ID first.";
  if (!settings.tokenConfigured) return "Save a Flex token first.";
  return null;
}

export function flexStateLabel(settings: FlexSettings): FlexRunLabel {
  if (!settings.enabled) return { label: "Off", tone: "neutral" };
  if (settings.schedulePaused)
    return { label: "Schedule paused", tone: "danger" };
  if (flexFetchBlocker(settings) !== null)
    return { label: "Setup needed", tone: "warn" };
  return { label: "On", tone: "success" };
}

export function flexEndpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}
