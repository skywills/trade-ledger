import { describe, expect, it } from "vitest";
import {
  type FlexClientOptions,
  fetchFlexStatement,
} from "../../src/server/flex/client.js";
import {
  buildFlexUrl,
  FLEX_ALLOWED_HOSTS,
  redactFlexSecrets,
} from "../../src/server/flex/endpoints.js";
import { FlexError } from "../../src/server/flex/errors.js";
import {
  type FlexTransport,
  FlexTransportError,
  type FlexTransportRequest,
} from "../../src/server/flex/transport.js";

const TOKEN = "734918265019283746501928";
const QUERY_ID = "1099104";
const CSV = '"ClientAccountID","Symbol"\n"SIM-A","AXON"\n';
const encoder = new TextEncoder();

const ok = (reference = "9988776655") =>
  `<FlexStatementResponse timestamp="28 August, 2012 10:37 AM EDT"><Status>Success</Status><ReferenceCode>${reference}</ReferenceCode><url>https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement</url></FlexStatementResponse>`;
const fail = (code: number, message: string, status = "Fail") =>
  `<FlexStatementResponse timestamp="x"><Status>${status}</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>${message}</ErrorMessage></FlexStatementResponse>`;

type Reply = string | Error | { status: number; body: string };

interface Harness {
  readonly transport: FlexTransport;
  readonly requests: FlexTransportRequest[];
  readonly sleeps: number[];
  readonly options: FlexClientOptions;
}

function harness(
  replies: Reply[],
  overrides: Partial<FlexClientOptions> = {},
): Harness {
  const requests: FlexTransportRequest[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  const queue = [...replies];
  const transport: FlexTransport = async (request) => {
    requests.push(request);
    const reply = queue.shift();
    if (reply === undefined) throw new Error("Unexpected extra request");
    if (reply instanceof Error) throw reply;
    const { status, body } =
      typeof reply === "string" ? { status: 200, body: reply } : reply;
    return { status, body: encoder.encode(body) };
  };
  const options: FlexClientOptions = {
    transport,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    ...overrides,
  };
  return { transport, requests, sleeps, options };
}

async function failure(h: Harness): Promise<FlexError> {
  try {
    await fetchFlexStatement({ token: TOKEN, queryId: QUERY_ID }, h.options);
  } catch (error) {
    expect(error).toBeInstanceOf(FlexError);
    return error as FlexError;
  }
  throw new Error("Expected the fetch to fail");
}

function expectNoToken(error: FlexError): void {
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (value === null || value === undefined || seen.has(value)) return;
    if (typeof value === "string") {
      expect(value).not.toContain(TOKEN);
      return;
    }
    if (typeof value !== "object") return;
    seen.add(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      visit((value as Record<string, unknown>)[key]);
    }
  };
  visit(error);
  expect(String(error)).not.toContain(TOKEN);
  expect(JSON.stringify(error)).not.toContain(TOKEN);
}

describe("flex endpoints", () => {
  it("builds only allowlisted https URLs with the documented parameters", () => {
    const url = new URL(buildFlexUrl("SendRequest", TOKEN, QUERY_ID));
    expect(url.protocol).toBe("https:");
    expect(FLEX_ALLOWED_HOSTS).toContain(url.host);
    expect(url.pathname).toBe("/AccountManagement/FlexWebService/SendRequest");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      t: TOKEN,
      q: QUERY_ID,
      v: "3",
    });
  });

  it("redacts the token literal and any t= parameter", () => {
    expect(
      redactFlexSecrets(
        `GET https://h/SendRequest?t=${TOKEN}&q=1 failed (${TOKEN})`,
        TOKEN,
      ),
    ).toBe("GET https://h/SendRequest?t=[redacted]&q=1 failed ([redacted])");
    expect(redactFlexSecrets("x?q=1&t=abc123", undefined)).toBe(
      "x?q=1&t=[redacted]",
    );
  });
});

describe("fetchFlexStatement", () => {
  it("requests a statement, then retrieves it by reference code", async () => {
    const h = harness([ok(), CSV]);
    const result = await fetchFlexStatement(
      { token: TOKEN, queryId: QUERY_ID },
      h.options,
    );
    expect(new TextDecoder().decode(result.bytes)).toBe(CSV);
    expect(result.referenceCode).toBe("9988776655");
    expect(h.requests).toHaveLength(2);
    const [send, get] = h.requests.map((request) => new URL(request.url));
    expect(send?.pathname.endsWith("/SendRequest")).toBe(true);
    expect(send?.searchParams.get("q")).toBe(QUERY_ID);
    expect(get?.pathname.endsWith("/GetStatement")).toBe(true);
    expect(get?.searchParams.get("q")).toBe("9988776655");
    // The <url> element in the response is never followed.
    expect(get?.host).toBe(send?.host);
    for (const request of h.requests) {
      expect(FLEX_ALLOWED_HOSTS).toContain(new URL(request.url).host);
    }
  });

  it("polls with bounded, growing backoff while generation is in progress", async () => {
    const pending = fail(
      1019,
      "Statement generation in progress. Please try again shortly.",
      "Warn",
    );
    const phases: string[] = [];
    const h = harness([ok(), pending, pending, pending, pending, pending, CSV]);
    await fetchFlexStatement(
      {
        token: TOKEN,
        queryId: QUERY_ID,
        onProgress: (phase) => phases.push(phase),
      },
      h.options,
    );
    expect(h.requests).toHaveLength(7);
    expect(h.sleeps).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
    expect(phases).toContain("requesting");
    expect(phases).toContain("waiting");
    // IBKR allows 1 request/second and 10/minute per token.
    expect(Math.min(...h.sleeps)).toBeGreaterThanOrEqual(1000);
  });

  it("gives up with a timeout once the polling budget is spent", async () => {
    const pending = fail(1019, "Statement generation in progress.", "Warn");
    const h = harness([ok(), ...Array.from({ length: 20 }, () => pending)], {
      totalTimeoutMs: 60_000,
    });
    const error = await failure(h);
    expect(error.kind).toBe("timeout");
    expect(error.blocking).toBe(false);
    expect(h.requests.length).toBeLessThanOrEqual(10);
    expectNoToken(error);
  });

  it("retries a transient SendRequest failure a bounded number of times", async () => {
    const busy = fail(1009, "The server is under heavy load.");
    const h = harness([busy, ok(), CSV]);
    await fetchFlexStatement({ token: TOKEN, queryId: QUERY_ID }, h.options);
    expect(h.requests).toHaveLength(3);

    const exhausted = harness([busy, busy, busy, busy, busy]);
    const error = await failure(exhausted);
    expect(error.kind).toBe("unavailable");
    expect(error.ibkrCode).toBe(1009);
    expect(exhausted.requests).toHaveLength(3);
  });

  it.each([
    [1012, "Token has expired.", "auth", true],
    [1015, "Token is invalid.", "auth", true],
    [1011, "Service account is inactive.", "auth", true],
    [1013, "IP restriction.", "auth", true],
    [1025, "Too many failed attempts.", "auth", true],
    [1014, "Query is invalid.", "config", true],
    [1016, "Account in invalid.", "config", true],
    [1010, "Legacy Flex Queries are no longer supported.", "config", true],
    [1020, "Invalid request or unable to validate request.", "config", true],
    [1003, "Statement is not available.", "unavailable", false],
  ] as const)(
    "classifies IBKR error %i from SendRequest without retrying",
    async (code, message, kind, blocking) => {
      const h = harness([fail(code, message)]);
      const error = await failure(h);
      expect(error.kind).toBe(kind);
      expect(error.blocking).toBe(blocking);
      expect(error.ibkrCode).toBe(code);
      expect(error.message).toContain(String(code));
      expect(h.requests).toHaveLength(1);
      expectNoToken(error);
    },
  );

  it("reports a rate limit that outlasts the polling budget", async () => {
    const limited = fail(1018, "Too many requests have been made.");
    const h = harness([limited, limited, limited]);
    const error = await failure(h);
    expect(error.kind).toBe("rate_limited");
    expect(error.blocking).toBe(false);
  });

  it("fails on a fatal GetStatement error", async () => {
    const h = harness([ok(), fail(1017, "Reference code is invalid.")]);
    const error = await failure(h);
    expect(error.kind).toBe("config");
    expect(error.ibkrCode).toBe(1017);
  });

  it("rejects an XML statement and asks for the CSV format", async () => {
    const xml =
      '<?xml version="1.0"?>\n<FlexQueryResponse queryName="x" type="AF"><FlexStatements count="1"></FlexStatements></FlexQueryResponse>';
    const h = harness([ok(), xml]);
    const error = await failure(h);
    expect(error.kind).toBe("format");
    expect(error.blocking).toBe(true);
    expect(error.message).toMatch(/CSV/);
    expect(error.message).toMatch(/Flex quer/i);
  });

  it("rejects an HTML or empty body as an unexpected response", async () => {
    expect(
      (await failure(harness([ok(), "<html><body>x</body></html>"]))).kind,
    ).toBe("protocol");
    expect((await failure(harness([ok(), "   "]))).kind).toBe("protocol");
    expect((await failure(harness(["not xml at all"]))).kind).toBe("protocol");
    expect((await failure(harness([ok("../../etc/passwd")]))).kind).toBe(
      "protocol",
    );
  });

  it("maps HTTP failures and never echoes the response body", async () => {
    const h = harness([{ status: 403, body: `denied t=${TOKEN}` }]);
    const error = await failure(h);
    expect(error.kind).toBe("network");
    expect(error.message).toContain("403");
    expectNoToken(error);
  });

  it("redacts the token from transport errors, including their cause", async () => {
    const cause = new Error(
      `connect ECONNREFUSED https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest?t=${TOKEN}&q=${QUERY_ID}&v=3`,
    );
    const h = harness([new Error(`fetch failed for ${TOKEN}`, { cause })]);
    const error = await failure(h);
    expect(error.kind).toBe("network");
    expect(error.cause).toBeUndefined();
    expectNoToken(error);
  });

  it("maps a transport timeout and an oversized statement", async () => {
    const timeout = await failure(harness([new FlexTransportError("timeout")]));
    expect(timeout.kind).toBe("timeout");

    const tooLarge = await failure(
      harness([ok(), new FlexTransportError("too_large")]),
    );
    expect(tooLarge.kind).toBe("too_large");

    const big = harness([ok(), "a,b\n".repeat(100)], { maxStatementBytes: 64 });
    expect((await failure(big)).kind).toBe("too_large");
    expect(big.requests[1]?.maxBytes).toBe(64);
  });

  it("passes a per-request timeout and the abort signal to the transport", async () => {
    const controller = new AbortController();
    const h = harness([ok(), CSV], { requestTimeoutMs: 1234 });
    await fetchFlexStatement(
      { token: TOKEN, queryId: QUERY_ID, signal: controller.signal },
      h.options,
    );
    expect(h.requests.every((request) => request.timeoutMs === 1234)).toBe(
      true,
    );
    expect(h.requests.every((r) => r.signal === controller.signal)).toBe(true);
  });

  it("stops when cancelled between polls", async () => {
    const controller = new AbortController();
    const pending = fail(1019, "Statement generation in progress.", "Warn");
    const h = harness([ok(), pending, pending], {
      sleep: async () => {
        controller.abort();
      },
    });
    let caught: unknown;
    try {
      await fetchFlexStatement(
        { token: TOKEN, queryId: QUERY_ID, signal: controller.signal },
        h.options,
      );
    } catch (error) {
      caught = error;
    }
    expect((caught as FlexError).kind).toBe("cancelled");
    expect(h.requests).toHaveLength(1);
  });

  it("refuses malformed credentials before any request", async () => {
    const h = harness([]);
    await expect(
      fetchFlexStatement({ token: "bad token", queryId: QUERY_ID }, h.options),
    ).rejects.toMatchObject({ kind: "config" });
    await expect(
      fetchFlexStatement({ token: TOKEN, queryId: "1 OR 1" }, h.options),
    ).rejects.toMatchObject({ kind: "config" });
    expect(h.requests).toHaveLength(0);
  });
});
