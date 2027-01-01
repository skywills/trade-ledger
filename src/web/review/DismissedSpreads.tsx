import { useState } from "react";
import { z } from "zod";
import { useJobSignal, useJson } from "../api.js";
import { ErrorPanel } from "../components.js";
import { notifyDecisionSaved } from "./DecisionHistory.js";
import { applySpreadDecision } from "./spread-api.js";

const Dismissals = z.array(
  z.object({
    id: z.string(),
    sequence: z.number(),
    evidenceHash: z.string(),
    legs: z.array(z.string()),
  }),
);

export function DismissedSpreads({ onChanged }: { onChanged: () => void }) {
  const remote = useJson("/api/review/spread-dismissals", Dismissals);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const signalForJob = useJobSignal();
  async function undo(entry: z.infer<typeof Dismissals>[number]) {
    const signal = signalForJob();
    setBusy(true);
    setError("");
    try {
      await applySpreadDecision(
        {
          kind: "spread_dismissal_withdrawal",
          author: "user",
          supersedesId: entry.id,
          clientRequestId: `undo-spread-${entry.id}`,
          payload: { evidenceHash: entry.evidenceHash },
        },
        signal,
      );
      if (signal.aborted) return;
      notifyDecisionSaved();
      remote.reload();
      onChanged();
    } catch (caught) {
      if (!signal.aborted)
        setError(
          "Unable to finish undo. Retry or rebuild the journal. " +
            (caught instanceof Error ? caught.message : ""),
        );
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  if (remote.status === "error")
    return (
      <ErrorPanel
        message="Could not load dismissed spreads."
        onRetry={remote.reload}
      />
    );
  if (!remote.data?.length) return null;
  return (
    <details className="card" open>
      <summary>Dismissed spreads ({remote.data.length})</summary>
      <p>
        Undo lets the journal suggest these legs again if they still qualify.
      </p>
      {error && <p role="alert">{error}</p>}
      <ul>
        {remote.data.map((entry) => (
          <li key={entry.id}>
            #{entry.sequence} · {entry.legs.join(" + ")}{" "}
            <button
              type="button"
              disabled={busy}
              onClick={() => void undo(entry)}
            >
              Undo dismissal
            </button>
          </li>
        ))}
      </ul>
      {busy && <p role="status">Restoring suggestion…</p>}
    </details>
  );
}
