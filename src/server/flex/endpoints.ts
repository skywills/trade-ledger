/**
 * IBKR Flex Web Service endpoints.
 *
 * Verified against Interactive Brokers' published documentation on 2026-12-30:
 *   https://www.interactivebrokers.com/docs/web-api/api-reference/send-request
 *   https://www.interactivebrokers.com/docs/web-api/api-reference/get-statement
 *   https://www.interactivebrokers.com/docs/web-api/flex-web-service/error-codes
 *   https://www.interactivebrokers.com/docs/openapi/flex-web-service.json
 *
 * The flow is two GET requests: `/SendRequest?t={token}&q={queryId}&v=3`
 * answers an XML envelope carrying a `ReferenceCode`; `/GetStatement?t={token}
 * &q={referenceCode}&v=3` then answers the report in the format configured on
 * the Flex query (CSV or XML), or the same XML envelope with an `ErrorCode`.
 * Documented limits: 1 request per second and 10 requests per minute per token.
 *
 * The SendRequest envelope also carries a `<url>` element. It is deliberately
 * ignored: every request goes to the constant below, so a response can never
 * steer the token to another host.
 */
export const FLEX_HOST = "ndcdyn.interactivebrokers.com";
export const FLEX_BASE_PATH = "/AccountManagement/FlexWebService";
export const FLEX_API_VERSION = "3";

/** The only hosts a Flex request (and therefore the token) may be sent to. */
export const FLEX_ALLOWED_HOSTS: readonly string[] = [FLEX_HOST];

export type FlexOperation = "SendRequest" | "GetStatement";

export const FLEX_TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,256}$/;
export const FLEX_QUERY_ID_PATTERN = /^[0-9]{1,20}$/;
export const FLEX_REFERENCE_PATTERN = /^[A-Za-z0-9]{1,64}$/;

/** `q` is the query id for SendRequest and the reference code for GetStatement. */
export function buildFlexUrl(
  operation: FlexOperation,
  token: string,
  q: string,
): string {
  const url = new URL(`https://${FLEX_HOST}${FLEX_BASE_PATH}/${operation}`);
  url.searchParams.set("t", token);
  url.searchParams.set("q", q);
  url.searchParams.set("v", FLEX_API_VERSION);
  return url.toString();
}

/** True only for an https URL on an allowlisted host under the Flex path. */
export function isAllowedFlexUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    FLEX_ALLOWED_HOSTS.includes(url.host) &&
    url.username === "" &&
    url.password === "" &&
    url.pathname.startsWith(`${FLEX_BASE_PATH}/`)
  );
}

const REDACTED = "[redacted]";
const TOKEN_PARAM = /([?&]t=)[^&\s"'<>)]+/g;

/**
 * Removes the token from text bound for an error, a log line, a job record or
 * an API response. The token travels in the query string, so both the literal
 * value and any `t=` parameter are replaced.
 */
export function redactFlexSecrets(
  text: string,
  token: string | null | undefined,
): string {
  const withoutLiteral =
    token === null || token === undefined || token === ""
      ? text
      : text.split(token).join(REDACTED);
  return withoutLiteral.replace(TOKEN_PARAM, `$1${REDACTED}`);
}
