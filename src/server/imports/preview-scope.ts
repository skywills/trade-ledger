import type { RawRow } from "../../shared/domain.js";
import { normalizeDate } from "../../shared/timestamps.js";

/** Which accounts a file covers and the calendar span of its activity. */
export interface ImportScope {
  /** Distinct account ids on activity rows, sorted. */
  accounts: string[];
  /** Earliest and latest activity date (ISO), or null when none is readable. */
  activity: { from: string; to: string } | null;
}

const ACTIVITY_KINDS: ReadonlySet<RawRow["kind"]> = new Set([
  "execution",
  "cash",
]);

/** Date columns in order of preference: trade time, trade date, cash date. */
const DATE_FIELDS = ["DateTime", "TradeDate", "Date"] as const;

function activityDate(fields: Record<string, string>): string | null {
  for (const name of DATE_FIELDS) {
    const date = normalizeDate(fields[name]);
    if (date !== null) return date;
  }
  return null;
}

/**
 * Summarizes the scope of a parsed file for the import preview. Only
 * executions, cash and dated broker statements count. Lots, other summaries and
 * quarantined rows are excluded so a stray value cannot widen the range.
 */
export function summarizeImportScope(rows: readonly RawRow[]): ImportScope {
  const activityRows = rows.filter(
    (row) =>
      ACTIVITY_KINDS.has(row.kind) ||
      row.section === "ChangeInNAV" ||
      row.section === "OpenPositions",
  );
  const accounts = [
    ...new Set(
      activityRows
        .map((row) => (row.fields["ClientAccountID"] ?? "").trim())
        .filter((account) => account !== ""),
    ),
  ].sort();
  const dates = activityRows
    .flatMap((row) =>
      row.section === "ChangeInNAV"
        ? [normalizeDate(row.fields.FromDate), normalizeDate(row.fields.ToDate)]
        : row.section === "OpenPositions"
          ? [normalizeDate(row.fields.ReportDate)]
          : [activityDate(row.fields)],
    )
    .filter((date): date is string => date !== null)
    .sort();
  const from = dates[0];
  const to = dates.at(-1);
  return {
    accounts,
    activity: from === undefined || to === undefined ? null : { from, to },
  };
}
