import { formatMoney } from "../../shared/money.js";
import type { SpreadImpact } from "../../shared/spread-impact.js";
import { enumLabel } from "../labels.js";
import { MergeNotice } from "./SpreadBulkCombine.js";
import { SpreadImpactView } from "./SpreadImpactView.js";
import {
  groupByUnderlying,
  legLabel,
  type SpreadSuggestionView,
  suggestionPage,
} from "./spread-api.js";
import type { MergePlan } from "./spread-merge-plan.js";

export interface SpreadSuggestionListProps {
  suggestions: readonly SpreadSuggestionView[];
  page: number;
  perLeg?: boolean;
  onPerLeg?: (enabled: boolean) => void;
  impact?: SpreadImpact;
  selected?: ReadonlySet<string>;
  onSelect?: (key: string, checked: boolean) => void;
  /** Suggestion awaiting the user's confirmation to combine. */
  confirmingKey: string | null;
  /** Suggestion whose decision is being saved; disables every action. */
  busyKey: string | null;
  /** What the busy suggestion is doing; defaults to saving. */
  busyLabel?: string;
  /** Notes and stop prices that combining the confirming suggestion moves. */
  confirmingPlan?: MergePlan | null;
  onPage: (page: number) => void;
  onAskCombine: (suggestion: SpreadSuggestionView) => void;
  onCancelCombine: () => void;
  onCombine: (suggestion: SpreadSuggestionView) => void;
  onDismiss: (suggestion: SpreadSuggestionView) => void;
}

/** Signed opening cash as a labelled credit or debit; the sign is not shown. */
function premiumLabel(suggestion: SpreadSuggestionView): string {
  const debit = suggestion.premium.startsWith("-");
  const amount = formatMoney(
    suggestion.premium.replace(/^[+-]/, ""),
    suggestion.currency,
  );
  return `${debit ? "Net debit" : "Net credit"} ${amount} ${suggestion.currency}`;
}

function SuggestionCard({
  suggestion,
  list,
}: {
  suggestion: SpreadSuggestionView;
  list: SpreadSuggestionListProps;
}) {
  const busy = list.busyKey !== null;
  const confirming = list.confirmingKey === suggestion.key;
  const shape = enumLabel(suggestion.shape);
  const name = `${suggestion.underlying} ${shape}, opened ${suggestion.openingDate}`;
  return (
    <li className="spread-suggestion" data-confirming={confirming}>
      <p className="spread-suggestion-head">
        {list.onSelect && (
          <input
            type="checkbox"
            aria-label={`Select ${name}, ${suggestion.account}`}
            disabled={busy || list.confirmingKey !== null}
            checked={list.selected?.has(suggestion.key) ?? false}
            onChange={(event) =>
              list.onSelect?.(suggestion.key, event.target.checked)
            }
          />
        )}
        <strong>{shape}</strong>
        <span>
          {suggestion.account} · {suggestion.currency}
        </span>
        <span className="muted">
          Opened {suggestion.openedTogether ?? suggestion.openingDate}
        </span>
      </p>
      {suggestion.closedTogether && (
        <p>All legs closed together · {suggestion.closedTogether}</p>
      )}
      <ul className="spread-suggestion-legs" aria-label={`Legs of ${name}`}>
        {suggestion.legs.map((leg) => (
          <li key={leg.strategyId}>
            <a
              href={`/strategies/${encodeURIComponent(leg.strategyId)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {legLabel(leg)}
            </a>
          </li>
        ))}
      </ul>
      <p className="spread-suggestion-premium">{premiumLabel(suggestion)}</p>
      {list.busyKey === suggestion.key && (
        <p role="status">{list.busyLabel ?? "Saving and rebuilding…"}</p>
      )}
      {confirming ? (
        <div className="spread-suggestion-actions">
          <p>
            Combine these {suggestion.legs.length} trades into one{" "}
            {shape.toLowerCase()}? Their amounts are kept; only the grouping
            changes.
          </p>
          {list.impact && <SpreadImpactView impact={list.impact} />}
          {list.onPerLeg && (
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={list.perLeg ?? false}
                onChange={(e) => list.onPerLeg?.(e.target.checked)}
              />{" "}
              Keep separate notes and stop prices per leg
            </label>
          )}
          {list.perLeg ? (
            <p>Each leg keeps its own editable notes and stop price.</p>
          ) : (
            <MergeNotice plan={list.confirmingPlan ?? null} />
          )}
          <button
            type="button"
            disabled={busy}
            aria-label={`Confirm combine: ${name}`}
            onClick={() => list.onCombine(suggestion)}
          >
            Confirm combine
          </button>
          <button type="button" disabled={busy} onClick={list.onCancelCombine}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="spread-suggestion-actions">
          <button
            type="button"
            disabled={busy}
            aria-label={`Combine into one trade: ${name}`}
            onClick={() => list.onAskCombine(suggestion)}
          >
            Combine into one trade
          </button>
          <button
            type="button"
            disabled={busy}
            aria-label={`Not a spread: ${name}`}
            onClick={() => list.onDismiss(suggestion)}
          >
            Not a spread
          </button>
        </div>
      )}
    </li>
  );
}

/** Presentational list: ten suggestions per page, grouped by underlying. */
export function SpreadSuggestionList(props: SpreadSuggestionListProps) {
  const { items, page, pages, total } = suggestionPage(
    props.suggestions,
    props.page,
  );
  if (total === 0) return null;
  const busy = props.busyKey !== null;
  return (
    <>
      {groupByUnderlying(items).map((group) => (
        <section key={group.underlying} aria-label={group.underlying}>
          <h4>{group.underlying}</h4>
          <ul className="spread-suggestion-list">
            {group.suggestions.map((suggestion) => (
              <SuggestionCard
                key={suggestion.key}
                suggestion={suggestion}
                list={props}
              />
            ))}
          </ul>
        </section>
      ))}
      {pages > 1 && (
        <nav className="ledger-paging" aria-label="Spread suggestion pages">
          <button
            type="button"
            disabled={busy || page <= 1}
            onClick={() => props.onPage(page - 1)}
          >
            Previous
          </button>
          <span>
            Page {page} of {pages}
          </span>
          <button
            type="button"
            disabled={busy || page >= pages}
            onClick={() => props.onPage(page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </>
  );
}
