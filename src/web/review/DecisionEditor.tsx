import { useEffect, useRef, useState } from "react";
import {
  AnalysisEnvelopeSchema,
  type RunSummaryDto,
} from "../../shared/api.js";
import {
  ApiError,
  DecisionResponseSchema,
  ImportsEnvelope,
  JournalEnvelope,
  RunSummariesEnvelope,
  request,
  requestJson,
  TransactionsEnvelope,
} from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { enumLabel } from "../labels.js";
import { formatInstant } from "../timestamps.js";
import { notifyDecisionSaved } from "./DecisionHistory.js";
import { moreChoices, selectField, textField } from "./decision-fields.js";
import {
  type Built,
  buildDecision,
  decisionKindLabel,
  defaultMatchLabel,
  KINDS,
  type Kind,
} from "./decision-input.js";
import { useDecisionOptions } from "./useDecisionOptions.js";

const LIFECYCLE_EVENTS = ["assignment", "exercise", "expiry", "roll"] as const;
type LifecycleEvent = (typeof LIFECYCLE_EVENTS)[number];

const STRATEGY_KINDS: readonly Kind[] = [
  "notes",
  "stop_loss",
  "group_explicit",
  "manual_allocation",
];
const EXECUTION_KINDS: readonly Kind[] = [
  "identity_binding",
  "group_explicit",
  "manual_allocation",
  "lifecycle",
];
const IMPORT_KINDS: readonly Kind[] = ["import_exclusion", "import_inclusion"];

function runLabel(run: RunSummaryDto): string {
  const pending =
    run.pendingProposals === 1
      ? "1 open suggestion"
      : `${run.pendingProposals} open suggestions`;
  return `Suggestions from ${formatInstant(run.createdAt)} · ${pending}`;
}

/**
 * Notes and corrections editor. Every choice is a picker over the journal's
 * own records, so nobody types an internal identifier; corrections that
 * change grouping or which files count are previewed before the retained
 * append. With `advancedOnly` the everyday note and stop-price kinds are left
 * to the page's own form.
 */
export function DecisionEditor({
  fixedStrategyId,
  initialNotes,
  initialStopLoss,
  advancedOnly = false,
  onSubmitted,
}: {
  fixedStrategyId?: string;
  initialNotes?: string | null;
  initialStopLoss?: string | null;
  advancedOnly?: boolean;
  onSubmitted?: () => void;
}) {
  // Newest first, so the first page of each picker holds the recent records.
  const journal = useDecisionOptions(
    "/api/journal?pageSize=100&sort=openingDate&order=desc",
    JournalEnvelope,
  );
  const imports = useDecisionOptions(
    "/api/imports?pageSize=100",
    ImportsEnvelope,
  );
  const transactions = useDecisionOptions(
    "/api/transactions?pageSize=100&sort=date&order=desc",
    TransactionsEnvelope,
  );
  // Only the "dismiss a suggestion" picker reads these; a failure here must
  // not block the rest of the editor.
  const runs = useDecisionOptions(
    "/api/analysis?pageSize=100",
    RunSummariesEnvelope,
  );

  const strategies = journal.items;
  const importList = imports.items;
  const executions = transactions.items;
  const kinds = advancedOnly ? KINDS.filter((entry) => entry.advanced) : KINDS;

  const [kind, setKind] = useState<Kind>(kinds[0]?.value ?? "notes");
  const [strategyId, setStrategyId] = useState(fixedStrategyId ?? "");
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [stopPrice, setStopPrice] = useState(initialStopLoss ?? "");
  const [importId, setImportId] = useState("");
  const [runId, setRunId] = useState("");
  const [evidenceHash, setEvidenceHash] = useState("");
  const [reason, setReason] = useState("");
  const [sourceKey, setSourceKey] = useState("");
  const [targetKey, setTargetKey] = useState("");
  const [canonical, setCanonical] = useState("");
  const [expectedQuantity, setExpectedQuantity] = useState("");
  const [chosenId, setChosenId] = useState("");
  const [mergedIds, setMergedIds] = useState<string[]>([]);
  const [lifecycleEvent, setLifecycleEvent] =
    useState<LifecycleEvent>("assignment");
  const [allocQuantity, setAllocQuantity] = useState("");
  const [allocCash, setAllocCash] = useState("");

  const [preview, setPreview] = useState<Built | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    sequence: number;
    kind: string;
  } | null>(null);
  const [lastSequence, setLastSequence] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  // Synchronous guard: a second click can land before React re-renders the
  // disabled button.
  const inFlight = useRef(false);
  // One clientRequestId per built payload, reused when the same payload is
  // retried so the server's idempotency check can recognise the repeat.
  const pendingRequest = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    if (error !== null) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    if (!journal.data) return;
    const ids = new Set(journal.data.items.map((s) => s.id));
    const firstId = journal.data.items[0]?.id ?? "";
    setStrategyId(
      (id) => fixedStrategyId ?? (id === "" ? firstId : ids.has(id) ? id : ""),
    );
    setChosenId((id) => (ids.has(id) ? id : ""));
    setMergedIds((current) => current.filter((id) => ids.has(id)));
    setPreview(null);
  }, [fixedStrategyId, journal.data]);
  useEffect(() => {
    if (!imports.data) return;
    const ids = new Set(imports.data.items.map((i) => i.id));
    setImportId((id) => (ids.has(id) ? id : ""));
    setPreview(null);
  }, [imports.data]);
  useEffect(() => {
    if (!transactions.data) return;
    const keys = new Set(transactions.data.items.map((e) => e.key));
    setSourceKey((key) => (keys.has(key) ? key : ""));
    setTargetKey((key) => (keys.has(key) ? key : ""));
    setPreview(null);
  }, [transactions.data]);

  const kindDef = KINDS.find((entry) => entry.value === kind) ?? KINDS[0];
  const selectedExecution = executions.find((entry) => entry.key === sourceKey);
  const effectiveStrategyId = fixedStrategyId ?? strategyId;
  const strategyById = new Map(strategies.map((entry) => [entry.id, entry]));

  function validate(): Built | null {
    try {
      return buildDecision({
        kind,
        effectiveStrategyId,
        notes,
        stopPrice,
        importId,
        evidenceHash,
        reason,
        sourceKey,
        targetKey,
        canonical,
        expectedQuantity,
        chosenId,
        mergedIds,
        lifecycleEvent,
        allocQuantity,
        allocCash,
        selectedExecution,
        strategyById,
        importList,
        executions,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return null;
    }
  }

  function onPreview() {
    setResult(null);
    setError(null);
    const built = validate();
    if (built !== null) setPreview(built);
  }

  function requestIdFor(built: Built): string {
    const key = JSON.stringify(built.payload);
    if (pendingRequest.current?.key !== key) {
      pendingRequest.current = { key, id: crypto.randomUUID() };
    }
    return pendingRequest.current.id;
  }

  async function submit(built: Built) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setResult(null);
    const body: Record<string, unknown> = {
      clientRequestId: requestIdFor(built),
      author: "user",
      supersedesId: null,
      ...built.payload,
      ...(lastSequence === null ? {} : { expectedWatermark: lastSequence }),
    };
    try {
      const response = await requestJson(
        "/api/decisions",
        DecisionResponseSchema,
        "POST",
        body,
      );
      pendingRequest.current = null;
      const sequence = response.decision.sequence;
      setLastSequence(sequence);
      setResult({ sequence, kind: response.decision.kind });
      setPreview(null);
      notifyDecisionSaved();
      onSubmitted?.();
    } catch (caught) {
      // Whatever was typed stays in the form: only the message changes.
      if (
        caught instanceof ApiError &&
        (caught.code === "STALE_INPUT" || caught.code === "ALLOCATION_CONFLICT")
      ) {
        // Drop the cached water mark so the retry re-reads the server state.
        setLastSequence(null);
        setPreview(null);
        setError("Inputs changed; the view was refreshed. Please try again.");
        journal.reload();
        imports.reload();
        transactions.reload();
      } else if (caught instanceof ApiError) {
        setError(caught.message);
      } else {
        setError(String(caught));
      }
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  function onRecord() {
    if (inFlight.current) return;
    setResult(null);
    setError(null);
    const built = validate();
    if (built !== null) void submit(built);
  }

  /** Resolves the picked suggestion run to the evidence it was based on. */
  async function onPickRun(id: string) {
    setRunId(id);
    setEvidenceHash("");
    if (id === "") return;
    try {
      const { run } = await request(
        `/api/analysis/${encodeURIComponent(id)}`,
        AnalysisEnvelopeSchema,
      );
      setEvidenceHash(run.evidence.contentHash);
    } catch (caught) {
      setRunId("");
      setError(
        `Could not load that suggestion: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }
  }

  function onPickSource(key: string) {
    setSourceKey(key);
    const execution = executions.find((entry) => entry.key === key);
    setAllocQuantity(execution?.quantity ?? "");
    setAllocCash(execution?.netCash ?? "");
    // Pre-fill what identifies the transaction so nothing has to be typed.
    setExpectedQuantity(execution?.quantity ?? "");
    setCanonical(execution ? defaultMatchLabel(execution) : "");
  }

  if (
    journal.status === "loading" ||
    imports.status === "loading" ||
    transactions.status === "loading"
  ) {
    return <Loading label="Loading review editor…" testId="editor-loading" />;
  }
  if (
    journal.status === "error" ||
    imports.status === "error" ||
    transactions.status === "error"
  ) {
    return (
      <ErrorPanel
        message="Failed to load review data."
        onRetry={() => {
          journal.reload();
          imports.reload();
          transactions.reload();
        }}
      />
    );
  }

  const picksStrategy =
    fixedStrategyId === undefined && STRATEGY_KINDS.includes(kind);
  // Only the lists the chosen correction actually picks from are offered.
  const optionLists = [
    {
      label: "strategies",
      source: journal,
      used: picksStrategy || kind === "group_merge",
    },
    { label: "imports", source: imports, used: IMPORT_KINDS.includes(kind) },
    {
      label: "executions",
      source: transactions,
      used: EXECUTION_KINDS.includes(kind),
    },
    { label: "suggestions", source: runs, used: kind === "rejection" },
  ].filter((list) => list.used);

  const strategyChoices = strategies.map((strategy) => ({
    value: strategy.id,
    label: strategy.description,
  }));
  const executionChoices = (withQuantity: boolean) =>
    executions.map((execution) => ({
      value: execution.key,
      label: `${execution.instrument.symbol} ${execution.date}${withQuantity ? ` qty ${execution.quantity}` : ""}`,
    }));
  const sourceExecutionField = (withQuantity = true) =>
    selectField({
      label: "Source execution",
      value: sourceKey,
      placeholder: "Select a source execution",
      choices: executionChoices(withQuantity),
      onChange: onPickSource,
    });

  const toggleMerged = (id: string) => {
    setMergedIds(
      mergedIds.includes(id)
        ? mergedIds.filter((entry) => entry !== id)
        : [...mergedIds, id],
    );
  };
  const title = advancedOnly
    ? "Advanced corrections"
    : "Record a note or correction";

  return (
    <section
      className="decision-editor"
      aria-label={title}
      onChangeCapture={() => {
        setPreview(null);
        setError(null);
        setResult(null);
      }}
    >
      {advancedOnly ? null : <h3>{title}</h3>}

      {selectField({
        label: "What do you want to do?",
        value: kind,
        choices: kinds.map((entry) => ({
          value: entry.value,
          label: entry.label,
        })),
        onChange: (value) => {
          setKind(value as Kind);
          setPreview(null);
          setError(null);
        },
      })}
      <p className="kind-hint" data-testid="kind-description">
        {kindDef.description}
        {kindDef.consequential
          ? " You will see a summary to confirm before anything is saved."
          : ""}
      </p>

      {optionLists.map(({ label, source }) =>
        moreChoices({
          label,
          shown: source.items.length,
          total: source.data?.total,
          busy: source.busy,
          error: source.moreError,
          onLoadMore: () => void source.loadMore(),
        }),
      )}

      {picksStrategy
        ? selectField({
            label: "Strategy",
            value: strategyId,
            placeholder: "Select a strategy",
            choices: strategyChoices,
            onChange: setStrategyId,
          })
        : null}

      {kind === "notes" ? (
        <p>
          <label>
            Notes{" "}
            <textarea
              aria-label="Notes"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
        </p>
      ) : null}

      {kind === "stop_loss"
        ? textField({
            label: "Stop loss price",
            value: stopPrice,
            numeric: true,
            onChange: setStopPrice,
          })
        : null}

      {IMPORT_KINDS.includes(kind)
        ? selectField({
            label: "Import",
            value: importId,
            placeholder: "Select an import",
            choices: importList.map((entry) => ({
              value: entry.id,
              label: entry.filename,
            })),
            onChange: setImportId,
          })
        : null}

      {kind === "rejection" ? (
        <>
          {selectField({
            label: "Suggestion to dismiss",
            value: runId,
            placeholder:
              runs.items.length === 0
                ? "No suggestions to dismiss"
                : "Select a suggestion run",
            choices: runs.items.map((run) => ({
              value: run.id,
              label: runLabel(run),
            })),
            hint: "Suggestions can also be dismissed one by one where they are listed, above.",
            onChange: (id) => void onPickRun(id),
          })}
          {textField({
            label: "Reason",
            value: reason,
            onChange: setReason,
          })}
          <details>
            <summary>Enter a reference manually</summary>
            {textField({
              label: "Evidence reference",
              value: evidenceHash,
              hint: "Filled in when you pick a suggestion. Paste a reference here only if support gave you one.",
              onChange: setEvidenceHash,
            })}
          </details>
        </>
      ) : null}

      {kind === "identity_binding" ? (
        <>
          {sourceExecutionField()}
          {textField({
            label: "Matching label",
            value: canonical,
            hint: "Rows saved with the same label are treated as one transaction. It is filled in from the transaction you pick; repeat this for each duplicate row.",
            onChange: setCanonical,
          })}
          {textField({
            label: "Expected quantity",
            value: expectedQuantity,
            numeric: true,
            onChange: setExpectedQuantity,
          })}
        </>
      ) : null}

      {kind === "group_explicit" || kind === "manual_allocation"
        ? sourceExecutionField()
        : null}

      {kind === "manual_allocation" ? (
        <fieldset>
          <legend>How much belongs to this strategy</legend>
          <p className="muted">
            {selectedExecution === undefined
              ? "Choose a source execution to edit its allocation."
              : `${selectedExecution.instrument.symbol} source quantity ${selectedExecution.quantity}, source cash ${selectedExecution.netCash}`}
          </p>
          {textField({
            label: "Allocated quantity",
            value: allocQuantity,
            numeric: true,
            onChange: setAllocQuantity,
          })}
          {textField({
            label: "Allocated cash",
            value: allocCash,
            numeric: true,
            onChange: setAllocCash,
          })}
        </fieldset>
      ) : null}

      {kind === "group_merge" ? (
        <fieldset>
          <legend>Merge strategies</legend>
          {selectField({
            label: "Surviving strategy",
            value: chosenId,
            placeholder: "Choose the survivor",
            choices: strategyChoices,
            onChange: setChosenId,
          })}
          {strategies.map((strategy) => (
            <label key={strategy.id} className="check-row">
              <input
                type="checkbox"
                checked={mergedIds.includes(strategy.id)}
                onChange={() => toggleMerged(strategy.id)}
              />
              {strategy.description} · qty{" "}
              {strategy.positions.map((entry) => entry.quantity).join("/") ||
                "0"}
            </label>
          ))}
        </fieldset>
      ) : null}

      {kind === "lifecycle" ? (
        <>
          {selectField({
            label: "Lifecycle event",
            value: lifecycleEvent,
            choices: LIFECYCLE_EVENTS.map((value) => ({
              value,
              label: enumLabel(value),
            })),
            onChange: (value) => setLifecycleEvent(value as LifecycleEvent),
          })}
          {selectField({
            label: "Source execution",
            value: sourceKey,
            placeholder: "Select a source execution",
            choices: executionChoices(false),
            onChange: setSourceKey,
          })}
          {selectField({
            label: "Target execution",
            value: targetKey,
            placeholder: "Select a target execution",
            choices: executionChoices(false),
            onChange: setTargetKey,
          })}
        </>
      ) : null}

      {preview !== null ? (
        <div className="preview" data-testid="decision-preview">
          <h4>Confirm this change</h4>
          <p>{preview.summary}</p>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void submit(preview)}
          >
            Confirm change
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => setPreview(null)}
          >
            Cancel
          </button>
        </div>
      ) : null}

      {error !== null ? (
        <div
          role="alert"
          tabIndex={-1}
          ref={errorRef}
          data-testid="error-summary"
          className="error-summary"
        >
          {error}
        </div>
      ) : null}

      {result !== null ? (
        <p data-testid="decision-result" role="status">
          Saved · {decisionKindLabel(result.kind)} · decision #{result.sequence}
        </p>
      ) : null}

      {preview === null ? (
        kindDef.consequential ? (
          <button type="button" disabled={submitting} onClick={onPreview}>
            Preview change
          </button>
        ) : (
          <button type="button" disabled={submitting} onClick={onRecord}>
            {kindDef.saveLabel}
          </button>
        )
      ) : null}

      <details data-testid="candidates" className="candidates">
        <summary>Technical details</summary>
        <p className="field-hint">
          Strategies currently loaded for the pickers above, with their
          remaining quantities.
        </p>
        <ul>
          {strategies.map((strategy) => (
            <li key={strategy.id}>
              {strategy.description} · {strategy.currency} ·{" "}
              {enumLabel(strategy.status)} · qty{" "}
              {strategy.positions.map((entry) => entry.quantity).join("/") ||
                "0"}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
