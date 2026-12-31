import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ChatThreadDto } from "../../shared/chat-api.js";
import { ThreadsEnvelope } from "../../shared/chat-api.js";
import { useJson } from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { Link } from "../navigation.js";
import { AgentHome } from "./AgentHome.js";
import { ListIcon, PlusIcon } from "./icons.js";
import { ThreadView } from "./ThreadView.js";

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "5 minutes ago" style label for the conversation list. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  if (Number.isNaN(seconds)) return "";
  const abs = Math.abs(seconds);
  if (abs < 60) return "just now";
  if (abs < 3600) return RELATIVE.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return RELATIVE.format(Math.round(seconds / 3600), "hour");
  return RELATIVE.format(Math.round(seconds / 86_400), "day");
}

function ThreadLinks({
  items,
  threadId,
}: {
  items: ChatThreadDto[];
  threadId: string | undefined;
}) {
  if (items.length === 0) {
    return <p className="muted thread-empty">No conversations yet.</p>;
  }
  return (
    <ul>
      {items.map((t) => (
        <li key={t.id}>
          <Link
            to={`/chat/${t.id}`}
            aria-current={t.id === threadId ? "page" : undefined}
          >
            <span className="thread-title">{t.title}</span>
            <span className="thread-meta">
              {t.status === "waiting"
                ? "Needs your answer · "
                : t.status === "running"
                  ? "Replying… · "
                  : ""}
              {relativeTime(t.updatedAt)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const NARROW = "(max-width: 768px)";

function Sidebar({
  threadId,
  children,
  total,
}: {
  threadId: string | undefined;
  children: ReactNode;
  total: number | undefined;
}) {
  // Phones start with the list folded so the conversation comes first.
  const drawer = useRef<HTMLDetailsElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: navigation closes the mobile drawer
  useEffect(() => {
    if (drawer.current && window.matchMedia(NARROW).matches)
      drawer.current.open = false;
  }, [threadId]);
  const [open] = useState(
    () => typeof window === "undefined" || !window.matchMedia?.(NARROW).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(NARROW);
    const resize = () => {
      if (drawer.current) drawer.current.open = !media.matches;
    };
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  return (
    <aside
      className="thread-list"
      data-testid="thread-list"
      aria-label="Conversations"
    >
      <Link
        to="/chat"
        className="new-thread"
        aria-label="New conversation"
        data-testid="new-thread"
      >
        <PlusIcon />
        <span>New conversation</span>
      </Link>
      <details ref={drawer} className="thread-drawer" open={open}>
        <summary>
          <ListIcon />
          Conversations{" "}
          {total !== undefined && <span className="muted">({total})</span>}
        </summary>
        <div className="drawer-content">{children}</div>
      </details>
    </aside>
  );
}

/** Agent-first landing: the home composer, or one conversation, beside the list. */
export function ChatPage({ threadId }: { threadId: string | undefined }) {
  useEffect(() => {
    function closeMenus(event: PointerEvent | KeyboardEvent) {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      for (const menu of document.querySelectorAll<HTMLDetailsElement>(
        ".thread-actions[open],.model-info[open],.thread-drawer[open]",
      )) {
        if (
          menu.classList.contains("thread-drawer") &&
          !window.matchMedia(NARROW).matches
        )
          continue;
        if (
          event instanceof PointerEvent &&
          event.target instanceof Node &&
          menu.contains(event.target)
        )
          continue;
        menu.open = false;
        if (event instanceof KeyboardEvent)
          menu.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", closeMenus);
    document.addEventListener("keydown", closeMenus);
    return () => {
      document.removeEventListener("pointerdown", closeMenus);
      document.removeEventListener("keydown", closeMenus);
    };
  }, []);
  const [page, setPage] = useState(1);
  const threads = useJson(
    `/api/chat/threads?pageSize=100&page=${page}`,
    ThreadsEnvelope,
  );
  const list = threads.data;
  return (
    <section className="chat-page" data-testid="chat-page">
      <Sidebar threadId={threadId} total={list?.total}>
        {threads.error ? (
          <ErrorPanel
            message={threads.error.message}
            onRetry={threads.reload}
          />
        ) : threads.status === "loading" && list?.page !== page ? (
          <Loading label="Loading conversations…" />
        ) : (
          list && (
            <>
              <ThreadLinks items={list.items} threadId={threadId} />
              {page > 1 && (
                <button type="button" onClick={() => setPage(page - 1)}>
                  Newer conversations
                </button>
              )}
              {page * list.pageSize < list.total && (
                <button type="button" onClick={() => setPage(page + 1)}>
                  Older conversations
                </button>
              )}
            </>
          )
        )}
      </Sidebar>
      <div className="chat-main">
        {threadId === undefined ? (
          <AgentHome
            onStarted={() => {
              setPage(1);
              threads.reload();
            }}
          />
        ) : (
          <ThreadView
            key={threadId}
            threadId={threadId}
            onThreadChanged={threads.reload}
          />
        )}
      </div>
    </section>
  );
}
