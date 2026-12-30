import { useRef, useState } from "react";
import { ApiError, DecisionResponseSchema, requestJson } from "../api.js";
import { notifyDecisionSaved } from "../review/DecisionHistory.js";

export type SaveOutcome =
  | { saved: true; sequence: number }
  | { saved: false; message: string };

const CHANGED_ELSEWHERE =
  "The journal changed while you were typing. Nothing was lost: save again to add your entry.";

/**
 * Appends one decision to the retained log for a small inline form. It never
 * throws: a failure comes back as a message so the caller can keep what the
 * person typed and show the reason next to it. Repeating the same payload
 * reuses its client request id, so a retry after a timeout cannot record the
 * entry twice.
 */
export function useSaveDecision(onSaved?: () => void) {
  const [busy, setBusy] = useState(false);
  const [lastSequence, setLastSequence] = useState<number | null>(null);
  // Synchronous guard: a second click can land before the button re-renders.
  const inFlight = useRef(false);
  const pending = useRef<{ key: string; id: string } | null>(null);

  function requestIdFor(payload: Record<string, unknown>): string {
    const key = JSON.stringify(payload);
    if (pending.current?.key !== key)
      pending.current = { key, id: crypto.randomUUID() };
    return pending.current.id;
  }

  async function save(payload: Record<string, unknown>): Promise<SaveOutcome> {
    if (inFlight.current)
      return { saved: false, message: "Still saving. Please wait a moment." };
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await requestJson(
        "/api/decisions",
        DecisionResponseSchema,
        "POST",
        {
          clientRequestId: requestIdFor(payload),
          author: "user",
          supersedesId: null,
          ...payload,
          ...(lastSequence === null ? {} : { expectedWatermark: lastSequence }),
        },
      );
      pending.current = null;
      setLastSequence(response.decision.sequence);
      notifyDecisionSaved();
      onSaved?.();
      return { saved: true, sequence: response.decision.sequence };
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "STALE_INPUT") {
        // Forget the water mark so the next attempt reads the current state.
        setLastSequence(null);
        return { saved: false, message: CHANGED_ELSEWHERE };
      }
      return {
        saved: false,
        message: `Could not save: ${caught instanceof Error ? caught.message : String(caught)}`,
      };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return { save, busy };
}
