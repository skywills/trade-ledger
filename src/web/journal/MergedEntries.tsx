import { allLabels } from "../../shared/trade-tags.js";
import type { MergedEntryView } from "../api.js";

/**
 * What was recorded on trades that were combined into this one. Read-only:
 * the entries stay with their original trade, so undoing the combination gives
 * them back.
 */
export function MergedEntries({
  entries,
  editableLegs,
}: {
  entries: readonly MergedEntryView[] | undefined;
  editableLegs?: readonly { strategyId: string }[] | undefined;
}) {
  const visible = entries?.flatMap((entry) => {
    if (!editableLegs?.some((leg) => leg.strategyId === entry.strategyId))
      return [entry];
    // The leg editor already shows the note and stop, but not its original labels.
    return allLabels(entry.tags).length
      ? [{ ...entry, notes: null, stopLoss: null }]
      : [];
  });
  if (!visible?.length) return null;
  return (
    <section
      className="card strategy-notes"
      aria-label="From combined trades"
      data-testid="merged-entries"
    >
      <h3>From combined trades</h3>
      <p className="muted">
        Recorded before these trades were combined into this one.
      </p>
      <ul>
        {visible.map((entry) => (
          <li key={entry.strategyId}>
            {entry.notes !== null && <p>{entry.notes}</p>}
            {entry.stopLoss !== null && <p>Stop price: {entry.stopLoss}</p>}
            {allLabels(entry.tags).length > 0 && (
              <p>Labels: {allLabels(entry.tags).join(", ")}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
