/**
 * Human labels for enum values the API sends as machine identifiers
 * (`short_put`, `partially_closed`, `ORDER_UNKNOWN`, `STK`).
 *
 * Display only: never send a label back to the API, and never use one for a
 * `value=` attribute, a CSS class, a React key or a test id.
 */

/** Curated labels. Anything absent falls back to `humanizeEnum`. */
const KNOWN_LABELS: ReadonlyMap<string, string> = new Map([
  // Strategy types
  ["stock", "Stock"],
  ["long_stock", "Long stock"],
  ["short_stock", "Short stock"],
  ["long_future", "Long future"],
  ["short_future", "Short future"],
  ["long_call", "Long call"],
  ["short_call", "Short call"],
  ["long_put", "Long put"],
  ["short_put", "Short put"],
  ["bull_call_spread", "Bull call spread"],
  ["bear_call_spread", "Bear call spread"],
  ["bull_put_spread", "Bull put spread"],
  ["bear_put_spread", "Bear put spread"],
  ["long_straddle", "Long straddle"],
  ["short_straddle", "Short straddle"],
  ["long_strangle", "Long strangle"],
  ["short_strangle", "Short strangle"],
  ["iron_condor", "Iron condor"],
  ["reverse_iron_condor", "Reverse iron condor"],
  ["iron_butterfly", "Iron butterfly"],
  ["reverse_iron_butterfly", "Reverse iron butterfly"],
  ["jade_lizard", "Jade lizard"],
  ["call_zebra_candidate", "Call ZEBRA candidate"],
  ["put_zebra_candidate", "Put ZEBRA candidate"],
  ["custom", "Custom"],
  // Strategy and lifecycle statuses, lifecycle stages
  ["open", "Open"],
  ["partially_closed", "Partially closed"],
  ["closed", "Closed"],
  ["unresolved", "Unresolved"],
  ["options", "Options"],
  ["assigned_stock", "Assigned stock"],
  ["covered_call", "Covered call"],
  // Execution actions and events
  ["close", "Close"],
  ["mixed", "Mixed"],
  ["unknown", "Unknown"],
  ["trade", "Trade"],
  ["assignment", "Assignment"],
  ["exercise", "Exercise"],
  ["expiry", "Expiry"],
  ["cash_settlement", "Cash settlement"],
  ["unsupported", "Unsupported"],
  // P&L attribution
  ["broker-reported", "Broker reported"],
  ["basis-reconciled", "Basis reconciled"],
  ["estimated", "Estimated"],
  // Review issue codes
  ["SPREAD_CANDIDATE", "Possible spread"],
]);

/** IBKR asset class codes. Unknown codes are shown as the broker sent them. */
const ASSET_CLASS_LABELS: ReadonlyMap<string, string> = new Map([
  ["STK", "Stock"],
  ["OPT", "Option"],
  ["FUT", "Future"],
  ["FOP", "Futures option"],
  ["CASH", "Forex"],
  ["BOND", "Bond"],
  ["WAR", "Warrant"],
  ["FUND", "Fund"],
  ["CFD", "CFD"],
]);

const SNAKE_OR_KEBAB = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
const SCREAMING_SNAKE = /^[A-Z0-9]+(?:_[A-Z0-9]+)+$/;

function sentenceCase(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function humanizeIdentifier(value: string): string | null {
  if (SNAKE_OR_KEBAB.test(value))
    return sentenceCase(value.replaceAll(/[_-]/g, " "));
  if (SCREAMING_SNAKE.test(value))
    return sentenceCase(value.toLowerCase().replaceAll("_", " "));
  return null;
}

/**
 * Generic fallback: `snake_case`, `kebab-case` and `SCREAMING_SNAKE`
 * identifiers become sentence case ("Bull put spread"). A `CODE:detail`
 * reason has its code humanized and its detail kept ("Missing price:put").
 * Anything that does not look like such an identifier (tickers, currency
 * codes, free text) is returned unchanged, so it is safe to call on mixed
 * server labels.
 */
export function humanizeEnum(value: string): string {
  const whole = humanizeIdentifier(value);
  if (whole !== null) return whole;
  const colon = value.indexOf(":");
  if (colon < 0) return value;
  const code = humanizeIdentifier(value.slice(0, colon));
  return code === null ? value : code + value.slice(colon);
}

/**
 * Label for any enum value rendered as visible text: strategy type, status,
 * lifecycle stage, execution action/event, decision kind, issue code, and so
 * on. Uses the curated label when one exists, otherwise `humanizeEnum`.
 */
export function enumLabel(value: string): string {
  return KNOWN_LABELS.get(value) ?? humanizeEnum(value);
}

/** Label for a broker asset class code (`STK` → "Stock"). */
export function assetClassLabel(value: string): string {
  return ASSET_CLASS_LABELS.get(value) ?? value;
}
