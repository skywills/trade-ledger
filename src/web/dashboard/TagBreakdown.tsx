import type {
  AnalyticsQuery,
  AnalyticsResponse,
  GroupRow,
} from "../../shared/analytics.js";
import { type TagDimension, UNTAGGED_KEY } from "../../shared/trade-tags.js";
import { Link } from "../navigation.js";
import { BreakdownTable } from "./BreakdownTable.js";

const SECTIONS = [
  ["setup", "bySetup", "Performance by setup"],
  ["mistake", "byMistake", "Performance by mistake category"],
  ["tag", "byTag", "Performance by tag"],
] as const satisfies readonly (readonly [
  TagDimension,
  "byTag" | "bySetup" | "byMistake",
  string,
])[];

/** The filter value a breakdown row stands for. */
export function tagFilterValue(groupKey: string): string {
  return groupKey === UNTAGGED_KEY
    ? UNTAGGED_KEY
    : groupKey.replace(/^value:/, "");
}

function hasLabelledGroup(rows: readonly GroupRow[] | undefined): boolean {
  return (rows ?? []).some((row) => row.key !== UNTAGGED_KEY);
}

/**
 * Closed-trade results grouped by the trader's own labels. A trade is counted
 * in every group it is labelled with, so the rows overlap; the note says so
 * instead of letting the tables be read as a split of the total.
 */
export function TagBreakdown({
  data,
  onFilter,
}: {
  data: AnalyticsResponse;
  /** Narrows the dashboard to one group; omitted, the rows are plain text. */
  onFilter?: ((patch: Partial<AnalyticsQuery>) => void) | undefined;
}) {
  const currency = data.filters.currency ?? "";
  const lifecycle = data.unit !== "strategy";
  if (
    data.byTag === undefined ||
    data.bySetup === undefined ||
    data.byMistake === undefined
  )
    return (
      <section aria-labelledby="tag-breakdown-heading">
        <h3 id="tag-breakdown-heading">Performance by tag / setup / mistake</h3>
        <p className="dashboard-muted" data-testid="tag-breakdown-unavailable">
          Unavailable: this build was read without its trade tags.
        </p>
      </section>
    );
  const labelled = SECTIONS.some(([, field]) => hasLabelledGroup(data[field]));
  return (
    <section
      aria-labelledby="tag-breakdown-heading"
      data-testid="tag-breakdown"
    >
      <h3 id="tag-breakdown-heading">Performance by tag / setup / mistake</h3>
      {labelled ? (
        <p className="dashboard-muted" data-testid="tag-breakdown-overlap">
          {lifecycle
            ? "A trade lifecycle carries every setup, mistake category and tag of its component strategies. "
            : ""}
          A trade with several labels is counted in each of their groups, so the
          groups overlap and do not add up to the total. Trades without a label
          are grouped separately.
        </p>
      ) : (
        <p className="dashboard-muted" data-testid="tag-breakdown-empty">
          No closed trade in this selection is labelled yet. Add a setup,
          mistake categories or tags on a strategy page in the{" "}
          <Link to="/journal">Journal</Link>.
        </p>
      )}
      {data.stale ? (
        <p className="dashboard-muted" role="note">
          Labels saved after this build are not counted until the journal is
          rebuilt.
        </p>
      ) : null}
      {labelled ? (
        <div className="dashboard-two-column">
          {SECTIONS.map(([dimension, field, title]) => (
            <BreakdownTable
              key={dimension}
              title={title}
              rows={data[field] ?? []}
              currency={currency}
              onSelect={
                onFilter
                  ? (key) => onFilter({ [dimension]: tagFilterValue(key) })
                  : undefined
              }
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** Display text for the value of an active tag, setup or mistake filter. */
export function tagFilterText(value: string): string {
  return value === UNTAGGED_KEY ? "none" : value;
}
