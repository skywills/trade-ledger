import type { KeyboardEvent } from "react";
import { commitPending, removeLabel, type TagListDraft } from "./tags.js";

/**
 * A list of labels entered as chips. Enter or a comma turns the typed text
 * into a chip, Backspace in an empty box removes the last one, and labels
 * already used elsewhere are suggested by the browser through a `<datalist>`.
 */
export function TagInput({
  id,
  label,
  hint,
  list,
  suggestions,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  list: TagListDraft;
  suggestions: readonly string[];
  onChange: (next: TagListDraft) => void;
}) {
  const offered = suggestions.filter((value) => !list.values.includes(value));

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && list.pending.trim() !== "") {
      // Enter adds the chip; it must not submit the surrounding form.
      event.preventDefault();
      onChange(commitPending(list));
    } else if (
      event.key === "Backspace" &&
      list.pending === "" &&
      list.values.length > 0
    ) {
      onChange({ ...list, values: list.values.slice(0, -1) });
    }
  }

  return (
    <div className="tag-input">
      <label htmlFor={id}>{label}</label>
      {list.values.length > 0 ? (
        <ul className="tag-input-chips" aria-label={`${label} added`}>
          {list.values.map((value) => (
            <li key={value} className="badge">
              {value}
              <button
                type="button"
                className="tag-input-remove"
                aria-label={`Remove ${value}`}
                onClick={() => onChange(removeLabel(list, value))}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="tag-input-row">
        <input
          id={id}
          aria-label={label}
          aria-describedby={`${id}-hint`}
          list={`${id}-suggestions`}
          autoComplete="off"
          autoCapitalize="none"
          value={list.pending}
          onChange={(event) => {
            const pending = event.target.value;
            // A comma ends the label, so pasted lists become chips at once.
            onChange(
              pending.includes(",")
                ? commitPending({ ...list, pending })
                : { ...list, pending },
            );
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          disabled={list.pending.trim() === ""}
          onClick={() => onChange(commitPending(list))}
        >
          Add<span className="sr-only"> to {label}</span>
        </button>
      </div>
      <datalist id={`${id}-suggestions`}>
        {offered.map((value) => (
          <option key={value} value={value} />
        ))}
      </datalist>
      <p id={`${id}-hint`} className="muted tag-input-hint">
        {hint}
      </p>
    </div>
  );
}
