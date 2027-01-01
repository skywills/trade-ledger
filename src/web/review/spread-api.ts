import { z } from "zod";
import { listEnvelopeSchema } from "../../shared/api.js";
import { DecisionResponseSchema, request, requestJson } from "../api.js";
import { rebuildLifecycles } from "../lifecycles/api.js";

/**
 * Client model for spread suggestions: `SPREAD_CANDIDATE` review items whose
 * candidate metadata names single-leg strategies that together form a spread.
 * Nothing here applies a suggestion without an explicit user decision.
 */
export const SPREAD_CANDIDATE = "SPREAD_CANDIDATE";
export const SPREAD_PAGE_SIZE = 10;
const REVIEW_PAGE_SIZE = 100;
const DISMISS_REASON = "Not a spread";

const LegSchema = z.object({
  strategyId: z.string().min(1),
  executionKeys: z.array(z.string()),
  symbol: z.string(),
  putCall: z.enum(["P", "C"]),
  strike: z.string(),
  expiry: z.string(),
  quantity: z.string(),
  netCash: z.string(),
});

const SuggestionIssueSchema = z.object({
  key: z.string().min(1),
  code: z.literal(SPREAD_CANDIDATE),
  candidateMetadata: z.object({
    shape: z.string().min(1),
    strategyIds: z.array(z.string().min(1)).min(2),
    executionKeys: z.array(z.string()),
    account: z.string(),
    currency: z.string(),
    underlying: z.string(),
    openingDate: z.string(),
    openedTogether: z.string().optional(),
    closedTogether: z.string().optional(),
    expiry: z.string(),
    premium: z.string(),
    legs: z.array(LegSchema).min(2),
  }),
});

export type SpreadLegView = z.infer<typeof LegSchema>;
export type SpreadSuggestionView = { key: string } & z.infer<
  typeof SuggestionIssueSchema
>["candidateMetadata"];

const ReviewPageSchema = listEnvelopeSchema(z.unknown());

/** Spread candidates among review items; anything malformed is left out. */
export function parseSpreadSuggestions(
  items: readonly unknown[],
): SpreadSuggestionView[] {
  return items.flatMap((item) => {
    const parsed = SuggestionIssueSchema.safeParse(item);
    return parsed.success
      ? [{ key: parsed.data.key, ...parsed.data.candidateMetadata }]
      : [];
  });
}

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function compareSuggestions(
  left: SpreadSuggestionView,
  right: SpreadSuggestionView,
): number {
  return (
    compareText(left.underlying, right.underlying) ||
    compareText(left.openingDate, right.openingDate) ||
    compareText(left.key, right.key)
  );
}

export interface SuggestionPage {
  items: SpreadSuggestionView[];
  page: number;
  pages: number;
  total: number;
}

/** One page of suggestions in underlying/date order; the page is clamped. */
export function suggestionPage(
  suggestions: readonly SpreadSuggestionView[],
  requested: number,
): SuggestionPage {
  const pages = Math.max(1, Math.ceil(suggestions.length / SPREAD_PAGE_SIZE));
  const page = Math.min(Math.max(1, requested), pages);
  const start = (page - 1) * SPREAD_PAGE_SIZE;
  return {
    items: [...suggestions]
      .sort(compareSuggestions)
      .slice(start, start + SPREAD_PAGE_SIZE),
    page,
    pages,
    total: suggestions.length,
  };
}

export interface UnderlyingGroup {
  underlying: string;
  suggestions: SpreadSuggestionView[];
}

export function groupByUnderlying(
  suggestions: readonly SpreadSuggestionView[],
): UnderlyingGroup[] {
  const underlyings = [...new Set(suggestions.map((s) => s.underlying))].sort();
  return underlyings.map((underlying) => ({
    underlying,
    suggestions: suggestions
      .filter((suggestion) => suggestion.underlying === underlying)
      .sort(compareSuggestions),
  }));
}

/** "Sell 1 · 100 put · exp 2026-04-17". Quantities stay decimal text. */
export function legLabel(leg: SpreadLegView): string {
  const short = leg.quantity.startsWith("-");
  const units = leg.quantity.replace(/^[+-]/, "");
  const right = leg.putCall === "P" ? "put" : "call";
  return `${short ? "Sell" : "Buy"} ${units} · ${leg.strike} ${right} · exp ${leg.expiry}`;
}

export interface SpreadDecisionBody {
  carriedNoteText?: string;
  kind: "group_merge" | "rejection";
  clientRequestId: string;
  author: "user";
  sources: [];
  strategyIds: string[];
  supersedesId: null;
  payload: Record<string, unknown>;
}

function decisionBody(
  kind: SpreadDecisionBody["kind"],
  suggestion: SpreadSuggestionView,
  clientRequestId: string,
  payload: Record<string, unknown>,
): SpreadDecisionBody {
  return {
    kind,
    clientRequestId,
    author: "user",
    sources: [],
    strategyIds: [...suggestion.strategyIds],
    supersedesId: null,
    payload,
  };
}

/**
 * Approve: merge every leg's strategy into the survivor, the first leg unless
 * the caller names another (see `planMerge`, which keeps an annotated leg).
 */
export function mergeDecision(
  suggestion: SpreadSuggestionView,
  clientRequestId: string,
  survivorId?: string,
): SpreadDecisionBody {
  const chosenStrategyId =
    survivorId !== undefined && suggestion.strategyIds.includes(survivorId)
      ? survivorId
      : suggestion.strategyIds[0];
  const mergedStrategyIds = suggestion.strategyIds.filter(
    (id) => id !== chosenStrategyId,
  );
  return decisionBody("group_merge", suggestion, clientRequestId, {
    chosenStrategyId,
    mergedStrategyIds,
  });
}

/** Dismiss: a retained rejection keyed by the suggestion's own key. */
export function dismissDecision(
  suggestion: SpreadSuggestionView,
  clientRequestId: string,
): SpreadDecisionBody {
  return decisionBody("rejection", suggestion, clientRequestId, {
    evidenceHash: suggestion.key,
    reason: DISMISS_REASON,
  });
}

export interface LoadedSuggestions {
  buildId: string | null;
  stale: boolean;
  suggestions: SpreadSuggestionView[];
}

/** Reads only the spread candidates; the server filters by issue code. */
export async function fetchSpreadSuggestions(
  signal?: AbortSignal,
): Promise<LoadedSuggestions> {
  const suggestions: SpreadSuggestionView[] = [];
  let firstBuild: string | null = null;
  for (let page = 1; ; page += 1) {
    const envelope = await request(
      `/api/review?code=${SPREAD_CANDIDATE}&pageSize=${REVIEW_PAGE_SIZE}&page=${page}`,
      ReviewPageSchema,
      signal ? { signal } : {},
    );
    if (page === 1) firstBuild = envelope.buildId;
    if (envelope.buildId !== firstBuild)
      throw new Error("Build changed while reading spreads.");
    suggestions.push(...parseSpreadSuggestions(envelope.items));
    const seen =
      (envelope.page - 1) * envelope.pageSize + envelope.items.length;
    if (envelope.items.length === 0 || seen >= envelope.total)
      return { buildId: envelope.buildId, stale: envelope.stale, suggestions };
  }
}

/** Any decision this flow records: a merge, a dismissal or a carried note. */
export type SpreadFlowDecision =
  | SpreadDecisionBody
  | {
      kind: "spread_dismissal_withdrawal";
      clientRequestId: string;
      supersedesId: string;
      author: "user";
      payload: { evidenceHash: string };
    };

/** Step 1: append one decision. Idempotent on `clientRequestId`. */
export async function postSpreadDecision(
  body: SpreadFlowDecision,
): Promise<void> {
  await requestJson("/api/decisions", DecisionResponseSchema, "POST", body);
}

/** Step 2: rebuild the projection once and wait for it. */
export function rebuildAfterSpreadDecisions(
  signal?: AbortSignal,
): Promise<void> {
  return rebuildLifecycles(signal);
}

/**
 * Appends the decision, then rebuilds the projection and waits for it. The
 * decision is idempotent on `clientRequestId`, so retrying with the same body
 * after a failed rebuild repeats only the rebuild.
 */
export async function applySpreadDecision(
  body: SpreadFlowDecision,
  signal?: AbortSignal,
): Promise<void> {
  await postSpreadDecision(body);
  await rebuildAfterSpreadDecisions(signal);
}

export interface BulkOutcome {
  /** Groups whose decisions were all recorded, in order, before any failure. */
  applied: number;
  total: number;
  /** Why recording stopped early; null when every group was recorded. */
  failure: unknown | null;
  /** Why the single closing rebuild failed; null when it ran or was not due. */
  rebuildFailure: unknown | null;
}

/**
 * Records groups of decisions one after another and stops at the first
 * refusal. Whatever was recorded is then rebuilt ONCE, not once per decision.
 * Never throws for a refused decision or a failed rebuild: both are reported.
 */
export async function applySpreadDecisions(
  groups: readonly (readonly SpreadFlowDecision[])[],
  signal?: AbortSignal,
  guard?: { expectedBuildId: string; expectedWatermark: number },
): Promise<BulkOutcome> {
  let applied = 0;
  let watermark = guard?.expectedWatermark ?? 0;
  let failure: unknown | null = null;
  for (const group of groups) {
    try {
      for (const body of group) {
        if (!guard) await postSpreadDecision(body);
        else {
          const { decision } = await requestJson(
            "/api/decisions",
            DecisionResponseSchema,
            "POST",
            {
              ...body,
              expectedBuildId: guard.expectedBuildId,
              expectedWatermark: watermark,
            },
          );
          watermark = Math.max(watermark, decision.sequence);
        }
      }
      applied += 1;
    } catch (caught) {
      failure = caught ?? new Error("The decision was refused.");
      break;
    }
  }
  let rebuildFailure: unknown | null = null;
  if (applied > 0) {
    try {
      await rebuildAfterSpreadDecisions(signal);
    } catch (caught) {
      rebuildFailure = caught ?? new Error("The rebuild failed.");
    }
  }
  return { applied, total: groups.length, failure, rebuildFailure };
}
