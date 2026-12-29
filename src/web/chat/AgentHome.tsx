import { useRef, useState } from "react";
import {
  SendMessageResponseSchema,
  ThreadEnvelopeSchema,
} from "../../shared/chat-api.js";
import {
  ApiError,
  ImportsEnvelope,
  JournalEnvelope,
  requestJson,
  useJson,
} from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { useAgentDraft } from "../insights/AgentDraft.js";
import { Link, navigate, useLocation } from "../navigation.js";
import { useDefaultModel } from "../useDefaultModel.js";
import { Composer, type DraftMessage } from "./Composer.js";

const SUGGESTIONS = [
  "What is my realised P&L by month this year?",
  "Which positions are still open?",
  "Summarise the review issues I should fix first.",
  "Summarise my imports and whether the build is current.",
] as const;

type Model = {
  name: string;
  modelId: string;
  mode: string;
  ready: boolean;
};

function StatusLine({ model }: { model: Model }) {
  const journal = useJson("/api/journal?pageSize=1", JournalEnvelope);
  const data = journal.data;
  return (
    <p className="agent-status">
      {model.ready && <span className="status-dot" aria-hidden="true" />}
      {model.name} <span className="muted">({model.modelId})</span>
      {data !== null ? (
        <span className="muted">
          {" "}
          · {data.total} strategies
          {data.buildId === null ? " · no build yet" : ""}
          {data.stale ? " · build is stale" : ""}
        </span>
      ) : null}
    </p>
  );
}

function JournalStart() {
  const imports = useJson("/api/imports?pageSize=1", ImportsEnvelope);
  if (imports.error)
    return (
      <ErrorPanel
        message="Could not check your journal."
        onRetry={imports.reload}
      />
    );
  if (!imports.data) return <Loading label="Checking journal…" />;
  const { buildId, total } = imports.data;
  return (
    <section className="journal-start card">
      <h2>
        {buildId
          ? "Your journal"
          : total
            ? "Finish building your journal"
            : "Start your trade journal"}
      </h2>
      {buildId ? (
        <Link className="button-link" to="/dashboard">
          Open dashboard
        </Link>
      ) : total ? (
        <>
          <p>Your files are saved. Run a full rebuild to see your trades.</p>
          <a className="button-link" href="/maintenance#rebuild">
            Go to rebuild
          </a>
        </>
      ) : (
        <>
          <p>
            Choose an IBKR Flex CSV to review trades and performance locally.
          </p>
          <Link className="button-link" to="/imports">
            Import IBKR Flex CSV
          </Link>
          <details>
            <summary>How to get started</summary>
            <p>
              Export your IBKR Flex query in CSV format with trade executions.
              Choose the file in Imports, preview the rows, then confirm to
              build your journal.
            </p>
          </details>
        </>
      )}
      <p className="muted">
        Agent chat is optional.{" "}
        <a href="/maintenance#model-profiles">Set up a model</a>
      </p>
    </section>
  );
}

function NoModel() {
  return (
    <div className="agent-setup" role="status">
      <p>
        <strong>Set up a model to start.</strong> The agent needs a verified,
        enabled default model profile.
      </p>
      <a href="/maintenance#model-profiles" className="button-link">
        Open Maintenance → Models
      </a>
    </div>
  );
}

/**
 * Creates the thread (once) and sends the first message. The thread id is
 * returned before sending so a failed send can be retried into the same
 * thread instead of leaving an empty "New conversation" behind each time.
 */
async function createThread(cloudConfirmed: boolean): Promise<string> {
  const { thread } = await requestJson(
    "/api/chat/threads",
    ThreadEnvelopeSchema,
    "POST",
    { cloudConfirmed },
  );
  return thread.id;
}

async function sendFirstMessage(
  threadId: string,
  message: DraftMessage,
): Promise<void> {
  await requestJson(
    `/api/chat/threads/${threadId}/messages`,
    SendMessageResponseSchema,
    "POST",
    message,
  );
}

function CloudConsent({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="cloud-consent">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      Allow sending my journal data to this cloud model
    </label>
  );
}

/** The landing page: one input, a few suggested questions, and model status. */
export function AgentHome({ onStarted }: { onStarted: () => void }) {
  const { model, models } = useDefaultModel();
  const { pathname } = useLocation();
  const [draft, setDraft] = useAgentDraft();
  const [cloudConfirmed, setCloudConfirmed] = useState(false);
  const cloud = model?.mode === "cloud";
  const pendingThread = useRef<string | null>(null);
  const send = async (message: DraftMessage) => {
    try {
      pendingThread.current ??= await createThread(cloudConfirmed);
      const threadId = pendingThread.current;
      await sendFirstMessage(threadId, message);
      pendingThread.current = null;
      onStarted();
      navigate(`/chat/${threadId}`);
    } catch (err) {
      throw err instanceof ApiError
        ? err
        : new Error("Could not start a conversation.");
    }
  };
  if (pathname === "/" && !model?.ready)
    return (
      <div className="journal-entry">
        {models.status === "loading" ? (
          <Loading label="Checking your journal…" />
        ) : (
          <JournalStart />
        )}
        {models.error && (
          <ErrorPanel
            message="Could not check Agent availability."
            onRetry={models.reload}
          />
        )}
      </div>
    );
  return (
    <section className="agent-home" aria-labelledby="agent-home-title">
      <div className="agent-hero">
        <h2 id="agent-home-title">Ask about your journal</h2>
        <p className="muted">
          Ask about P&amp;L, open positions or items awaiting review. You
          approve imports, rebuilds and backups before they run.
        </p>
        {model !== null ? <StatusLine model={model} /> : null}
      </div>
      {models.error ? (
        <ErrorPanel message={models.error.message} onRetry={models.reload} />
      ) : models.status === "loading" ? (
        <Loading label="Checking model availability…" />
      ) : model === null || !model.ready ? (
        <NoModel />
      ) : (
        <>
          <Composer
            disabled={cloud && !cloudConfirmed}
            initialText=""
            prefill={draft}
            onSend={send}
            autoFocus
            footer={
              cloud ? (
                <CloudConsent
                  checked={cloudConfirmed}
                  onChange={setCloudConfirmed}
                />
              ) : null
            }
          />
          <ul className="suggestions" aria-label="Suggested questions">
            {SUGGESTIONS.map((text) => (
              <li key={text}>
                <button
                  type="button"
                  className="suggestion"
                  onClick={() =>
                    setDraft((d) => ({ text, nonce: d.nonce + 1 }))
                  }
                >
                  {text}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
