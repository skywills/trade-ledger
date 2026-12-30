import "./filter-bar.css";
import "./journal.css";
import type { SortKey, SortState } from "../../shared/journal-view.js";
import { formatCount } from "../../shared/money.js";
import { useJson } from "../api.js";
import { BuildBadge, ErrorPanel, Loading, PageLinks } from "../components.js";
import { Link, navigate, useQuery } from "../navigation.js";
import { JournalViewEnvelope } from "./api.js";
import { JournalFilterBar } from "./JournalFilterBar.js";
import { JournalCards, JournalTable } from "./JournalRows.js";
import {
  effectiveJournalSort,
  hasJournalFilterInput,
  hasJournalFilters,
  journalApiPath,
  journalHref,
  nextJournalSort,
  readJournalView,
} from "./query.js";
import { useNarrow } from "./useNarrow.js";

const AMOUNT_SORTS: readonly SortKey[] = [
  "brokerPnl",
  "reconstructedPnl",
  "openingAmount",
];

/**
 * The journal: newest trades first, filtered and sorted by the server across
 * the whole build, with the view kept in the query string. A table on wide
 * screens and stacked cards on a phone.
 */
export function JournalPage() {
  const narrow = useNarrow();
  const params = useQuery();
  const view = readJournalView(params);
  const sort = effectiveJournalSort(view);
  const filtered = hasJournalFilters(view);
  const remote = useJson(journalApiPath(view), JournalViewEnvelope);
  const rows = remote.data?.items ?? [];
  const total = remote.data?.total ?? 0;
  const currencies = remote.data?.currencies ?? [];
  const unresolved = remote.data?.unresolved ?? 0;
  const buildQuery = remote.data?.buildId
    ? `?expectedBuildId=${encodeURIComponent(remote.data.buildId)}`
    : "";
  const strategyHref = (id: string) =>
    `/strategies/${encodeURIComponent(id)}${buildQuery}`;

  function update(changes: Record<string, string>, replace = false) {
    navigate(journalHref(params, changes), { replace });
  }
  function setSort(next: SortState | null) {
    update({ sort: next?.key ?? "", order: next?.direction ?? "" });
  }

  if (remote.status === "loading" && !remote.data) {
    return <Loading label="Loading journal…" testId="journal-loading" />;
  }
  if (remote.status === "error") {
    return (
      <ErrorPanel
        message={remote.error?.message ?? "Failed to load the journal."}
        onRetry={remote.reload}
      />
    );
  }

  return (
    <section>
      <h2>Journal</h2>
      <p>
        <Link to="/lifecycles">View complete trade lifecycles</Link>
      </p>
      <BuildBadge
        buildId={remote.data?.buildId ?? null}
        stale={remote.data?.stale ?? false}
      />
      {(currencies.length > 0 || hasJournalFilterInput(view)) && (
        <JournalFilterBar
          view={view}
          choices={{
            currencies,
            types: remote.data?.types ?? [],
            underlyings: remote.data?.underlyings ?? [],
            tags: remote.data?.tagChoices,
          }}
          total={total}
          updating={remote.status === "loading"}
          compact={narrow}
          onChange={update}
          onSort={setSort}
        />
      )}
      {unresolved > 0 && view.status !== "unresolved" && (
        <p className="journal-review-note" data-testid="journal-review-note">
          {formatCount(unresolved)}{" "}
          {unresolved === 1 ? "position needs" : "positions need"} review
          because the journal could not work out the trade.
          <Link to={journalHref(params, { status: "unresolved" })}>
            Show {unresolved === 1 ? "it" : "them"}
          </Link>
        </p>
      )}
      {!view.currency &&
        currencies.length > 1 &&
        AMOUNT_SORTS.includes(sort.key) && (
          <p className="muted" role="note">
            Sorted by the numeric amount in each row’s currency, without
            conversion.
          </p>
        )}
      {rows.length > 0 &&
        (narrow ? (
          <JournalCards rows={rows} strategyHref={strategyHref} />
        ) : (
          <JournalTable
            rows={rows}
            strategyHref={strategyHref}
            sort={sort}
            onSort={(column) => setSort(nextJournalSort(view.sort, column))}
          />
        ))}
      {remote.data && (
        <PageLinks
          {...remote.data}
          href={(n) => journalHref(params, { page: String(n) })}
        />
      )}
      {remote.status === "ready" &&
      rows.length === 0 &&
      remote.data?.buildId ? (
        total > 0 ? (
          <p className="empty-state">
            No strategies on this page.{" "}
            <Link to={journalHref(params, { page: "" })}>
              Go to the first page
            </Link>
          </p>
        ) : filtered ? (
          <p className="empty-state" data-testid="journal-no-matches">
            No strategies match these filters.
          </p>
        ) : (
          <p className="empty-state" data-testid="journal-empty">
            No strategies in the active build.{" "}
            <Link to="/imports">Import a flex CSV</Link> and rebuild.
          </p>
        )
      ) : null}
    </section>
  );
}
