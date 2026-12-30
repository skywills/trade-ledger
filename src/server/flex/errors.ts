import { AppError } from "../../shared/errors.js";

export type FlexErrorKind =
  | "auth"
  | "config"
  | "unavailable"
  | "rate_limited"
  | "timeout"
  | "network"
  | "format"
  | "too_large"
  | "protocol"
  | "cancelled";

/** Kinds that will fail the same way until the user changes something. */
const BLOCKING_KINDS: ReadonlySet<FlexErrorKind> = new Set([
  "auth",
  "config",
  "format",
]);

/**
 * A Flex fetch failure. Messages are written for the user and are built only
 * from fixed text and sanitized, token-redacted IBKR messages; the underlying
 * transport error is never attached as `cause` because it may hold the URL.
 */
export class FlexError extends AppError {
  readonly kind: FlexErrorKind;
  readonly ibkrCode: number | null;
  /** True when retrying on a schedule is pointless until settings change. */
  readonly blocking: boolean;

  constructor(kind: FlexErrorKind, message: string, ibkrCode?: number) {
    super(
      `FLEX_${kind.toUpperCase()}`,
      message,
      kind === "cancelled" ? 409 : 502,
    );
    this.name = "FlexError";
    this.kind = kind;
    this.ibkrCode = ibkrCode ?? null;
    this.blocking = BLOCKING_KINDS.has(kind);
  }
}

interface CodeRule {
  readonly kind: FlexErrorKind;
  /** Retried within one fetch's bounded polling budget. */
  readonly transient: boolean;
  readonly hint: string;
}

const TRY_LATER = "Try again later.";
const transient = (kind: FlexErrorKind = "unavailable"): CodeRule => ({
  kind,
  transient: true,
  hint: TRY_LATER,
});
const fatal = (kind: FlexErrorKind, hint: string): CodeRule => ({
  kind,
  transient: false,
  hint,
});

/**
 * IBKR's consolidated Flex Web Service error codes:
 * https://www.interactivebrokers.com/docs/web-api/flex-web-service/error-codes
 */
const CODE_RULES: Readonly<Record<number, CodeRule>> = {
  1001: transient(),
  1003: fatal("unavailable", TRY_LATER),
  1004: transient(),
  1005: transient(),
  1006: transient(),
  1007: transient(),
  1008: transient(),
  1009: transient(),
  1010: fatal(
    "config",
    "Convert the query to an Activity Flex Query in Client Portal.",
  ),
  1011: fatal("auth", "Enable the Flex Web Service in Client Portal."),
  1012: fatal(
    "auth",
    "Generate a new token in Client Portal and replace it here.",
  ),
  1013: fatal(
    "auth",
    "The token is restricted to another IP address; adjust it in Client Portal.",
  ),
  1014: fatal("config", "Check the Flex query ID."),
  1015: fatal("auth", "Replace the Flex token."),
  1016: fatal("config", "Check the account configured on the Flex query."),
  1017: fatal("config", "Fetch again to request a fresh statement."),
  1018: transient("rate_limited"),
  1019: transient(),
  1020: fatal("config", "Check the Flex query ID and token."),
  1021: transient(),
  1025: fatal(
    "auth",
    "IBKR is refusing this token after repeated failures; wait, then replace the token.",
  ),
};

const UNKNOWN_RULE: CodeRule = fatal("unavailable", TRY_LATER);

export function ruleForIbkrCode(code: number): CodeRule {
  return CODE_RULES[code] ?? UNKNOWN_RULE;
}

export function ibkrError(code: number, safeMessage: string): FlexError {
  const rule = ruleForIbkrCode(code);
  const detail = safeMessage === "" ? "" : ` ${safeMessage}`;
  return new FlexError(
    rule.kind,
    `IBKR Flex error ${code}:${detail} ${rule.hint}`.replace(/\s+/g, " "),
    code,
  );
}
