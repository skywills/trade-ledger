import "../journal/filter-bar.css";
import { useState } from "react";
import { z } from "zod";
import { TransactionsEnvelope, useJson } from "../api.js";
import { ErrorPanel, Loading, PageLinks } from "../components.js";
import { useNarrow } from "../journal/useNarrow.js";
import { Link, navigate, useQuery } from "../navigation.js";
import {
  hasTransactionFilters,
  readTransactionsView,
  type TransactionSort,
  transactionsApiPath,
  transactionsHref,
} from "./query.js";
import { TransactionFilters } from "./TransactionFilters.js";
import { CompactTransaction, TransactionsTable } from "./TransactionsTable.js";

const TransactionsPageEnvelope = TransactionsEnvelope.extend({
  assetClasses: z.array(z.string()).default([]),
});

/**
 * Ledger transactions with retained source references for drilldown. Search,
 * filters, sort and page live in the query string and are applied by the
 * server across the whole ledger, not just the visible page.
 */
export function TransactionsPage() {
  const narrow = useNarrow();
  const [full, setFull] = useState(false);
  const params = useQuery();
  const view = readTransactionsView(params);
  const remote = useJson(transactionsApiPath(view), TransactionsPageEnvelope);
  const filtered = hasTransactionFilters(view);

  function update(changes: Record<string, string>, replace = false) {
    navigate(transactionsHref(params, changes), { replace });
  }
  function setSort(sort: TransactionSort) {
    update({ sort: sort.key, order: sort.direction });
  }

  if (remote.status === "loading" && !remote.data) {
    return <Loading label="Loading transactions…" />;
  }
  if (remote.status === "error") {
    return (
      <ErrorPanel
        message={remote.error?.message ?? "Failed to load transactions."}
        onRetry={remote.reload}
      />
    );
  }
  const items = remote.data?.items ?? [];
  const total = remote.data?.total ?? 0;
  const compact = narrow && !full;
  return (
    <section>
      <h2>Transactions</h2>
      {(total > 0 || filtered) && (
        <TransactionFilters
          view={view}
          assetClasses={remote.data?.assetClasses ?? []}
          total={total}
          updating={remote.status === "loading"}
          compact={compact}
          onChange={update}
          onSort={setSort}
        />
      )}
      {items.length > 0 ? (
        <div>
          {narrow && (
            <button type="button" onClick={() => setFull(!full)}>
              {full ? "Show compact list" : "Show full table"}
            </button>
          )}
          {compact ? (
            <ul className="compact-transactions">
              {items.map((e) => (
                <CompactTransaction key={e.key} execution={e} />
              ))}
            </ul>
          ) : (
            <TransactionsTable
              executions={items}
              sort={view.sort}
              onSort={setSort}
            />
          )}
        </div>
      ) : (
        <p className="empty-state">
          {total > 0 ? (
            <>
              No transactions on this page.{" "}
              <Link to={transactionsHref(params, { page: "" })}>
                Go to the first page
              </Link>
            </>
          ) : filtered ? (
            "No transactions match these filters."
          ) : (
            <>
              No transactions yet. <Link to="/imports">Import trades</Link> to
              populate the ledger.
            </>
          )}
        </p>
      )}
      {remote.data && (
        <PageLinks
          {...remote.data}
          href={(n) => transactionsHref(params, { page: String(n) })}
        />
      )}
    </section>
  );
}
