import { useCallback, useEffect, useRef, useState } from "react";
import {
  type SpreadImpact,
  SpreadImpactSchema,
} from "../../shared/spread-impact.js";
import { ApiError, requestJson, useJobSignal } from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { enumLabel } from "../labels.js";
import { notifyDecisionSaved } from "./DecisionHistory.js";
import { bulkOutcomeMessage, SpreadBulkConfirm } from "./SpreadBulkCombine.js";
import { SpreadImpactView } from "./SpreadImpactView.js";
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
  target?: { key: string; expected: string | null };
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
  | {
      status: "ready";
      buildId: string | null;
      suggestions: SpreadSuggestionView[];
    };

function useSpreadSuggestions(reloadKey: string | null | undefined) {
  const [state, setState] = useState<Loaded>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey and attempt are refetch triggers.
  useEffect(() => {
    const controller = new AbortController();
    fetchSpreadSuggestions(controller.signal)
      .then(({ suggestions, buildId }) => {
        if (!controller.signal.aborted)
          setState({ status: "ready", suggestions, buildId });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });
    return () => controller.abort();
  }, [reloadKey, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, reload };
}

const fields = {
  account: "Account",
  currency: "Currency",
  underlying: "Underlying",
  shape: "Strategy",
  openingDate: "Opened",
  expiry: "Expiry",
} as const;
type Field = keyof typeof fields;
const filterKeys = Object.keys(fields) as Field[];
const BULK = "__all__";
const SAVING = "Saving and rebuilding…";
const CHECKING = "Checking leg records and rebuilding a temporary journal…";

function detailOf(caught: unknown): string {
  return caught instanceof ApiError || caught instanceof Error
    ? caught.message
    : String(caught);
}

function failureMessage(action: Action, caught: unknown): string {
  const what = action === "combine" ? "combine these trades" : "dismiss this";
  return `Could not ${what}: ${detailOf(caught)} Check revision history before retrying.`;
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
  target,
  onChanged,
  onCount,
}: SpreadSuggestionsProps) {
  const { state, reload } = useSpreadSuggestions(reloadKey);
  const [filters, setFilters] = useState<Partial<Record<Field, string>>>({});
  const [selected, setSelected] = useState(new Set<string>());
  const [batch, setBatch] = useState<readonly SpreadSuggestionView[]>([]);
  const [page, setPage] = useState(1);
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ key: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [perLeg, setPerLeg] = useState(false);
  const [impact, setImpact] = useState<SpreadImpact>([]);
  const [plans, setPlans] = useState<Plans>(new Map());
  const buildId = state.status === "ready" ? state.buildId : null;
  const guard = useRef<
    { expectedBuildId: string; expectedWatermark: number } | undefined
  >(undefined);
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
    return mergeDecisions(suggestion, plan, id, perLeg);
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
        const result = await fetchSuggestionMetadata(targets, signal);
        if (!buildId || result.buildId !== buildId)
          throw new Error("The build changed. Refresh Review.");
        const previewGuard = {
          expectedBuildId: buildId,
          expectedWatermark: result.watermark,
        };
        const metadata = result.metadata;
        if (signal.aborted) return;
        const planned = targets.map((target) => planMerge(target, metadata));
        const merges = targets.map((target, i) => {
          const chosenStrategyId = planned[i]?.survivorId;
          return {
            chosenStrategyId,
            mergedStrategyIds: target.strategyIds.filter(
              (id) => id !== chosenStrategyId,
            ),
          };
        });
        const preview = await requestJson(
          "/api/review/spread-preview",
          SpreadImpactSchema,
          "POST",
          { ...previewGuard, merges },
          { signal },
        );
        if (signal.aborted) return;
        guard.current = previewGuard;
        setPerLeg(false);
        setImpact(preview);
        setPlans(new Map(planned.map((plan) => [plan.key, plan])));
        if (key === BULK) setBatch(targets);
        setConfirmingKey(key);
      },
      (caught) =>
        `Could not preview this grouping. ${detailOf(caught)} Nothing was changed.`,
    );
  }

  function finish(applied: readonly SpreadSuggestionView[], action: Action) {
    for (const suggestion of applied)
      requestIds.current.delete(`${action}:${suggestion.key}`);
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of applied) next.delete(item.key);
      return next;
    });
    notifyDecisionSaved();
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
          action === "combine" ? guard.current : undefined,
        );
        if (signal.aborted) return;
        const failure = outcome.failure ?? outcome.rebuildFailure;
        if (failure !== null) {
          setConfirmingKey(null);
          throw failure;
        }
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
          guard.current,
        );
        if (signal.aborted) return;
        if (outcome.applied > 0)
          finish(all.slice(0, outcome.applied), "combine");
        const message = bulkOutcomeMessage(outcome);
        if (message !== null) {
          setConfirmingKey(null);
          setError(message);
        }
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
  if (target?.expected && target.expected !== state.buildId)
    return (
      <p role="status">
        The build changed. Open all review items for the current queue.
      </p>
    );
  const all = target
    ? state.suggestions.filter((s) => s.key === target.key)
    : state.suggestions;
  if (target && !all.length)
    return <p role="status">This spread is no longer pending.</p>;
  if (all.length === 0) return error ? <p role="alert">{error}</p> : null;
  const filtered = all.filter((item) =>
    filterKeys.every((key) => !filters[key] || filters[key] === item[key]),
  );
  const chosen = all.filter((item) => selected.has(item.key));
  const hidden =
    chosen.length - filtered.filter((item) => selected.has(item.key)).length;
  const targets = chosen.length ? chosen : filtered;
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
      {confirmingKey === BULK && (
        <label className="action-row">
          <input
            type="checkbox"
            checked={perLeg}
            disabled={!!busy}
            onChange={(event) => setPerLeg(event.target.checked)}
          />
          Keep separate notes and stop prices per leg
        </label>
      )}
      {confirmingKey === BULK && <SpreadImpactView impact={impact} />}
      {confirmingKey === BULK ? (
        <SpreadBulkConfirm
          suggestions={batch}
          selected={chosen.length > 0}
          perLeg={perLeg}
          plans={plans}
          busy={busy !== null}
          onConfirm={() => void combineAll(batch)}
          onCancel={() => setConfirmingKey(null)}
        />
      ) : all.length > 1 ||
        chosen.length > 0 ||
        Object.values(filters).some(Boolean) ? (
        <fieldset
          className="spread-filters"
          disabled={busy !== null || confirmingKey !== null}
        >
          <legend>Filter spreads</legend>
          <div className="action-row">
            {filterKeys.map((key) => (
              <label key={key}>
                {fields[key]}
                <select
                  aria-label={fields[key]}
                  value={filters[key] ?? ""}
                  onChange={(e) => {
                    setFilters({ ...filters, [key]: e.target.value });
                    setPage(1);
                  }}
                >
                  <option value="">All</option>
                  {[
                    ...new Set(
                      all.map((row) => row[key]).concat(filters[key] || []),
                    ),
                  ]
                    .sort()
                    .map((value) => (
                      <option key={value} value={value}>
                        {key === "shape" ? enumLabel(value) : value}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            <button
              type="button"
              onClick={() => {
                setFilters({});
                setPage(1);
              }}
            >
              Reset filters
            </button>
          </div>
          <p role="status">
            {filtered.length} of {all.length} matching · {chosen.length}{" "}
            selected {hidden > 0 && `(${hidden} outside filters)`}
          </p>
          <div className="action-row">
            <button
              type="button"
              disabled={!filtered.length}
              onClick={() =>
                setSelected(
                  new Set([...selected, ...filtered.map((item) => item.key)]),
                )
              }
            >
              Select matching
            </button>
            <button
              type="button"
              disabled={!chosen.length}
              onClick={() => setSelected(new Set())}
            >
              Clear selection
            </button>
            <button
              type="button"
              disabled={!targets.length}
              onClick={() => void prepare(targets, BULK)}
            >
              {chosen.length
                ? `Combine selected (${chosen.length})`
                : filtered.length === all.length
                  ? `Combine all ${all.length} suggested`
                  : `Combine matching (${filtered.length})`}
            </button>
          </div>
        </fieldset>
      ) : null}
      {busy?.key === BULK && <p role="status">{busy.label}</p>}
      {confirmingKey !== BULK && (
        <SpreadSuggestionList
          perLeg={perLeg}
          onPerLeg={setPerLeg}
          impact={impact}
          suggestions={filtered}
          selected={selected}
          onSelect={(key, checked) =>
            setSelected((prev) => {
              const next = new Set(prev);
              if (checked) next.add(key);
              else next.delete(key);
              return next;
            })
          }
          page={page}
          confirmingKey={confirmingKey}
          confirmingPlan={
            confirming ? (plans.get(confirming.key) ?? null) : null
          }
          busyKey={busy?.key ?? null}
          busyLabel={busy?.label ?? SAVING}
          onPage={(next) => {
            setConfirmingKey(null);
            setPage(next);
          }}
          onAskCombine={(suggestion) =>
            void prepare([suggestion], suggestion.key)
          }
          onCancelCombine={() => setConfirmingKey(null)}
          onCombine={(suggestion) => void run("combine", suggestion)}
          onDismiss={(suggestion) => void run("dismiss", suggestion)}
        />
      )}
    </section>
  );
}
