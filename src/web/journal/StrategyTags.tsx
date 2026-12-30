import { type FormEvent, useRef, useState } from "react";
import {
  hasAnyLabel,
  type TagVocabulary,
  type TradeTags,
} from "../../shared/trade-tags.js";
import { useJson } from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { BuildAction } from "../lifecycles/BuildAction.js";
import { navigate } from "../navigation.js";
import { useUnsavedGuard } from "../unsaved.js";
import {
  type StrategyTagsResponse,
  StrategyTagsResponseSchema,
} from "./api.js";
import { TagInput } from "./TagInput.js";
import {
  draftLabels,
  draftOf,
  sameLabels,
  strategyTagsDecision,
  type TagDraft,
} from "./tags.js";
import { useSaveDecision } from "./useSaveDecision.js";

type SaveState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "saved" }
  | { kind: "rebuilt" };

/**
 * The form itself, mounted once the stored labels are known. It keeps what
 * was typed when a save fails, and a later refresh of the stored labels never
 * overwrites input the person has not saved yet.
 */
export function StrategyTagsForm({
  strategyId,
  stored: initial,
  decisionId,
  absorbedStrategyIds,
  vocabulary,
  onSaved,
  onRebuilt,
}: {
  strategyId: string;
  stored: TradeTags;
  /** The decision the next save replaces, as last read from the journal. */
  decisionId: string | null;
  /** Combined-in strategies whose labels `stored` already includes. */
  absorbedStrategyIds?: readonly string[] | undefined;
  vocabulary: TagVocabulary;
  onSaved?: (() => void) | undefined;
  /** Called once a rebuild requested from this form has completed. */
  onRebuilt?: (() => void) | undefined;
}) {
  const [draft, setDraft] = useState<TagDraft>(() => draftOf(initial));
  const [stored, setStored] = useState<TradeTags>(initial);
  // Fixed with the draft: a later refresh must not claim labels the draft
  // was never seeded with.
  const [absorbed] = useState(absorbedStrategyIds);
  const [state, setState] = useState<SaveState>({ kind: "idle" });
  const { save, busy } = useSaveDecision(onSaved);
  const dirty = !sameLabels(draftLabels(draft), stored);
  useUnsavedGuard(dirty);

  function edit(patch: Partial<TagDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setState({ kind: "idle" });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const labels = draftLabels(draft);
    let payload: Record<string, unknown>;
    try {
      payload = strategyTagsDecision(strategyId, labels, decisionId, absorbed);
    } catch (caught) {
      setState({
        kind: "error",
        message: caught instanceof Error ? caught.message : String(caught),
      });
      return;
    }
    setState({ kind: "idle" });
    const outcome = await save(payload);
    if (!outcome.saved) {
      // The draft is left exactly as typed so nothing has to be re-entered.
      setState({ kind: "error", message: outcome.message });
      return;
    }
    setStored(labels);
    setDraft((current) =>
      sameLabels(draftLabels(current), labels) ? draftOf(labels) : current,
    );
    setState({ kind: "saved" });
  }

  const empty = !hasAnyLabel(stored);
  return (
    <section
      className="card strategy-notes strategy-tags"
      aria-label="Setup, mistakes and tags"
      data-testid="strategy-tags-form"
    >
      <h3>Setup, mistakes and tags</h3>
      <p className="muted">
        Label this trade so the dashboard can compare results by setup, mistake
        category and tag. Labels are lower-cased, so “FOMO” and “fomo” are the
        same.
      </p>
      <form aria-label="Tags form" onSubmit={(event) => void submit(event)}>
        <div className="tag-input">
          <label htmlFor="strategy-setup">
            Setup <span className="muted">(one, optional)</span>
          </label>
          <input
            id="strategy-setup"
            aria-label="Setup"
            list="strategy-setup-suggestions"
            autoComplete="off"
            autoCapitalize="none"
            value={draft.setup}
            onChange={(event) => edit({ setup: event.target.value })}
          />
          <datalist id="strategy-setup-suggestions">
            {vocabulary.setups.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
        </div>
        <TagInput
          id="strategy-mistakes"
          label="Mistake categories"
          hint="Press Enter or type a comma after each one."
          list={draft.mistakes}
          suggestions={vocabulary.mistakes}
          onChange={(mistakes) => edit({ mistakes })}
        />
        <TagInput
          id="strategy-tags"
          label="Tags"
          hint="Press Enter or type a comma after each one."
          list={draft.tags}
          suggestions={vocabulary.tags}
          onChange={(tags) => edit({ tags })}
        />
        {state.kind === "error" ? (
          <p className="form-error" role="alert">
            {state.message}
          </p>
        ) : null}
        <div className="form-actions">
          <button type="submit" disabled={busy || (!dirty && empty)}>
            {busy ? "Saving…" : "Save tags"}
          </button>
          {state.kind === "saved" || state.kind === "rebuilt" ? (
            <span role="status" data-testid="tags-saved">
              Tags saved.
            </span>
          ) : dirty ? (
            <span className="muted">Not saved yet</span>
          ) : null}
        </div>
      </form>
      {state.kind === "saved" ? (
        <div className="strategy-tags-rebuild" data-testid="tags-rebuild-note">
          <p className="muted">
            The journal shows these labels straight away. Dashboard analytics by
            tag are calculated when the journal is rebuilt, so they include this
            change after the next rebuild.
          </p>
          <BuildAction
            onBuilt={() => {
              setState({ kind: "rebuilt" });
              onRebuilt?.();
            }}
          />
        </div>
      ) : null}
      {state.kind === "rebuilt" ? (
        <p className="muted" role="status" data-testid="tags-rebuilt">
          Journal rebuilt. Dashboard analytics now include these labels.
        </p>
      ) : null}
    </section>
  );
}

/**
 * Tag editor for one strategy. It reads the stored labels and the vocabulary
 * already in use on its own, so the strategy page only has to mount it.
 */
export function StrategyTags({
  strategyId,
  onSaved,
}: {
  strategyId: string;
  /** Called after a save or a rebuild so the page can refresh its badge. */
  onSaved?: (() => void) | undefined;
}) {
  const remote = useJson(
    `/api/strategies/${encodeURIComponent(strategyId)}/tags`,
    StrategyTagsResponseSchema,
  );
  // The last labels read. A failed refresh after a save must not unmount the
  // form, which may hold input that has not been saved yet.
  const loaded = useRef<StrategyTagsResponse | null>(null);
  if (remote.data?.strategyId === strategyId) loaded.current = remote.data;
  const data =
    loaded.current?.strategyId === strategyId ? loaded.current : null;
  if (data === null)
    return remote.status === "error" ? (
      <ErrorPanel
        message={remote.error?.message ?? "Failed to load this trade’s tags."}
        onRetry={remote.reload}
      />
    ) : (
      <Loading label="Loading tags…" testId="strategy-tags-loading" />
    );
  return (
    <StrategyTagsForm
      key={strategyId}
      strategyId={strategyId}
      stored={data.tags}
      decisionId={data.decisionId}
      absorbedStrategyIds={data.absorbedStrategyIds}
      vocabulary={data.vocabulary}
      onSaved={() => {
        remote.reload();
        onSaved?.();
      }}
      onRebuilt={() => {
        remote.reload();
        // A page opened from the journal is pinned to the build it came from.
        // The rebuild replaced that build, so drop the pin instead of letting
        // the page report that the build changed; strategy ids are durable.
        const pinned = new URLSearchParams(window.location.search).has(
          "expectedBuildId",
        );
        if (pinned)
          navigate(`/strategies/${encodeURIComponent(strategyId)}`, {
            replace: true,
          });
        else onSaved?.();
      }}
    />
  );
}
