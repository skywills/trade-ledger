import { describe, expect, it } from "vitest";
import { buildFlexUrl } from "../../src/server/flex/endpoints.js";
import {
  createFetchTransport,
  FlexTransportError,
} from "../../src/server/flex/transport.js";

const TOKEN = "734918265019283746501928";
const URL_OK = buildFlexUrl("SendRequest", TOKEN, "1099104");

type FetchCall = { url: string; init: RequestInit | undefined };

function fakeFetch(
  respond: (call: FetchCall) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FlexTransportError);
    expect(String((error as Error).message)).not.toContain(TOKEN);
    expect((error as Error).cause).toBeUndefined();
    return (error as FlexTransportError).reason;
  }
  throw new Error("Expected a transport failure");
}

describe("createFetchTransport", () => {
  it("issues a GET that refuses redirects and returns the exact bytes", async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response("a,b\n1,2\n"));
    const response = await createFetchTransport(fetchImpl)({
      url: URL_OK,
      timeoutMs: 1000,
      maxBytes: 1024,
    });
    expect(response.status).toBe(200);
    expect(new TextDecoder().decode(response.body)).toBe("a,b\n1,2\n");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init).toMatchObject({ method: "GET", redirect: "error" });
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    "https://evil.example/AccountManagement/FlexWebService/SendRequest?t=x",
    "http://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest",
    "https://ndcdyn.interactivebrokers.com.evil.example/AccountManagement/FlexWebService/SendRequest",
    "https://user:pw@ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest",
    "https://ndcdyn.interactivebrokers.com/other",
    "not a url",
  ])("never contacts a URL outside the allowlist: %s", async (url) => {
    const { fetchImpl, calls } = fakeFetch(() => new Response("x"));
    expect(
      await reason(
        createFetchTransport(fetchImpl)({ url, timeoutMs: 1000, maxBytes: 10 }),
      ),
    ).toBe("network");
    expect(calls).toHaveLength(0);
  });

  it("stops reading once the body exceeds the size guard", async () => {
    const { fetchImpl } = fakeFetch(() => new Response("x".repeat(5000)));
    expect(
      await reason(
        createFetchTransport(fetchImpl)({
          url: URL_OK,
          timeoutMs: 1000,
          maxBytes: 100,
        }),
      ),
    ).toBe("too_large");
  });

  it("reduces a network error to its class, dropping URL-bearing text", async () => {
    const { fetchImpl } = fakeFetch(() => {
      throw new TypeError(`fetch failed: ${URL_OK}`);
    });
    expect(
      await reason(
        createFetchTransport(fetchImpl)({
          url: URL_OK,
          timeoutMs: 1000,
          maxBytes: 100,
        }),
      ),
    ).toBe("network");
  });

  it("reports a timeout when the request outlives its budget", async () => {
    const { fetchImpl } = fakeFetch(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    expect(
      await reason(
        createFetchTransport(fetchImpl)({
          url: URL_OK,
          timeoutMs: 20,
          maxBytes: 100,
        }),
      ),
    ).toBe("timeout");
  });
});
