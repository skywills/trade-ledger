import { type ChangeEvent, useId, useState } from "react";
import {
  type ContractParts,
  groupHoldings,
  symbolLabel,
  symbolSuggestions,
} from "./symbolLabel.js";

type Commit = (symbol: string | undefined) => void;

/**
 * Symbol filter for Open Positions: only contracts held right now, grouped
 * by underlying and written out in words. A symbol from the URL that is no
 * longer held stays selectable so the active filter is never hidden.
 */
export function HoldingSelect({
  value,
  holdings,
  onCommit,
}: {
  value: string | undefined;
  holdings: readonly ContractParts[];
  onCommit: Commit;
}) {
  const groups = groupHoldings(holdings);
  const listed = holdings.some((holding) => holding.symbol === value);
  return (
    <label>
      Symbol
      <select
        aria-label="Symbol"
        value={value ?? ""}
        onChange={(e) => onCommit(e.target.value || undefined)}
      >
        <option value="">All open holdings</option>
        {value && !listed && (
          <option value={value}>{symbolLabel(value)} (not held)</option>
        )}
        {groups.map((group) => (
          <optgroup key={group.underlying} label={group.underlying}>
            {group.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

/**
 * Searchable symbol filter for long histories: type to narrow thousands of
 * contracts to a short suggestion list. Applies on Enter, on leaving the
 * field, on picking a suggestion, or on clearing.
 */
export function SymbolSearch({
  value,
  symbols,
  onCommit,
}: {
  value: string | undefined;
  symbols: readonly string[];
  onCommit: Commit;
}) {
  const listId = useId();
  const [applied, setApplied] = useState(value);
  const [draft, setDraft] = useState(value ?? "");
  if (applied !== value) {
    setApplied(value);
    setDraft(value ?? "");
  }
  const commit = (next: string) => {
    const symbol = next.trim() || undefined;
    if (symbol !== value) onCommit(symbol);
  };
  function onChange(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.value;
    setDraft(next);
    // Picking a suggestion or pressing the clear button is not typing.
    const inputType = (event.nativeEvent as InputEvent).inputType;
    const picked =
      inputType === undefined || inputType === "insertReplacementText";
    if (next === "" || (picked && symbols.includes(next))) commit(next);
  }
  return (
    <label>
      Symbol
      <input
        type="search"
        aria-label="Symbol"
        list={listId}
        value={draft}
        placeholder="Search symbols"
        autoComplete="off"
        spellCheck={false}
        onChange={onChange}
        onBlur={() => commit(draft)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit(draft);
        }}
      />
      <datalist id={listId}>
        {symbolSuggestions(symbols, draft).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </datalist>
    </label>
  );
}
