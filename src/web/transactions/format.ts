import { normalizeTimestamp } from "../../shared/timestamps.js";
import { formatCalendarDate } from "../timestamps.js";

/**
 * Display text for a broker execution time. The source records a wall-clock
 * time in the broker's report timezone, so it is formatted as written and
 * never shifted into the viewer's zone.
 */
export function formatTradeTime(
  raw: string,
  { locale }: { locale?: string } = {},
): string {
  const parsed = normalizeTimestamp(raw);
  if (parsed.status === "absent") return "—";
  if (parsed.status === "invalid") return raw;
  if (parsed.timestamp === parsed.date)
    return formatCalendarDate(parsed.date, locale);
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(Date.parse(`${parsed.timestamp.slice(0, 19)}Z`));
}
