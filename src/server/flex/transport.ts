import { isAllowedFlexUrl } from "./endpoints.js";

export interface FlexTransportRequest {
  /** Carries the token in its query string: never log or rethrow it. */
  readonly url: string;
  readonly timeoutMs: number;
  /** The transport must stop reading and fail once the body exceeds this. */
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

export interface FlexTransportResponse {
  readonly status: number;
  readonly body: Uint8Array;
}

export type FlexTransportFailure = "timeout" | "too_large" | "network";

/** A transport failure that names its class and carries nothing else. */
export class FlexTransportError extends Error {
  constructor(readonly reason: FlexTransportFailure) {
    super(`Flex transport failure: ${reason}`);
    this.name = "FlexTransportError";
  }
}

/** The single seam through which the Flex client reaches the network. */
export type FlexTransport = (
  request: FlexTransportRequest,
) => Promise<FlexTransportResponse>;

const USER_AGENT = "flex-csv-client/1.0";

async function readBounded(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new FlexTransportError("too_large");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * The production transport over Node's built-in `fetch`. Redirects are refused
 * so the token can never follow one to another host, the URL is re-checked
 * against the allowlist, and every failure is reduced to a class name so no
 * URL-bearing error text can escape.
 */
export function createFetchTransport(
  fetchImpl: typeof fetch = fetch,
): FlexTransport {
  return async (request) => {
    if (!isAllowedFlexUrl(request.url)) throw new FlexTransportError("network");
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const signal =
      request.signal === undefined
        ? timeout
        : AbortSignal.any([request.signal, timeout]);
    try {
      const response = await fetchImpl(request.url, {
        method: "GET",
        redirect: "error",
        signal,
        headers: {
          accept: "text/plain, text/csv, */*",
          "user-agent": USER_AGENT,
        },
      });
      const body = await readBounded(response, request.maxBytes);
      return { status: response.status, body };
    } catch (error) {
      if (error instanceof FlexTransportError) throw error;
      throw new FlexTransportError(timeout.aborted ? "timeout" : "network");
    }
  };
}
