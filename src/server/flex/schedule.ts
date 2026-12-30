import type { FlexRun, FlexSettings } from "./repository.js";

const HOUR_MS = 60 * 60 * 1000;

export interface ScheduleState {
  /** A blocking failure stops scheduled runs until settings or token change. */
  readonly paused: boolean;
  /** When the next scheduled run may start, or null when none will. */
  readonly nextRunAt: string | null;
}

/**
 * A schedule pauses after a failure that will repeat (bad token, bad query,
 * XML format) so the journal never keeps presenting a rejected token to IBKR.
 * Saving settings or replacing the token stamps `updatedAt` and resumes it.
 */
export function isSchedulePaused(
  settings: FlexSettings,
  latest: FlexRun | null,
): boolean {
  return (
    latest !== null &&
    latest.status === "failed" &&
    latest.blocking &&
    settings.updatedAt <= latest.startedAt
  );
}

export function scheduleState(
  settings: FlexSettings,
  tokenConfigured: boolean,
  latest: FlexRun | null,
  now: Date,
): ScheduleState {
  const paused = isSchedulePaused(settings, latest);
  const active =
    settings.enabled &&
    settings.intervalHours > 0 &&
    settings.queryId !== null &&
    tokenConfigured &&
    !paused;
  if (!active) return { paused, nextRunAt: null };
  const last =
    settings.lastRunAt === null ? Number.NaN : Date.parse(settings.lastRunAt);
  const next = Number.isNaN(last)
    ? now.getTime()
    : last + settings.intervalHours * HOUR_MS;
  return { paused, nextRunAt: new Date(next).toISOString() };
}

export function isScheduledRunDue(state: ScheduleState, now: Date): boolean {
  return (
    state.nextRunAt !== null && Date.parse(state.nextRunAt) <= now.getTime()
  );
}
