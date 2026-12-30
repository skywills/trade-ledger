import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ErrorPanel, Loading, Timestamp } from "../components.js";
import { Link } from "../navigation.js";
import {
  FLEX_INTERVAL_OPTIONS,
  FLEX_QUERY_ID,
  FLEX_TOKEN,
  type FlexApi,
  type FlexRun,
  type FlexSettings,
  type FlexStagedPreview,
  flexApi,
  flexEndpointHost,
  flexFetchBlocker,
  flexRunLabel,
  flexStateLabel,
} from "./flex-api.js";
import "./flex-fetch.css";

export interface FlexFetchPanelProps {
  /**
   * Called when the user chooses to review a staged statement. Receives the
   * preview exactly as the import preview route returns it, plus its filename.
   * Without it, staged runs show a plain "waiting for review" note.
   */
  onReviewPreview?: (staged: FlexStagedPreview) => void;
  /** Link target for a committed import. */
  importHref?: (importId: string) => string;
  /** Test seam; defaults to the real same-origin API. */
  api?: FlexApi;
  /** How often to refresh while a fetch is in flight. */
  pollMs?: number;
}

export interface FlexFetchViewProps {
  settings: FlexSettings;
  runs: readonly FlexRun[];
  /** The action in progress, or null when idle. */
  busy: string | null;
  error: string | null;
  canReview: boolean;
  importHref: (importId: string) => string;
  onToggle: (enabled: boolean) => void;
  onSaveQueryId: (queryId: string) => void;
  onInterval: (hours: number) => void;
  onSaveToken: (token: string) => void;
  onRemoveToken: () => void;
  onFetch: () => void;
  onReview: (run: FlexRun) => void;
}

const defaultImportHref = (importId: string) =>
  `/imports?import=${encodeURIComponent(importId)}`;

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "The request failed. Try again.";
}

function QueryIdForm({
  settings,
  disabled,
  onSave,
}: {
  settings: FlexSettings;
  disabled: boolean;
  onSave: (queryId: string) => void;
}) {
  const [draft, setDraft] = useState(settings.queryId ?? "");
  const value = draft.trim();
  const valid = FLEX_QUERY_ID.test(value);
  const changed = value !== (settings.queryId ?? "");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (valid && changed) onSave(value);
  }
  return (
    <form className="flex-fetch-field" onSubmit={submit}>
      <label htmlFor="flex-query-id">Flex query ID</label>
      <div className="flex-fetch-inline">
        <input
          id="flex-query-id"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={draft}
          aria-describedby="flex-query-id-help"
          aria-invalid={value !== "" && !valid}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" disabled={disabled || !valid || !changed}>
          Save query ID
        </button>
      </div>
      <p id="flex-query-id-help" className="muted field-help">
        {value !== "" && !valid
          ? "The query ID is the number shown next to your Flex query in Client Portal."
          : "Client Portal → Performance & Reports → Flex Queries. The query's format must be CSV."}
      </p>
    </form>
  );
}

function TokenForm({
  settings,
  disabled,
  onSave,
  onRemove,
}: {
  settings: FlexSettings;
  disabled: boolean;
  onSave: (token: string) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState("");
  const value = draft.trim();
  const valid = FLEX_TOKEN.test(value);
  const mounted = settings.tokenSource === "mounted";
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    onSave(value);
    // The token is never kept in the page once it has been sent.
    setDraft("");
  }
  return (
    <form className="flex-fetch-field" onSubmit={submit}>
      <label htmlFor="flex-token">Flex token</label>
      <p data-testid="flex-token-state">
        <span
          className={`badge ${settings.tokenConfigured ? "badge-success" : ""}`}
        >
          {settings.tokenConfigured ? "Configured" : "Not set"}
        </span>{" "}
        <span className="muted">
          {mounted
            ? "Provided by a mounted secret file; change it there."
            : settings.tokenConfigured
              ? "Saved on this computer. It is never shown again."
              : "Paste the token from Flex Web Service Configuration."}
        </span>
      </p>
      {mounted ? null : (
        <div className="flex-fetch-inline">
          <input
            id="flex-token"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            placeholder={settings.tokenConfigured ? "New token" : "Token"}
            aria-invalid={value !== "" && !valid}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" disabled={disabled || !valid}>
            {settings.tokenConfigured ? "Replace token" : "Save token"}
          </button>
          {settings.tokenConfigured ? (
            <button type="button" disabled={disabled} onClick={onRemove}>
              Remove token
            </button>
          ) : null}
        </div>
      )}
    </form>
  );
}

function RunAction({
  run,
  props,
}: {
  run: FlexRun;
  props: FlexFetchViewProps;
}) {
  if (run.status === "staged" && run.previewState === "staged") {
    return props.canReview ? (
      <button
        type="button"
        disabled={props.busy !== null}
        onClick={() => props.onReview(run)}
      >
        Review staged import
      </button>
    ) : (
      <span className="muted">Waiting for review</span>
    );
  }
  if (run.importId !== null) {
    return <Link to={props.importHref(run.importId)}>View import</Link>;
  }
  return null;
}

function RunList({ props }: { props: FlexFetchViewProps }) {
  if (props.runs.length === 0) {
    return <p className="muted">No statements have been fetched yet.</p>;
  }
  return (
    <ol className="flex-fetch-runs" data-testid="flex-runs">
      {props.runs.map((run) => {
        const { label, tone } = flexRunLabel(run);
        return (
          <li key={run.id} data-status={run.status}>
            <div className="flex-fetch-run-head">
              <Timestamp value={run.startedAt} />
              <span className="muted">
                {run.trigger === "scheduled" ? "Scheduled" : "Manual"}
              </span>
              <span
                className={`badge ${tone === "neutral" ? "" : `badge-${tone}`}`}
              >
                {label}
              </span>
            </div>
            <p className="flex-fetch-run-message">
              {run.status === "running"
                ? `${run.progress ?? "Starting"}…`
                : run.message}
            </p>
            <RunAction run={run} props={props} />
          </li>
        );
      })}
    </ol>
  );
}

/** Pure view: everything it shows and does arrives through props. */
export function FlexFetchPanelView(props: FlexFetchViewProps) {
  const { settings, busy } = props;
  const state = flexStateLabel(settings);
  const blocker = flexFetchBlocker(settings);
  const fetching = settings.running || busy === "fetch";
  const host = flexEndpointHost(settings.endpoint);
  return (
    <section
      className="flex-fetch"
      aria-labelledby="flex-fetch-title"
      data-testid="flex-fetch-panel"
    >
      <div className="flex-fetch-head">
        <h3 id="flex-fetch-title">Fetch from IBKR</h3>
        <span
          className={`badge ${state.tone === "neutral" ? "" : `badge-${state.tone}`}`}
          data-testid="flex-state"
        >
          {state.label}
        </span>
      </div>
      <p id="flex-fetch-about" className="flex-fetch-about">
        When this is on, the journal asks IBKR's Flex Web Service for your saved
        Flex query and stages the statement here for you to review. Your Flex
        token and query ID are sent only to <code>{host}</code> over HTTPS;
        nothing else leaves this computer, and nothing is imported until you
        confirm it. The token is kept in a private file on this computer, never
        in the journal database or its backups.
      </p>
      <label className="flex-fetch-switch">
        <input
          type="checkbox"
          role="switch"
          aria-checked={settings.enabled}
          checked={settings.enabled}
          disabled={busy !== null}
          aria-describedby="flex-fetch-about"
          onChange={(event) => props.onToggle(event.target.checked)}
        />
        <span>Fetch statements from IBKR</span>
      </label>

      {props.error ? <ErrorPanel message={props.error} /> : null}

      {settings.enabled ? (
        <>
          <QueryIdForm
            key={settings.queryId ?? ""}
            settings={settings}
            disabled={busy !== null}
            onSave={props.onSaveQueryId}
          />
          <TokenForm
            settings={settings}
            disabled={busy !== null}
            onSave={props.onSaveToken}
            onRemove={props.onRemoveToken}
          />
          <div className="flex-fetch-field">
            <label htmlFor="flex-interval">Fetch automatically</label>
            <select
              id="flex-interval"
              value={settings.intervalHours}
              disabled={busy !== null}
              onChange={(event) => props.onInterval(Number(event.target.value))}
            >
              {FLEX_INTERVAL_OPTIONS.some(
                (option) => option.hours === settings.intervalHours,
              ) ? null : (
                <option value={settings.intervalHours}>
                  Every {settings.intervalHours} hours
                </option>
              )}
              {FLEX_INTERVAL_OPTIONS.map((option) => (
                <option key={option.hours} value={option.hours}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="muted field-help" data-testid="flex-next-run">
              {settings.schedulePaused ? (
                "Automatic fetching is paused after the last failure. Fix the problem below, then save the token or query ID again."
              ) : settings.nextRunAt ? (
                <>
                  Next automatic fetch around{" "}
                  <Timestamp value={settings.nextRunAt} />, while the journal is
                  running. Fetched statements wait for your review.
                </>
              ) : (
                "No automatic fetch is scheduled."
              )}
            </p>
          </div>
          <div className="flex-fetch-actions">
            <button
              type="button"
              className="primary"
              disabled={busy !== null || fetching || blocker !== null}
              onClick={props.onFetch}
            >
              {fetching ? "Fetching…" : "Fetch now"}
            </button>
            <span
              className="muted"
              role="status"
              data-testid="flex-fetch-status"
            >
              {fetching
                ? `${props.runs[0]?.status === "running" ? (props.runs[0].progress ?? "Starting") : "Starting"}…`
                : (blocker ?? "")}
            </span>
          </div>
        </>
      ) : null}

      <h4>Recent fetches</h4>
      <RunList props={props} />
    </section>
  );
}

interface Loaded {
  settings: FlexSettings;
  runs: FlexRun[];
}

/**
 * IBKR Flex fetch settings and history. Self-contained: it loads and saves
 * through `/api/flex/*` and only talks to its host page through props.
 */
export function FlexFetchPanel({
  onReviewPreview,
  importHref = defaultImportHref,
  api = flexApi,
  pollMs = 1500,
}: FlexFetchPanelProps) {
  const [data, setData] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const [settings, runs] = await Promise.all([
        api.settings(signal),
        api.runs(signal),
      ]);
      if (!signal?.aborted && alive.current) setData({ settings, runs });
    },
    [api],
  );

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    refresh(controller.signal).catch((cause: unknown) => {
      if (!controller.signal.aborted) setLoadError(messageOf(cause));
    });
    return () => {
      alive.current = false;
      controller.abort();
    };
  }, [refresh]);

  // Follow an in-flight fetch (manual or scheduled) until it settles.
  const inFlight =
    data !== null &&
    (data.settings.running ||
      data.runs.some((run) => run.status === "running"));
  useEffect(() => {
    if (!inFlight) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      refresh(controller.signal).catch(() => undefined);
    }, pollMs);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [inFlight, pollMs, refresh]);

  async function act(name: string, action: () => Promise<unknown>) {
    setBusy(name);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      if (alive.current) setError(messageOf(cause));
      await refresh().catch(() => undefined);
    } finally {
      if (alive.current) setBusy(null);
    }
  }

  if (data === null) {
    return loadError ? (
      <ErrorPanel
        message={loadError}
        onRetry={() => {
          setLoadError(null);
          refresh().catch((cause: unknown) => setLoadError(messageOf(cause)));
        }}
      />
    ) : (
      <Loading label="Loading IBKR fetch settings…" />
    );
  }

  return (
    <FlexFetchPanelView
      settings={data.settings}
      runs={data.runs}
      busy={busy}
      error={error}
      canReview={onReviewPreview !== undefined}
      importHref={importHref}
      onToggle={(enabled) => act("save", () => api.saveSettings({ enabled }))}
      onSaveQueryId={(queryId) =>
        act("save", () => api.saveSettings({ queryId }))
      }
      onInterval={(intervalHours) =>
        act("save", () => api.saveSettings({ intervalHours }))
      }
      onSaveToken={(token) => act("save", () => api.saveToken(token))}
      onRemoveToken={() => act("save", () => api.removeToken())}
      onFetch={() => act("fetch", () => api.fetchNow())}
      onReview={(run) =>
        act("review", async () =>
          onReviewPreview?.(await api.runPreview(run.id)),
        )
      }
    />
  );
}
