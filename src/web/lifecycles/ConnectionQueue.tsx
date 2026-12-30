import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { applyAllLabel } from "./ConnectionRows.js";
import { type ConnectionData, connectionSections } from "./connection-batch.js";
import type { PositionGroup } from "./connection-guidance.js";
import {
  CONNECTION_STEP,
  CONNECTIONS_ANCHOR,
  focusFromHash,
  plural,
  type QueueSummary,
  queueSummary,
  recommendedPositions,
  recommendedTotals,
  stepSections,
} from "./connection-queue.js";
import { UnderlyingConnections } from "./UnderlyingConnections.js";
import "./connections.css";

const ApplyRecommendedDialog = lazy(() =>
  import("./ApplyRecommendedDialog.js").then((m) => ({
    default: m.ApplyRecommendedDialog,
  })),
);

/** Underlying shortcuts shown before the rest is summarised as a count. */
const SUMMARY_CHIPS = 30;

export function useConnectionSelection() {
  return useState<Set<string>>(new Set());
}
type Selection = ReturnType<typeof useConnectionSelection>;

export interface QueueView {
  open: boolean;
  /** Section key the queue is narrowed to, or null for every underlying. */
  focus: string | null;
  limit: number;
}

/** Lift this to the page so the queue keeps its place across data refreshes. */
export function useConnectionQueueView(defaultOpen = false) {
  return useState<QueueView>({
    open: defaultOpen,
    focus: null,
    limit: CONNECTION_STEP,
  });
}
type View = ReturnType<typeof useConnectionQueueView>;

function UnderlyingSummary({
  summary,
  view,
  onFocus,
}: {
  summary: QueueSummary;
  view: QueueView;
  onFocus: (key: string) => void;
}) {
  const hidden = summary.underlyings.length - SUMMARY_CHIPS;
  return (
    <ul className="connection-summary" aria-label="Connections by underlying">
      {summary.underlyings.slice(0, SUMMARY_CHIPS).map((u) => (
        <li key={u.key}>
          <button
            type="button"
            className="connection-chip"
            aria-pressed={view.open && view.focus === u.key}
            aria-label={`Review ${u.label}: ${plural(u.count, "connection")}`}
            onClick={() => onFocus(u.key)}
          >
            {u.label} <span className="connection-count">{u.count}</span>
          </button>
        </li>
      ))}
      {hidden > 0 && (
        <li className="muted">+{plural(hidden, "more underlying")}</li>
      )}
    </ul>
  );
}

export function ConnectionQueue({
  data,
  selection,
  view,
  defaultOpen = false,
  onChanged = () => {},
}: {
  data: ConnectionData;
  selection?: Selection;
  view?: View;
  /** Open on pages where the queue is the primary content. */
  defaultOpen?: boolean;
  onChanged?: () => void;
}) {
  const localSelection = useConnectionSelection();
  const localView = useConnectionQueueView(defaultOpen);
  const [state, setState] = view ?? localView;
  const [applying, setApplying] = useState<PositionGroup[] | null>(null);
  const panelId = useId();
  const sections = useMemo(() => connectionSections(data), [data]);
  const summary = useMemo(() => queueSummary(sections), [sections]);
  const recommended = useMemo(
    () => recommendedPositions(sections, data),
    [sections, data],
  );
  // Deep links: `#connections` opens the queue, `#connections-XYZ` opens it on
  // that underlying. Followed on arrival and on later fragment changes only,
  // so a data refresh does not undo what the reader chose since.
  const latest = useRef(sections);
  latest.current = sections;
  useEffect(() => {
    const follow = () => {
      const target = focusFromHash(window.location.hash, latest.current);
      if (!target) return;
      setState((previous) => ({
        ...previous,
        open: true,
        focus: target.key,
        limit: CONNECTION_STEP,
      }));
      document.getElementById(CONNECTIONS_ANCHOR)?.scrollIntoView();
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [setState]);
  if (!sections.length) return null;
  const disabled = data.stale || data.rebuildRequired || !data.buildId;
  const step = stepSections(sections, state.focus, state.limit);
  const focused =
    state.focus !== null && sections.some((s) => s.key === state.focus)
      ? summary.underlyings.find((u) => u.key === state.focus)
      : undefined;
  const totals = recommendedTotals(recommended.ready);
  const focus = (key: string) =>
    setState((previous) =>
      previous.open && previous.focus === key
        ? { ...previous, focus: null, limit: CONNECTION_STEP }
        : { open: true, focus: key, limit: CONNECTION_STEP },
    );
  return (
    <section
      id={CONNECTIONS_ANCHOR}
      className="connection-queue"
      aria-label="Trade connections to review"
    >
      <span className="connection-eyebrow">TRADE CONNECTIONS</span>
      <h3>
        {summary.total}{" "}
        {summary.total === 1 ? "connection needs" : "connections need"} review ·
        affects {plural(summary.affected, "lifecycle")}
      </h3>
      <p className="muted">
        A connection decides whether a short call belongs with shares you hold.
        Choose an underlying to review its connections.
      </p>
      <UnderlyingSummary summary={summary} view={state} onFocus={focus} />
      <div className="connection-card-actions">
        <button
          type="button"
          aria-expanded={state.open}
          aria-controls={panelId}
          onClick={() =>
            setState((previous) => ({ ...previous, open: !previous.open }))
          }
        >
          {state.open ? "Hide connection reviews" : "Show connection reviews"}
        </button>
        {recommended.ready.length > 0 && (
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={() => setApplying(recommended.ready)}
          >
            {applyAllLabel(totals)}
          </button>
        )}
      </div>
      {recommended.ready.length > 0 && (
        <p className="muted">
          You review the full list and its impact before anything is saved.
          {recommended.waiting > 0 &&
            ` ${plural(recommended.waiting, "connection")} ${recommended.waiting === 1 ? "needs" : "need"} your own decision and ${recommended.waiting === 1 ? "is" : "are"} left unchanged.`}
        </p>
      )}
      {state.open && (
        <div id={panelId}>
          <p className="muted">
            Select connections for one underlying and resolve them together,
            oldest first.
          </p>
          <p className="muted">
            A share position covers one short call per 100 shares at a time.
            Calls are connected oldest first; a call sold while the shares were
            already covering another call, or kept open after the shares were
            sold, is kept separate.
          </p>
          {focused && (
            <p>
              Showing {focused.label} only.{" "}
              <button
                type="button"
                onClick={() =>
                  setState((previous) => ({
                    ...previous,
                    focus: null,
                    limit: CONNECTION_STEP,
                  }))
                }
              >
                Show all underlyings
              </button>
            </p>
          )}
          {step.visible.map(({ section, groups }) => (
            <UnderlyingConnections
              key={`${data.buildId}:${section.key}`}
              selection={selection ?? localSelection}
              section={section}
              visible={groups}
              data={data}
              onChanged={onChanged}
            />
          ))}
          {step.remaining > 0 && (
            <button
              type="button"
              onClick={() =>
                setState((previous) => ({
                  ...previous,
                  limit: previous.limit + CONNECTION_STEP,
                }))
              }
            >
              Show {Math.min(CONNECTION_STEP, step.remaining)} more (
              {step.remaining} remaining)
            </button>
          )}
        </div>
      )}
      {applying && (
        <Suspense fallback={<p role="status">Loading connection review…</p>}>
          <ApplyRecommendedDialog
            data={data}
            positions={applying}
            onDismiss={(refresh) => {
              setApplying(null);
              if (refresh) onChanged();
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
