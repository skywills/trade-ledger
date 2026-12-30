import {
  buildFlexUrl,
  FLEX_QUERY_ID_PATTERN,
  FLEX_REFERENCE_PATTERN,
  FLEX_TOKEN_PATTERN,
  type FlexOperation,
  isAllowedFlexUrl,
  redactFlexSecrets,
} from "./endpoints.js";
import { FlexError, ibkrError, ruleForIbkrCode } from "./errors.js";
import {
  type FlexTransport,
  FlexTransportError,
  type FlexTransportResponse,
} from "./transport.js";

export type FlexFetchPhase = "requesting" | "waiting" | "downloading";

export interface FlexFetchRequest {
  readonly token: string;
  readonly queryId: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (phase: FlexFetchPhase) => void;
}

export interface FlexStatement {
  /** The exact bytes IBKR returned; hashing and parsing happen downstream. */
  readonly bytes: Uint8Array;
  readonly referenceCode: string;
}

export interface FlexClientOptions {
  readonly transport: FlexTransport;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Monotonic-enough clock in milliseconds, used only for the budget. */
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
  /** Budget for the whole request-then-poll exchange. */
  readonly totalTimeoutMs?: number;
  readonly maxStatementBytes?: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_MAX_STATEMENT_BYTES = 20 * 1024 * 1024;
const ENVELOPE_MAX_BYTES = 64 * 1024;
/**
 * IBKR allows 1 request per second and 10 per minute per token. Polling starts
 * at 2s and doubles to a 30s ceiling, so the busiest minute of one fetch holds
 * six requests (0s, 2s, 6s, 14s, 30s, 60s).
 */
const POLL_INITIAL_DELAY_MS = 2_000;
const POLL_MAX_DELAY_MS = 30_000;
const SEND_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000];
const IBKR_MESSAGE_LIMIT = 200;

interface Context {
  readonly request: FlexFetchRequest;
  readonly transport: FlexTransport;
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly now: () => number;
  readonly requestTimeoutMs: number;
  readonly maxStatementBytes: number;
  readonly deadline: number;
}

type Envelope =
  | { readonly status: "success"; readonly referenceCode: string }
  | {
      readonly status: "error";
      readonly code: number;
      readonly error: FlexError;
    };

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Settles as soon as the caller aborts, even if the transport ignores the
 * signal, so cancelling a fetch or closing the app can never hang on it.
 */
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
    if (signal.aborted) onAbort();
  });
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new FlexError("cancelled", "The Flex fetch was cancelled.");
  }
}

function transportFailure(error: unknown): FlexError {
  const reason = error instanceof FlexTransportError ? error.reason : "network";
  if (reason === "timeout") {
    return new FlexError(
      "timeout",
      "IBKR Flex Web Service did not answer in time. Try again later.",
    );
  }
  if (reason === "too_large") return tooLarge();
  return new FlexError(
    "network",
    "Could not reach IBKR Flex Web Service. Check the network connection and try again.",
  );
}

function tooLarge(): FlexError {
  return new FlexError(
    "too_large",
    "The Flex statement is larger than the configured import limit. Shorten the query period or raise UPLOAD_LIMIT_BYTES.",
  );
}

function unexpected(operation: FlexOperation): FlexError {
  return new FlexError(
    "protocol",
    `IBKR Flex Web Service returned an unexpected ${operation} response.`,
  );
}

async function call(
  context: Context,
  operation: FlexOperation,
  q: string,
  maxBytes: number,
): Promise<FlexTransportResponse> {
  const { request } = context;
  assertNotCancelled(request.signal);
  const url = buildFlexUrl(operation, request.token, q);
  if (!isAllowedFlexUrl(url)) throw unexpected(operation);
  let response: FlexTransportResponse;
  try {
    response = await untilAborted(
      context.transport({
        url,
        timeoutMs: context.requestTimeoutMs,
        maxBytes,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      }),
      request.signal,
    );
  } catch (error) {
    assertNotCancelled(request.signal);
    // The original error may quote the URL; only its class is kept.
    throw transportFailure(error);
  }
  if (response.status < 200 || response.status > 299) {
    throw new FlexError(
      "network",
      `IBKR Flex Web Service answered HTTP ${response.status}. Try again later.`,
    );
  }
  if (response.body.byteLength > maxBytes) throw tooLarge();
  return response;
}

function element(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match?.[1]?.trim() ?? null;
}

function safeIbkrMessage(raw: string | null, token: string): string {
  const printable = [...(raw ?? "")]
    .map((char) => (char.charCodeAt(0) < 32 ? " " : char))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, IBKR_MESSAGE_LIMIT);
  return redactFlexSecrets(printable, token);
}

/** Parses the `<FlexStatementResponse>` envelope; null when it is not one. */
function parseEnvelope(xml: string, token: string): Envelope | null {
  if (!xml.includes("<FlexStatementResponse")) return null;
  const status = element(xml, "Status");
  if (status === null) return null;
  if (status === "Success") {
    const referenceCode = element(xml, "ReferenceCode");
    if (referenceCode === null || !FLEX_REFERENCE_PATTERN.test(referenceCode))
      return null;
    return { status: "success", referenceCode };
  }
  const code = Number(element(xml, "ErrorCode"));
  if (!Number.isSafeInteger(code)) return null;
  const message = safeIbkrMessage(element(xml, "ErrorMessage"), token);
  return { status: "error", code, error: ibkrError(code, message) };
}

function decode(bytes: Uint8Array, limit = bytes.byteLength): string {
  return new TextDecoder("utf-8", { fatal: false, ignoreBOM: false })
    .decode(bytes.subarray(0, limit))
    .trim();
}

async function pause(context: Context, ms: number): Promise<boolean> {
  if (context.now() + ms > context.deadline) return false;
  await context.sleep(ms, context.request.signal);
  assertNotCancelled(context.request.signal);
  return true;
}

/** SendRequest with a small bounded retry for IBKR's "try again shortly" codes. */
async function requestReference(context: Context): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await call(
      context,
      "SendRequest",
      context.request.queryId,
      ENVELOPE_MAX_BYTES,
    );
    const envelope = parseEnvelope(
      decode(response.body),
      context.request.token,
    );
    if (envelope === null) throw unexpected("SendRequest");
    if (envelope.status === "success") return envelope.referenceCode;
    const delay = SEND_RETRY_DELAYS_MS[attempt];
    const retry =
      ruleForIbkrCode(envelope.code).transient &&
      delay !== undefined &&
      (await pause(context, delay));
    if (!retry) throw envelope.error;
  }
}

type Poll =
  | { readonly done: true; readonly bytes: Uint8Array }
  | { readonly done: false; readonly pending: FlexError };

function classifyStatement(body: Uint8Array, token: string): Poll {
  const head = decode(body, 2048);
  if (head === "") throw unexpected("GetStatement");
  if (!head.startsWith("<")) return { done: true, bytes: body };
  if (/<FlexQueryResponse|<FlexStatements/.test(head)) {
    throw new FlexError(
      "format",
      "IBKR returned an XML statement, but this journal reads CSV only. In Client Portal, edit the Flex query, set its Format to CSV, save it, then fetch again.",
    );
  }
  const envelope = parseEnvelope(decode(body, ENVELOPE_MAX_BYTES), token);
  if (envelope === null || envelope.status === "success") {
    throw unexpected("GetStatement");
  }
  if (!ruleForIbkrCode(envelope.code).transient) throw envelope.error;
  return { done: false, pending: envelope.error };
}

function pollingTimedOut(last: FlexError): FlexError {
  if (last.kind === "rate_limited") return last;
  return new FlexError(
    "timeout",
    `IBKR did not finish generating the statement in time. Last answer: ${last.message}`,
    last.ibkrCode ?? undefined,
  );
}

async function retrieveStatement(
  context: Context,
  referenceCode: string,
): Promise<Uint8Array> {
  let delay = POLL_INITIAL_DELAY_MS;
  let last = new FlexError("timeout", "No statement was generated in time.");
  while (await pause(context, delay)) {
    context.request.onProgress?.("downloading");
    const response = await call(
      context,
      "GetStatement",
      referenceCode,
      context.maxStatementBytes,
    );
    const poll = classifyStatement(response.body, context.request.token);
    if (poll.done) return poll.bytes;
    last = poll.pending;
    context.request.onProgress?.("waiting");
    delay = Math.min(delay * 2, POLL_MAX_DELAY_MS);
  }
  throw pollingTimedOut(last);
}

function assertCredentials(request: FlexFetchRequest): void {
  if (!FLEX_TOKEN_PATTERN.test(request.token)) {
    throw new FlexError("config", "The stored Flex token is not valid.");
  }
  if (!FLEX_QUERY_ID_PATTERN.test(request.queryId)) {
    throw new FlexError("config", "The Flex query ID must be a number.");
  }
}

/**
 * Runs one Flex Web Service exchange: SendRequest, then GetStatement polled
 * with bounded backoff until the statement is ready. Resolves with the CSV
 * bytes; every rejection is a token-free {@link FlexError}.
 */
export async function fetchFlexStatement(
  request: FlexFetchRequest,
  options: FlexClientOptions,
): Promise<FlexStatement> {
  assertCredentials(request);
  const now = options.now ?? Date.now;
  const context: Context = {
    request,
    transport: options.transport,
    sleep: options.sleep ?? defaultSleep,
    now,
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    maxStatementBytes: options.maxStatementBytes ?? DEFAULT_MAX_STATEMENT_BYTES,
    deadline: now() + (options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS),
  };
  request.onProgress?.("requesting");
  const referenceCode = await requestReference(context);
  request.onProgress?.("waiting");
  const bytes = await retrieveStatement(context, referenceCode);
  return { bytes, referenceCode };
}
