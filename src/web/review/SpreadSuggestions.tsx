import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, useJobSignal } from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { bulkOutcomeMessage, SpreadBulkConfirm } from "./SpreadBulkCombine.js";
import {
  SpreadSuggestionList,
  type SpreadSuggestionListProps,
} from "./SpreadSuggestionList.js";
import {
  applySpreadDecisions,
  dismissDecision,
  fetchSpreadSuggestions,
  type SpreadFlowDecision,
  type SpreadSuggestionView,
} from "./spread-api.js";
import {
  fetchSuggestionMetadata,
  type MergePlan,
  mergeDecisions,
  planMerge,
} from "./spread-merge-plan.js";
import "./spread-suggestions.css";

type Action = "combine" | "dismiss";

export interface SpreadSuggestionsProps {
  /** Refetches when this changes; pass the Review page's current build id. */
  reloadKey?: string | null | undefined;
  /** Called after a decision was recorded and the rebuild completed. */
  onChanged?: () => void;
  /** Reports how many suggestions are open each time the list is loaded. */
  onCount?: (count: number) => void;
}

export type { SpreadSuggestionListProps };
export { SpreadSuggestionList };

type Loaded =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; suggestions: SpreadSuggestionView[] };

function useSpreadSuggestions(reloadKey: string | null | undefined) {
  const [state, setState] = useState<Loaded>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey and attempt are refetch triggers.
  useEffect(() => {
    const controller = new AbortController();
    fetchSpreadSuggestions(controller.signal)
      .then(({ suggestions }) => setState({ status: "ready", suggestions }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });
    return () => controller.abort();
  }, [reloadKey, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, reload };
}

const BULK = "__all__";
const SAVING = "Saving and rebuilding…";
const CHECKING = "Checking notes and stop prices on these legs…";

function detailOf(caught: unknown): string {
  return caught instanceof ApiError || caught instanceof Error
    ? caught.message
    : String(caught);
}

function failureMessage(action: Action, caught: unknown): string {
  const what = action === "combine" ? "combine these trades" : "dismiss this";
  return `Could not ${what}: ${detailOf(caught)} Nothing else was changed; you can try again.`;
}

type Plans = ReadonlyMap<string, MergePlan>;

/**
 * Suggested multi-leg spreads from legs opened as separate orders. Combining
 * records a `group_merge` decision and dismissing a `rejection`; both rebuild
 * the projection and wait for it. Nothing is applied without a click, and a
 * note or stop price on a leg is copied to the combined trade, never dropped.
 */
export function SpreadSuggestions({
  reloadKey,
  onChanged,
  onCount,
}: SpreadSuggestionsProps) {
  const { state, reload } = useSpreadSuggestions(reloadKey);
  const [page, setPage] = useState(1);
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ key: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plans, setPlans] = useState<Plans>(new Map());
  const jobSignal = useJobSignal();
  // One request id per suggestion and action, reused on retry so the server's
  // idempotency check recognises a repeat after a failed rebuild.
  const requestIds = useRef(new Map<string, string>());
  const inFlight = useRef(false);
  const count = state.status === "ready" ? state.suggestions.length : null;
  useEffect(() => {
    if (count !== null) onCount?.(count);
  }, [count, onCount]);

  function requestId(action: Action, suggestion: SpreadSuggestionView) {
    const id = `${action}:${suggestion.key}`;
    const existing = requestIds.current.get(id);
    if (existing) return existing;
    const created = crypto.randomUUID();
    requestIds.current.set(id, created);
    return created;
  }

  function decisionsFor(
    action: Action,
    suggestion: SpreadSuggestionView,
  ): SpreadFlowDecision[] {
    const id = requestId(action, suggestion);
    if (action === "dismiss") return [dismissDecision(suggestion, id)];
    const plan = plans.get(suggestion.key) ?? planMerge(suggestion, new Map());
    return mergeDecisions(suggestion, plan, id);
  }

  /** Runs one guarded step; ignores results once the page has moved on. */
  async function guarded(
    key: string,
    label: string,
    step: (signal: AbortSignal) => Promise<void>,
    describe: (caught: unknown) => string,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    const signal = jobSignal();
    setBusy({ key, label });
    setError(null);
    try {
      await step(signal);
    } catch (caught) {
      if (!signal.aborted) setError(describe(caught));
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setBusy(null);
    }
  }

  /** Reads the legs' notes and stop prices before any confirmation is shown. */
  function prepare(targets: readonly SpreadSuggestionView[], key: string) {
    return guarded(
      key,
      CHECKING,
      async (signal) => {
        const metadata = await fetchSuggestionMetadata(targets, signal);
        if (signal.aborted) return;
        setPlans(
          (current) =>
            new Map([
              ...current,
              ...targets.map(
                (target) => [target.key, planMerge(target, metadata)] as const,
              ),
            ]),
        );
        setConfirmingKey(key);
      },
      (caught) =>
        `Could not check these legs for notes and stop prices: ${detailOf(caught)} Nothing was changed.`,
    );
  }

  function finish(applied: readonly SpreadSuggestionView[], action: Action) {
    for (const suggestion of applied)
      requestIds.current.delete(`${action}:${suggestion.key}`);
    setConfirmingKey(null);
    reload();
    onChanged?.();
  }

  function run(action: Action, suggestion: SpreadSuggestionView) {
    return guarded(
      suggestion.key,
      SAVING,
      async (signal) => {
        const outcome = await applySpreadDecisions(
          [decisionsFor(action, suggestion)],
          signal,
        );
        if (signal.aborted) return;
        const failure = outcome.failure ?? outcome.rebuildFailure;
        if (failure !== null) throw failure;
        finish([suggestion], action);
      },
      (caught) => failureMessage(action, caught),
    );
  }

  function combineAll(all: readonly SpreadSuggestionView[]) {
    return guarded(
      BULK,
      SAVING,
      async (signal) => {
        const outcome = await applySpreadDecisions(
          all.map((suggestion) => decisionsFor("combine", suggestion)),
          signal,
        );
        if (signal.aborted) return;
        if (outcome.applied > 0)
          finish(all.slice(0, outcome.applied), "combine");
        const message = bulkOutcomeMessage(outcome);
        if (message !== null) setError(message);
      },
      (caught) => failureMessage("combine", caught),
    );
  }

  if (state.status === "loading")
    return <Loading label="Looking for possible spreads…" />;
  if (state.status === "error")
    return (
      <ErrorPanel
        message="Failed to load spread suggestions."
        onRetry={reload}
      />
    );
  if (state.suggestions.length === 0) return null;
  const all = state.suggestions;
  const confirming = all.find((s) => s.key === confirmingKey);
  return (
    <section className="spread-suggestions" aria-label="Spread suggestions">
      <h3>Possible spreads ({all.length})</h3>
      <p className="muted">
        These option legs were opened on the same day as separate orders, so the
        journal lists each leg as its own trade. Combining a set makes it one
        trade with the spread's strategy type, so it counts once towards your
        win rate and shows one profit or loss for the whole position. Nothing
        changes until you choose.
      </p>
      {error !== null && (
        <div role="alert" className="error-summary">
          {error}
        </div>
      )}
      {confirmingKey === BULK ? (
        <SpreadBulkConfirm
          suggestions={all}
          plans={plans}
          busy={busy !== null}
          onConfirm={() => void combineAll(all)}
          onCancel={() => setConfirmingKey(null)}
        />
      ) : (
        all.length > 1 && (
          <p className="action-row">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void prepare(all, BULK)}
            >
              Combine all {all.length} suggested
            </button>
          </p>
        )
      )}
      {busy?.key === BULK && <p role="status">{busy.label}</p>}
      <SpreadSuggestionList
        suggestions={all}
        page={page}
        confirmingKey={confirmingKey}
        confirmingPlan={confirming ? (plans.get(confirming.key) ?? null) : null}
        busyKey={busy?.key ?? null}
        busyLabel={busy?.label ?? SAVING}
        onPage={setPage}
        onAskCombine={(suggestion) =>
          void prepare([suggestion], suggestion.key)
        }
        onCancelCombine={() => setConfirmingKey(null)}
        onCombine={(suggestion) => void run("combine", suggestion)}
        onDismiss={(suggestion) => void run("dismiss", suggestion)}
      />
    </section>
  );
}
