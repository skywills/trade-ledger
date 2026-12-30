import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../api.js";
import { applyAllLabel, applyLabel } from "./ConnectionRows.js";
import {
  applyRecommended,
  type ConnectionData,
  connectionDate,
} from "./connection-batch.js";
import {
  contractLabel,
  type PositionGroup,
  shortCallsLabel,
} from "./connection-guidance.js";
import {
  applyAllRecommended,
  plural,
  positionUnderlying,
  recommendedTotals,
} from "./connection-queue.js";

function PositionSteps({
  position,
  data,
}: {
  position: PositionGroup;
  data: ConnectionData;
}) {
  const rows = [
    ...position.applicable.separate.map((g) => ({
      g,
      action: "Keep separate",
    })),
    ...position.applicable.connect.map((g) => ({ g, action: "Connect" })),
  ];
  return (
    <ol className="connection-batch-items">
      {rows.map(({ g, action }) => (
        <li key={g.key}>
          <time>{connectionDate(g, data)}</time>
          <strong>
            {contractLabel(g.instrument)} · {shortCallsLabel(g.contracts)}
          </strong>
          <span>{action}</span>
        </li>
      ))}
    </ol>
  );
}

/** Total impact of applying several positions, shown before confirming. */
function AllPositions({
  positions,
  data,
}: {
  positions: PositionGroup[];
  data: ConnectionData;
}) {
  const totals = recommendedTotals(positions);
  return (
    <>
      <p>
        This saves {plural(totals.connect + totals.separate, "decision")} across{" "}
        {plural(totals.underlyings, "underlying")}:{" "}
        {plural(totals.connect, "connection")} connected, {totals.separate} kept
        separate. {plural(totals.lifecycles, "lifecycle")} will change.
      </p>
      <p className="muted">
        Positions are applied one at a time, in the order below. Within each,
        calls kept separate are saved first, then the rest are connected.
        Nothing further is saved if a step fails or a later recommendation
        changes.
      </p>
      {positions.map((position) => (
        <section
          key={`${positionUnderlying(position)}:${position.lifecycleId}`}
        >
          <h3>
            {positionUnderlying(position)} · {position.title}
          </h3>
          <PositionSteps position={position} data={data} />
        </section>
      ))}
    </>
  );
}

type Target =
  | { position: PositionGroup; positions?: undefined }
  | { positions: PositionGroup[]; position?: undefined };

/**
 * Confirmation step for recommended connections: one position, or every
 * unblocked position in the queue (`positions`).
 */
export function ApplyRecommendedDialog({
  data,
  position,
  positions,
  onDismiss,
}: {
  data: ConnectionData;
  onDismiss: (refresh: boolean) => void;
} & Target) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const started = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const node = dialog.current;
    node?.showModal();
    return () => {
      controller.abort();
      node?.close();
    };
  }, []);

  function dismiss() {
    if (inFlight.current) return;
    dialog.current?.close();
    onDismiss(started.current);
  }

  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    started.current = true;
    setBusy(true);
    setError(null);
    try {
      const onProgress = (message: string) => {
        if (!lifetime.current?.signal.aborted) setProgress(message);
      };
      const signal = lifetime.current?.signal;
      if (position)
        await applyRecommended(data, position, undefined, onProgress, signal);
      else
        await applyAllRecommended(
          data,
          positions,
          undefined,
          onProgress,
          signal,
        );
      if (!lifetime.current?.signal.aborted) setDone(true);
    } catch (e) {
      if (!lifetime.current?.signal.aborted)
        setError(
          e instanceof ApiError &&
            ["STALE_INPUT", "STALE_BUILD", "BUILD_CHANGED"].includes(e.code)
            ? "Your journal changed. Close this review and review the latest connections."
            : e instanceof Error
              ? e.message
              : "Unable to apply the recommendations. Please try again.",
        );
    } finally {
      inFlight.current = false;
      if (!lifetime.current?.signal.aborted) setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="connection-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="connection-dialog-header">
        <span className="connection-eyebrow">APPLY RECOMMENDED</span>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={dismiss}
        >
          Close review
        </button>
      </div>
      <div className="connection-dialog-body">
        {position ? (
          <>
            <h2 id={titleId}>{applyLabel(position)}</h2>
            <p className="muted">{position.title}</p>
            <p className="muted">
              Calls kept separate are saved first, then the rest are connected
              to these shares. Nothing further is saved if a step fails.
            </p>
            <PositionSteps position={position} data={data} />
          </>
        ) : (
          <>
            <h2 id={titleId}>{applyAllLabel(recommendedTotals(positions))}</h2>
            <AllPositions positions={positions} data={data} />
          </>
        )}
        {error && (
          <div className="connection-error" role="alert">
            <p>{error}</p>
            {started.current && (
              <p>
                Any completed decisions remain saved. Close this review and
                review the remaining connections.
              </p>
            )}
          </div>
        )}
        <div
          role="status"
          className={done ? "connection-outcome" : "connection-progress"}
        >
          {busy && <p>{progress}</p>}
          {done && <p>The trade history is updated.</p>}
        </div>
      </div>
      <div className="connection-dialog-footer">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={dismiss}
        >
          {done || error ? "Done" : "Cancel"}
        </button>
        {!done && !error && (
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void confirm()}
          >
            Confirm
          </button>
        )}
      </div>
    </dialog>
  );
}
