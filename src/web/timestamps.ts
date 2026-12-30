import { normalizeDate } from "../shared/timestamps.js";

/**
 * Display formatting for timestamps. Instants (UTC ISO strings written by the
 * server) are shown in the viewer's zone; calendar dates from broker files are
 * never shifted. Callers keep the exact value in `<time dateTime>`.
 */

interface InstantOptions {
  locale?: string;
  timeZone?: string;
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** "Dec 30, 2026, 04:05" (locale-formatted) for a valid ISO instant; the source text otherwise. */
export function formatInstant(
  value: string,
  { locale, timeZone }: InstantOptions = {},
): string {
  const time = INSTANT.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(time);
}

/** "Aug 14, 2026" (locale-formatted) for an ISO calendar date; the source text otherwise. */
export function formatCalendarDate(value: string, locale?: string): string {
  const date = normalizeDate(value);
  if (date === null) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(Date.parse(`${date}T00:00:00Z`));
}

/** "Aug 14, 2026 – Sep 30, 2026", or one date when both ends are the same day. */
export function formatDateRange(
  range: { from: string; to: string },
  locale?: string,
): string {
  const from = formatCalendarDate(range.from, locale);
  if (range.from === range.to) return from;
  return `${from} – ${formatCalendarDate(range.to, locale)}`;
}
