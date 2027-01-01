import { enumLabel } from "../labels.js";
import { legLabel, type SpreadSuggestionView } from "./spread-api.js";
import {
  countByShape,
  type MergePlan,
  planNeedsNotice,
} from "./spread-merge-plan.js";

/**
 * What combining moves: notes and stop prices recorded on legs that will no
 * longer exist as their own trade. Renders nothing when nothing moves.
 */
export function MergeNotice({ plan }: { plan: MergePlan | null }) {
  if (plan === null || !planNeedsNotice(plan)) return null;
  return (
    <div className="spread-merge-notice" role="note">
      <p>
        <strong>Notes and stop prices on these legs</strong> are copied into the
        combined trade's note, because a combined trade keeps one note and one
        stop price.
      </p>
      <ul>
        {plan.carriedNotes.map((entry) => (
          <li key={`note:${entry.leg}`}>
            Note on {entry.leg}: “{entry.value}”
          </li>
        ))}
        {plan.droppedStops.map((entry) => (
          <li key={`stop:${entry.leg}`}>
            Stop price {entry.value} on {entry.leg} will no longer be an active
            stop. It is written into the note; set a stop on the combined trade
            if you still want one.
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface SpreadBulkConfirmProps {
  suggestions: readonly SpreadSuggestionView[];
  plans: ReadonlyMap<string, MergePlan>;
  selected?: boolean;
  perLeg?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Confirmation for "Combine all": counts by underlying and shape. */
export function SpreadBulkConfirm(props: SpreadBulkConfirmProps) {
  const total = props.suggestions.length;
  const annotated = props.suggestions.flatMap((suggestion) => {
    const plan = props.plans.get(suggestion.key);
    return plan && planNeedsNotice(plan) ? [{ suggestion, plan }] : [];
  });
  return (
    <section
      className="card spread-bulk-confirm"
      aria-label={
        props.selected
          ? "Combine selected spreads"
          : "Combine all suggested spreads"
      }
    >
      <p>
        Combine {props.selected ? "these" : "all"} {total} suggested{" "}
        {total === 1 ? "spread" : "spreads"} into one trade each? Amounts are
        kept; only the grouping changes. The journal is rebuilt once at the end.
      </p>
      <p>
        {props.suggestions.reduce((sum, s) => sum + s.strategyIds.length, 0)}{" "}
        trades become {total}. Multi-leg trades are excluded from single-leg
        seller metrics.
      </p>
      <details>
        <summary>Review included legs and accounts</summary>
        <ul>
          {props.suggestions.map((s) => (
            <li key={s.key}>
              {s.account} · {s.currency} · {s.underlying} · {s.openingDate} →{" "}
              {s.expiry}
              <ul>
                {s.legs.map((leg) => (
                  <li key={leg.strategyId}>
                    {legLabel(leg)}
                    {leg.strategyId === props.plans.get(s.key)?.survivorId && (
                      <strong> · Keeps trade ID</strong>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </details>
      <ul aria-label="Suggestions by underlying and shape">
        {countByShape(props.suggestions).map((row) => (
          <li key={`${row.underlying}:${row.shape}`}>
            {row.underlying} · {enumLabel(row.shape)} × {row.count}
          </li>
        ))}
      </ul>
      {props.perLeg ? (
        <p>Each leg keeps its own editable notes and stop price.</p>
      ) : (
        annotated.map(({ suggestion, plan }) => (
          <div key={suggestion.key}>
            <p>
              {suggestion.account} · {suggestion.underlying}{" "}
              {enumLabel(suggestion.shape)}, opened {suggestion.openingDate}:
            </p>
            <MergeNotice plan={plan} />
          </div>
        ))
      )}
      <div className="spread-suggestion-actions">
        <button
          type="button"
          className="primary"
          disabled={props.busy}
          onClick={props.onConfirm}
        >
          Confirm combine {props.selected ? "selected" : "all"} {total}
        </button>
        <button type="button" disabled={props.busy} onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

function detailOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

export interface OutcomeLike {
  applied: number;
  total: number;
  failure: unknown | null;
  rebuildFailure: unknown | null;
}

/** The error to show after a bulk run, or null when everything worked. */
export function bulkOutcomeMessage(outcome: OutcomeLike): string | null {
  const { applied, total, failure, rebuildFailure } = outcome;
  const parts: string[] = [];
  if (failure !== null)
    parts.push(
      `Combined ${applied} of ${total} suggestions, then stopped: ${detailOf(failure)} The remaining ${total - applied} were not combined.`,
    );
  if (rebuildFailure !== null)
    parts.push(
      `${applied} ${applied === 1 ? "decision was" : "decisions were"} saved, but the journal rebuild did not finish: ${detailOf(rebuildFailure)} Run a rebuild from Maintenance to see the combined trades.`,
    );
  return parts.length === 0 ? null : parts.join(" ");
}
