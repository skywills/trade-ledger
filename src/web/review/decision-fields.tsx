import type { ReactNode } from "react";

/**
 * Small form-field builders for the decision editor. They are plain functions
 * that return elements (not components), so the editor stays one flat tree of
 * labelled controls.
 */

export interface Choice {
  value: string;
  label: string;
}

export function selectField({
  label,
  value,
  placeholder,
  choices,
  hint,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  choices: readonly Choice[];
  hint?: ReactNode;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <p>
        <label>
          {label}{" "}
          <select
            aria-label={label}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          >
            {placeholder === undefined ? null : (
              <option value="">{placeholder}</option>
            )}
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
      </p>
      {hint ? <p className="field-hint">{hint}</p> : null}
    </>
  );
}

export function textField({
  label,
  value,
  hint,
  numeric = false,
  onChange,
}: {
  label: string;
  value: string;
  hint?: ReactNode;
  numeric?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <p>
        <label>
          {label}{" "}
          <input
            aria-label={label}
            value={value}
            inputMode={numeric ? "decimal" : undefined}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
      </p>
      {hint ? <p className="field-hint">{hint}</p> : null}
    </>
  );
}

/** "Showing 100 of 1,871" with a button to fetch the next page of choices. */
export function moreChoices({
  label,
  shown,
  total,
  busy,
  error,
  onLoadMore,
}: {
  label: string;
  shown: number;
  total: number | undefined;
  busy: boolean;
  error: string | null;
  onLoadMore: () => void;
}) {
  return (
    <div key={label}>
      {error && <p role="alert">{error}</p>}
      {total !== undefined && shown < total && (
        <p>
          <span role="status">
            Showing the first {shown} of {total} {label}.{" "}
          </span>
          <button type="button" disabled={busy} onClick={onLoadMore}>
            {busy ? "Loading…" : `Load more ${label}`}
          </button>
        </p>
      )}
    </div>
  );
}
