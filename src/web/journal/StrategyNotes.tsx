import { type FormEvent, useState } from "react";
import { noteDecision, stopLossDecision } from "../review/decision-input.js";
import { useUnsavedGuard } from "../unsaved.js";
import { useSaveDecision } from "./useSaveDecision.js";

interface FieldState {
  /** What is in the box right now. */
  text: string;
  /** What the journal last stored, to tell typed-but-unsaved input apart. */
  stored: string;
  error: string | null;
  saved: boolean;
}

function field(initial: string | null): FieldState {
  const stored = initial ?? "";
  return { text: stored, stored, error: null, saved: false };
}

function isDirty(state: FieldState): boolean {
  return state.text.trim() !== state.stored.trim();
}

/**
 * The trader's own entries for one strategy: a note and an optional stop
 * price. Both are already bound to this strategy, so there is nothing to pick
 * and no identifier to type. A failed save keeps the text and reports the
 * reason beside the field it belongs to.
 */
export function StrategyNotes({
  strategyId,
  notes,
  stopLoss,
  onSaved,
}: {
  strategyId: string;
  notes: string | null;
  stopLoss: string | null;
  onSaved?: () => void;
}) {
  const uid = encodeURIComponent(strategyId);
  const [note, setNote] = useState(() => field(notes));
  const [stop, setStop] = useState(() => field(stopLoss));
  const { save, busy } = useSaveDecision(onSaved);
  useUnsavedGuard(isDirty(note) || isDirty(stop));

  async function submit(
    event: FormEvent,
    state: FieldState,
    setState: (update: (current: FieldState) => FieldState) => void,
    build: (id: string, text: string) => Record<string, unknown>,
  ) {
    event.preventDefault();
    const submitted = state.text;
    let payload: Record<string, unknown>;
    try {
      payload = build(strategyId, submitted);
    } catch (caught) {
      const error = caught instanceof Error ? caught.message : String(caught);
      setState((current) => ({ ...current, saved: false, error }));
      return;
    }
    setState((current) => ({ ...current, saved: false, error: null }));
    const outcome = await save(payload);
    // Updates are applied to the latest state, so text typed while the save
    // was in flight is kept either way.
    setState((current) =>
      outcome.saved
        ? { ...current, stored: submitted, saved: true, error: null }
        : { ...current, saved: false, error: outcome.message },
    );
  }

  return (
    <section
      className="card strategy-notes"
      aria-label="Your notes"
      data-testid="strategy-note-form"
    >
      <h3>{note.stored === "" ? "Add note" : "Your note"}</h3>
      <form
        aria-label="Note form"
        onSubmit={(event) => void submit(event, note, setNote, noteDecision)}
      >
        <label htmlFor={`${uid}-strategy-note`}>
          Why you took this trade, or what you learned
        </label>
        <textarea
          id={`${uid}-strategy-note`}
          aria-label="Note"
          aria-invalid={note.error !== null}
          aria-describedby={
            note.error ? `${uid}-strategy-note-error` : undefined
          }
          value={note.text}
          onChange={(event) =>
            setNote({ ...note, text: event.target.value, saved: false })
          }
        />
        {note.error !== null ? (
          <p
            id={`${uid}-strategy-note-error`}
            className="form-error"
            role="alert"
          >
            {note.error}
          </p>
        ) : null}
        <div className="form-actions">
          <button type="submit" disabled={busy}>
            {busy ? "Saving…" : note.stored === "" ? "Add note" : "Save note"}
          </button>
          {note.saved ? (
            <span role="status" data-testid="note-saved">
              Note saved.
            </span>
          ) : isDirty(note) ? (
            <span className="muted">Not saved yet</span>
          ) : null}
        </div>
      </form>

      <form
        aria-label="Stop price form"
        onSubmit={(event) =>
          void submit(event, stop, setStop, stopLossDecision)
        }
      >
        <label htmlFor={`${uid}-strategy-stop-price`}>
          Stop price <span className="muted">(optional)</span>
        </label>
        <input
          id={`${uid}-strategy-stop-price`}
          aria-label="Stop price"
          inputMode="decimal"
          aria-invalid={stop.error !== null}
          aria-describedby={
            stop.error ? `${uid}-strategy-stop-error` : undefined
          }
          value={stop.text}
          onChange={(event) =>
            setStop({ ...stop, text: event.target.value, saved: false })
          }
        />
        {stop.error !== null ? (
          <p
            id={`${uid}-strategy-stop-error`}
            className="form-error"
            role="alert"
          >
            {stop.error}
          </p>
        ) : null}
        <div className="form-actions">
          <button type="submit" disabled={busy}>
            Save stop price
          </button>
          {stop.saved ? (
            <span role="status" data-testid="stop-saved">
              Stop price saved.
            </span>
          ) : isDirty(stop) ? (
            <span className="muted">Not saved yet</span>
          ) : null}
        </div>
      </form>
    </section>
  );
}
