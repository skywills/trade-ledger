import { type ReactNode, useEffect, useRef, useState } from "react";
import type { AttachmentDto } from "../../shared/chat-api.js";
import { ApiError, PreviewResponseSchema, requestMultipart } from "../api.js";
import { PaperclipIcon, SendIcon, StopIcon, XIcon } from "./icons.js";
import "./composer.css";

interface Staged extends AttachmentDto {
  executions: number;
  cashTransactions: number;
  quarantined: number;
}

async function previewCsvs(csvs: File[]): Promise<Staged[]> {
  const form = new FormData();
  for (const file of csvs) form.append("file", file, file.name);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = await requestMultipart(
    `/api/imports/preview?timezone=${encodeURIComponent(timezone)}`,
    PreviewResponseSchema,
    form,
  );
  return result.previews.map((p, i) => ({
    previewId: p.id,
    filename: csvs[i]?.name ?? p.id,
    executions: p.counts.executions,
    cashTransactions: p.counts.cashTransactions,
    quarantined: p.counts.quarantined,
  }));
}

const QUARANTINE_HELP =
  "Quarantined rows could not be read as trades. They are set aside and not imported.";

export function AttachmentChips({
  staged,
  onRemove,
}: {
  staged: Staged[];
  onRemove: (previewId: string) => void;
}) {
  if (staged.length === 0) return null;
  return (
    <>
      <ul className="attachment-chips">
        {staged.map((a) => (
          <li key={a.previewId} data-testid="attachment-chip">
            <span>
              {a.filename} · {a.executions} executions
              {a.cashTransactions > 0
                ? ` · ${a.cashTransactions} cash evidence rows`
                : ""}
              {a.quarantined > 0 ? (
                <>
                  {" · "}
                  <span className="attachment-term" title={QUARANTINE_HELP}>
                    {a.quarantined} quarantined
                  </span>
                </>
              ) : null}
            </span>
            <button
              type="button"
              className="chip-remove"
              aria-label={`Remove ${a.filename}`}
              onClick={() => onRemove(a.previewId)}
            >
              <XIcon />
            </button>
          </li>
        ))}
      </ul>
      {staged.some((a) => a.quarantined > 0) ? (
        <p className="attachment-help" data-testid="quarantine-help">
          {QUARANTINE_HELP} Open Imports to see which rows and why.
        </p>
      ) : null}
    </>
  );
}

export interface DraftMessage {
  clientMessageId: string;
  text: string;
  attachments: AttachmentDto[];
}

export function Composer({
  disabled,
  initialText,
  onSend,
  placeholder = "Ask about your trades, P&L or imports…",
  autoFocus = false,
  footer,
  prefill,
  recovery,
  onLatest,
  onStop,
  stopping = false,
}: {
  disabled: boolean;
  onStop?: (() => void) | undefined;
  stopping?: boolean;
  initialText: string;
  onSend: (message: DraftMessage) => Promise<void>;
  placeholder?: string;
  autoFocus?: boolean;
  footer?: ReactNode;
  recovery?: { text: string; retry: boolean; nonce: number } | undefined;
  onLatest?: (() => void) | undefined;
  /** Replaces the text (keeping attachments) whenever `nonce` changes. */
  prefill?: { text: string; nonce: number };
}) {
  const [text, setText] = useState(initialText);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const pending = useRef<DraftMessage | null>(null);
  const sendingRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const prefillNonce = prefill?.nonce ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the nonce is the trigger
  useEffect(() => {
    if (prefill === undefined || prefillNonce === 0) return;
    setText(prefill.text);
    textArea.current?.focus();
  }, [prefillNonce]);

  const recovered = useRef(0);
  useEffect(() => {
    if (!recovery || recovery.nonce === recovered.current) return;
    recovered.current = recovery.nonce;
    textArea.current?.focus();
    if (
      sending ||
      uploading ||
      staged.length ||
      (text && text !== recovery.text)
    ) {
      setError("Finish or clear your current draft and attachments first.");
      return;
    }
    setError(null);
    setText(recovery.text);
    if (recovery.retry) void submit(recovery.text);
  });

  async function upload(files: FileList | null) {
    const csvs = Array.from(files ?? []).filter((f) =>
      f.name.toLowerCase().endsWith(".csv"),
    );
    if (csvs.length === 0 || disabled || uploading || sending) return;
    setUploading(true);
    setError(null);
    try {
      const added = await previewCsvs(csvs);
      setStaged((s) => [...s, ...added].slice(0, 20));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  async function submit(value = text) {
    const trimmed = value.trim();
    if (trimmed === "" || disabled || uploading || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      // A failed request may already have been accepted. Retry the same
      // payload with its original key until the server acknowledges it.
      const attachments = staged.map(({ previewId, filename }) => ({
        previewId,
        filename,
      }));
      if (
        pending.current?.text !== trimmed ||
        JSON.stringify(pending.current.attachments) !==
          JSON.stringify(attachments)
      ) {
        pending.current = {
          clientMessageId: crypto.randomUUID(),
          text: trimmed,
          attachments,
        };
      }
      await onSend(pending.current);
      pending.current = null;
      setError(null);
      setText("");
      setStaged([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Send failed.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void upload(e.dataTransfer.files);
      }}
    >
      <AttachmentChips
        staged={staged}
        onRemove={(id) => setStaged((s) => s.filter((x) => x.previewId !== id))}
      />
      {error !== null ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <div className="composer-box">
        <textarea
          ref={textArea}
          data-testid="composer-input"
          aria-label="Message"
          placeholder={placeholder}
          readOnly={sending}
          value={text}
          maxLength={8000}
          rows={1}
          // biome-ignore lint/a11y/noAutofocus: the agent home's single purpose is this input
          autoFocus={autoFocus}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <div className="composer-actions">
          <button
            type="button"
            className="icon-button"
            data-testid="composer-attach"
            aria-label="Attach CSV"
            title="Attach IBKR Flex CSV"
            disabled={uploading || disabled || sending}
            onClick={() => fileInput.current?.click()}
          >
            <PaperclipIcon />
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            multiple
            hidden
            aria-label="CSV files"
            onChange={(e) => void upload(e.target.files)}
          />
          {onLatest ? (
            <button
              type="button"
              className="jump-latest"
              aria-label="Jump to latest"
              onClick={onLatest}
            >
              ↓ Latest
            </button>
          ) : (
            <span className="composer-hint">
              {uploading
                ? "Uploading…"
                : "Enter to send · Shift+Enter for a new line"}
            </span>
          )}
          {onStop !== undefined ? (
            <button
              type="button"
              className="secondary stop-button"
              data-testid="stop-turn"
              disabled={stopping}
              onClick={onStop}
            >
              <StopIcon />
              {stopping ? "Stopping…" : "Stop"}
            </button>
          ) : (
            <button
              type="submit"
              className="send-button"
              data-testid="composer-send"
              disabled={disabled || uploading || sending || text.trim() === ""}
            >
              <SendIcon />
              Send
            </button>
          )}
        </div>
      </div>
      {footer}
    </form>
  );
}
