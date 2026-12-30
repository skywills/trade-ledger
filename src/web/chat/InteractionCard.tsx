import { useEffect, useRef, useState } from "react";
import type { PendingDto } from "../../shared/chat-api.js";
import { ApiError } from "../api.js";
import { ShieldIcon } from "./icons.js";
import "./interaction-card.css";

type Reply = { decision: "allow" | "deny" } | { text: string };

function secondsLeft(expiresAt: string): number | null {
  const at = Date.parse(expiresAt);
  return Number.isNaN(at)
    ? null
    : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** Remaining time before nax-agent auto-denies; null when the timestamp is unusable. */
function useCountdown(expiresAt: string): number | null {
  const [left, setLeft] = useState(() => secondsLeft(expiresAt));
  useEffect(() => {
    const timer = setInterval(() => setLeft(secondsLeft(expiresAt)), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return left;
}

function formatLeft(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}

function useAnswer(onAnswer: (reply: Reply) => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (reply: Reply) => {
    setBusy(true);
    setError(null);
    try {
      await onAnswer(reply);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not send your answer.",
      );
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/**
 * A request that shows what it will write (a drafted review) arrives as a
 * headline followed by the full text; a short request is one line.
 */
export function splitApprovalText(text: string): {
  headline: string;
  body: string | null;
} {
  const at = text.indexOf("\n");
  if (at === -1) return { headline: text, body: null };
  const body = text.slice(at + 1);
  return { headline: text.slice(0, at), body: body.trim() ? body : null };
}

function Preview({ body, approval }: { body: string; approval: boolean }) {
  const preview = (
    <section
      className="interaction-preview"
      aria-label={approval ? "Full text that will be saved" : "Details"}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard reachable
      tabIndex={0}
    >
      {body}
    </section>
  );
  return (
    <>
      {preview}
      {approval ? (
        <p className="interaction-note">
          This is the full text. Nothing is saved unless you choose Allow.
        </p>
      ) : null}
    </>
  );
}

function Expiry({ left }: { left: number | null }) {
  if (left === null) return null;
  return (
    <p className="interaction-expiry">
      {left > 0
        ? `Expires in ${formatLeft(left)} (then it is denied)`
        : "Expired"}
    </p>
  );
}

export function InteractionCard({
  pending,
  onAnswer,
}: {
  pending: PendingDto;
  onAnswer: (reply: Reply) => Promise<unknown>;
}) {
  const [text, setText] = useState("");
  const left = useCountdown(pending.expiresAt);
  const { busy, error, run } = useAnswer(onAnswer);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    const typing =
      active instanceof HTMLTextAreaElement ||
      active instanceof HTMLInputElement;
    if (!typing) card.current?.focus();
  }, []);
  const approval = pending.kind === "approval";
  const { headline, body } = splitApprovalText(pending.text);
  return (
    <section
      id="pending-request"
      ref={card}
      tabIndex={-1}
      className="interaction-card"
      data-testid={approval ? "approval-card" : "question-card"}
      aria-labelledby="interaction-title"
    >
      <p id="interaction-title" className="interaction-title">
        <ShieldIcon />
        {approval ? "Approval needed" : "The agent has a question"}
        {approval && pending.tool !== null ? (
          <code className="interaction-tool">{pending.tool}</code>
        ) : null}
      </p>
      <p className="interaction-text">{headline}</p>
      {body !== null ? <Preview body={body} approval={approval} /> : null}
      <Expiry left={left} />
      {error !== null ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      {approval ? (
        <div className="actions">
          <button
            type="button"
            className="primary"
            data-testid="approval-allow"
            disabled={busy || left === 0}
            onClick={() => void run({ decision: "allow" })}
          >
            Allow
          </button>
          <button
            type="button"
            className="secondary"
            data-testid="approval-deny"
            disabled={busy || left === 0}
            onClick={() => void run({ decision: "deny" })}
          >
            Deny
          </button>
        </div>
      ) : (
        <form
          className="actions"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && left !== 0 && text.trim() !== "") void run({ text });
          }}
        >
          <input
            aria-label="Your answer"
            value={text}
            maxLength={4096}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="submit"
            disabled={busy || left === 0 || text.trim() === ""}
          >
            Answer
          </button>
        </form>
      )}
    </section>
  );
}
