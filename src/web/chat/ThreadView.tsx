import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ModelsResponseSchema } from "../../shared/api.js";
import type { PendingDto, ThreadDetailDto } from "../../shared/chat-api.js";
import { modelRefFor } from "../../shared/model-ref.js";
import { ApiError, useJson } from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { useQuery } from "../navigation.js";
import { ProposalList } from "../review/ProposalList.js";
import { Composer } from "./Composer.js";
import { InteractionCard } from "./InteractionCard.js";
import { MessageItem } from "./MessageItem.js";
import { ThreadActions } from "./ThreadActions.js";
import {
  messageText,
  messageThinking,
  messageTools,
  type ThreadState,
} from "./threadController.js";
import { useThread } from "./useThread.js";

function ThreadHeader({
  thread,
  onChanged,
}: {
  thread: ThreadDetailDto["thread"];
  onChanged: () => void;
}) {
  const { data } = useJson("/api/models", ModelsResponseSchema);
  const profile = data?.profiles.find(
    (p) => p.id === thread.profileId && thread.modelRef === modelRefFor(p),
  );
  const tokens = thread.usage.generatedTokens;
  const coverage =
    thread.usage.costCoverage ??
    (Number(thread.cost) > 0 ? "partial" : "unpriced");
  const cost =
    coverage === "priced"
      ? `$${thread.cost}`
      : coverage === "partial"
        ? `Known cost $${thread.cost} (partially priced)`
        : null;
  return (
    <header className="thread-header">
      <div className="thread-heading">
        <h2>{thread.title}</h2>
        <details className="model-info">
          <summary>
            <span className="model-name">
              {profile?.name ?? thread.modelRef.replace(/^[^/]+\//, "")}
            </span>
            {profile && (
              <span className="profile-mode">
                {profile.mode === "local" ? "Local" : "Cloud"}
              </span>
            )}
          </summary>
          <div className="model-panel">
            {profile?.modelId ?? thread.modelRef}
            <div>
              {tokens.toLocaleString("en-US")} generated tokens
              {cost && ` · ${cost}`}
            </div>
            {profile && (
              <div>Max tokens {profile.maxTokens.toLocaleString("en-US")}</div>
            )}
            <a href="/maintenance#model-profiles">Model settings</a>
          </div>
        </details>
      </div>
      <ThreadActions thread={thread} onChanged={onChanged} />
    </header>
  );
}

/** Announces turn progress once, instead of every streamed delta. */
function TurnAnnouncer({
  running,
  pending,
  expiredRequestId,
}: {
  running: boolean;
  pending: PendingDto | null;
  expiredRequestId: string | null;
}) {
  const [said, setSaid] = useState("");
  const wasRunning = useRef(running);
  const lastExpired = useRef<string | null>(null);
  const lastAnnounced = useRef<string | null>(null);
  const { requestId, kind, text, tool, expiresAt } = pending ?? {};
  useEffect(() => {
    const previouslyRunning = wasRunning.current;
    wasRunning.current = running;
    if (requestId && expiresAt) {
      const remaining = Math.max(0, Date.parse(expiresAt) - Date.now());
      const expire = () => {
        lastExpired.current = requestId;
        setSaid("Request expired.");
      };
      if (remaining <= 0) {
        expire();
        return;
      }
      if (lastAnnounced.current !== requestId) {
        lastAnnounced.current = requestId;
        setSaid(
          `${kind === "approval" ? "Approval needed" : "Answer needed"}. ${tool ?? ""} ${text} Expires in ${Math.ceil(remaining / 1000)} seconds.`,
        );
      }
      const timer = setTimeout(expire, remaining);
      return () => clearTimeout(timer);
    }
    if (expiredRequestId && expiredRequestId !== lastExpired.current) {
      lastExpired.current = expiredRequestId;
      setSaid("Request expired.");
    } else if (running && (!previouslyRunning || !expiredRequestId))
      setSaid("The agent is replying.");
    else if (previouslyRunning && !running)
      setSaid("The agent finished replying.");
  }, [running, requestId, expiresAt, kind, text, tool, expiredRequestId]);
  return (
    <p className="sr-only" role="status">
      {said}
    </p>
  );
}

// Runs are scoped to a single turn. Older databases only have timestamps.
function MessageList({
  state,
  detail,
  reload,
  recover,
}: {
  state: ThreadState;
  detail: ThreadDetailDto;
  reload: () => void;
  recover: ((text: string, retry: boolean) => void) | undefined;
}) {
  const replies = detail.messages
    .filter((m) => m.role === "assistant")
    .reverse();
  const groups = new Map<string | undefined, ThreadDetailDto["runs"]>();
  for (const run of detail.runs) {
    if (!run.proposals.length) continue;
    const time = Date.parse(run.createdAt);
    const index = replies.findIndex((m) => Date.parse(m.createdAt) <= time);
    const owner = replies[index];
    const previous = replies[index + 1];
    // A millisecond tie cannot establish which reply owns the proposal.
    const id =
      owner &&
      previous &&
      (Date.parse(previous.createdAt) === Date.parse(owner.createdAt) ||
        Date.parse(owner.createdAt) === time)
        ? undefined
        : owner?.id;
    const group = groups.get(id) ?? [];
    group.push(run);
    groups.set(id, group);
  }
  const cards = (id?: string) =>
    groups
      .get(id)
      ?.map((run) => (
        <ProposalList key={run.id} run={run} onChanged={reload} compact />
      ));
  return (
    <div className="message-list">
      {detail.messages.map((m, i) => {
        const prompt = detail.messages[i - 1];
        return (
          <MessageItem
            key={m.id}
            message={m}
            text={messageText(state, m)}
            thinking={messageThinking(state, m)}
            tools={messageTools(state, m)}
            prompt={prompt?.role === "user" ? prompt : undefined}
            recover={recover}
          >
            {cards(m.id)}
          </MessageItem>
        );
      })}
      {cards()}
    </div>
  );
}

function useHistory(ready: boolean) {
  const viewport = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  function latest() {
    follow.current = true;
    const el = viewport.current;
    if (el) el.scrollTop = el.scrollHeight;
    setAway(false);
  }
  const onScroll = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 48;
    setAway(!follow.current);
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!ready || !el) return;
    const sync = () => {
      if (follow.current) el.scrollTop = el.scrollHeight;
    };
    sync();
    // Expanding old activity should not yank the reader to the bottom.
    const readDetails = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("summary")) {
        follow.current = false;
        requestAnimationFrame(onScroll);
      }
    };
    el.addEventListener("click", readDetails);
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      observer.disconnect();
      el.removeEventListener("click", readDetails);
    };
  }, [ready, onScroll]);
  return { viewport, latest, away, onScroll };
}

function useStop(cancel: () => Promise<unknown>) {
  const [stopError, setStopError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    if (stopping) return;
    setStopping(true);
    setStopError(null);
    cancel()
      .catch((err: unknown) =>
        setStopError(
          err instanceof ApiError ? err.message : "Could not stop the turn.",
        ),
      )
      .finally(() => setStopping(false));
  };
  return { stop, stopError, stopping };
}

function Notices({
  stopError,
  error,
  limited,
}: {
  stopError: string | null;
  error: string | null;
  limited: boolean;
}) {
  return (
    <>
      {stopError !== null ? (
        <p className="error-text" role="alert">
          {stopError}
        </p>
      ) : null}
      {error !== null ? <ErrorPanel message={error} /> : null}
      {limited ? (
        <p className="error-text" role="alert">
          This conversation reached its usage limit. Start a new conversation to
          continue.
        </p>
      ) : null}
    </>
  );
}

export function ThreadView({
  threadId,
  onThreadChanged,
}: {
  threadId: string;
  onThreadChanged: () => void;
}) {
  const { state, send, cancel, answer, reload } = useThread(threadId);
  const query = useQuery();
  const history = useHistory(state.detail !== null);
  const [recovery, setRecovery] = useState<{
    text: string;
    retry: boolean;
    nonce: number;
  }>();
  const { stop, stopError, stopping } = useStop(cancel);
  const title = state.detail?.thread.title;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the title is the trigger
  useEffect(() => {
    if (title !== undefined) onThreadChanged();
  }, [title]);
  if (state.detail === null) {
    return state.error !== null ? (
      <ErrorPanel message={state.error} />
    ) : (
      <Loading label="Loading conversation" />
    );
  }
  const { thread } = state.detail;
  const running = thread.status === "running" || thread.status === "waiting";
  const limited = thread.status === "limit_reached";
  const pending = state.pending;
  return (
    <section className="thread-view">
      <ThreadHeader
        thread={thread}
        onChanged={() => {
          void reload();
          onThreadChanged();
        }}
      />
      <TurnAnnouncer
        running={running}
        pending={pending}
        expiredRequestId={state.expiredRequestId}
      />
      <section
        className="history"
        aria-label="Conversation history"
        ref={history.viewport}
        onScroll={history.onScroll}
      >
        <div>
          <MessageList
            state={state}
            detail={state.detail}
            reload={reload}
            recover={
              running || limited
                ? undefined
                : (text, retry) => {
                    setRecovery((prev) => ({
                      text,
                      retry,
                      nonce: (prev?.nonce ?? 0) + 1,
                    }));
                  }
            }
          />
          {pending !== null ? (
            <InteractionCard
              key={pending.requestId}
              pending={pending}
              onAnswer={(reply) => answer(pending.requestId, reply)}
            />
          ) : null}
          <Notices
            stopError={stopError}
            error={state.error}
            limited={limited}
          />
        </div>
      </section>
      <div className="composer-dock">
        <Composer
          onLatest={history.away ? history.latest : undefined}
          key={threadId}
          disabled={running || limited}
          initialText={query.get("prefill") ?? ""}
          placeholder={
            pending
              ? "The agent is waiting for your answer…"
              : running
                ? "The agent is replying…"
                : "Ask a follow-up…"
          }
          recovery={recovery}
          onSend={async (message) => {
            await send(message);
            history.latest();
          }}
          onStop={running ? stop : undefined}
          footer={
            pending && (
              <button
                type="button"
                onClick={() =>
                  document.getElementById("pending-request")?.focus()
                }
              >
                Go to pending request
              </button>
            )
          }
          stopping={stopping}
        />
      </div>
    </section>
  );
}
