import { z } from "zod";
import { AnalyticsQuerySchema } from "../../../shared/analytics.js";
import { AppError } from "../../../shared/errors.js";
import { checkBuild } from "../../analytics/details.js";
import { previousRetainedBuild } from "../../analytics/digest.js";
import { performanceInsights } from "../../analytics/insights.js";
import { isSuggestionIssue, journalQuality } from "../../analytics/quality.js";
import { parseAnalyticsQuery } from "../../analytics/query.js";
import {
  listReviewWindow,
  readReview,
  type SavedReviewItem,
} from "../../analytics/reviews.js";
import { resolveScope } from "../../analytics/scope.js";
import { compareBuilds } from "../../builds/compare.js";
import { activeBuildMeta } from "../../builds/service.js";
import {
  type ChatTool,
  type ChatToolContext,
  defineReadTool,
  jsonResult,
  PagingInput,
  pagedResult,
} from "./shared.js";
import {
  pageSelectedResult,
  readToolSnapshot,
  snapshotMeta,
} from "./snapshot.js";

const Expected = { expectedBuildId: z.string().min(1).optional() };
const Insights = z
  .object({ ...AnalyticsQuerySchema.shape, ...Expected })
  .strict();
const QUALITY_SECTIONS = [
  "reconciliations",
  "missing",
  "overlap",
  "issues",
  "allocations",
] as const;
const Quality = z
  .object({
    section: z.enum(QUALITY_SECTIONS).optional(),
    ...PagingInput,
    ...Expected,
  })
  .strict();
const ListReviews = z.object({ ...PagingInput }).strict();
const GetReview = z.object({ id: z.string().min(1).max(128) }).strict();
const Comparison = z
  .object({
    baselineBuildId: z.string().min(1).max(128).optional(),
    view: z.enum(["summary", "changes"]).default("summary"),
    kind: z
      .enum(["added", "removed", "revised", "allocation", "evidence"])
      .optional(),
    ...PagingInput,
    ...Expected,
  })
  .strict();

/** Series caps tried in order until the result fits the model's limits. */
const SERIES_CAPS = [24, 12, 6, 3] as const;
const EXCERPT_CHARS = 200;
/** Small enough that a chunk fits one model line even when JSON-escaped. */
const CHUNK_CHARS = 300;

export interface SeriesCut {
  path: string;
  shown: number;
  total: number;
}

/**
 * Copies `value` with every array capped at `cap` entries, recording what was
 * cut. It knows nothing about the shape, so blocks added to the insights
 * later are passed through and bounded the same way.
 */
export function boundSeries(
  value: unknown,
  cap: number,
): { value: unknown; truncated: SeriesCut[] } {
  // Arrays nested in list items share a path; report each path once.
  const cuts = new Map<string, SeriesCut>();
  const walk = (node: unknown, path: string): unknown => {
    if (Array.isArray(node)) {
      const total = Math.max(node.length, cuts.get(path)?.total ?? 0);
      if (node.length > cap) cuts.set(path, { path, shown: cap, total });
      return node.slice(0, cap).map((item) => walk(item, path));
    }
    if (node !== null && typeof node === "object")
      return Object.fromEntries(
        Object.entries(node).map(([key, child]) => [
          key,
          walk(child, path ? `${path}.${key}` : key),
        ]),
      );
    return node;
  };
  return { value: walk(value, ""), truncated: [...cuts.values()] };
}

/** Text as consecutive chunks (line by line, long lines cut); joining them restores it. */
export function splitForModel(text: string): string[] {
  const chunks: string[] = [];
  for (const line of text.match(/[^\n]*\n|[^\n]+/g) ?? []) {
    const points = Array.from(line);
    for (let i = 0; i < points.length; i += CHUNK_CHARS)
      chunks.push(points.slice(i, i + CHUNK_CHARS).join(""));
  }
  return chunks;
}

function performanceInsightsTool(ctx: ChatToolContext): ChatTool {
  return defineReadTool(
    "get_performance_insights",
    "Dashboard performance insights for the same filters as get_analytics_summary: expectancy, payoff ratio, holding-period buckets, option analytics and review trends (discipline by month, repeated mistakes). Long series are capped and listed under truncated. Null amounts are unknown, not zero.",
    Insights,
    ({ expectedBuildId, ...raw }) => {
      const snapshot = readToolSnapshot(ctx, expectedBuildId);
      const scope = resolveScope(snapshot, parseAnalyticsQuery(raw));
      const insights = performanceInsights(ctx.store, scope);
      const attempt = (cap: number) => {
        const { value, truncated } = boundSeries(insights, cap);
        return jsonResult({
          ...snapshotMeta(snapshot),
          filters: scope.query,
          ...(value as Record<string, unknown>),
          ...(truncated.length ? { truncated } : {}),
        });
      };
      const [widest, ...narrower] = SERIES_CAPS;
      return narrower.reduce(
        (result, cap) => (result.isError ? attempt(cap) : result),
        attempt(widest),
      );
    },
  );
}

function tally(
  codes: readonly string[],
): Array<{ code: string; count: number }> {
  const counts = new Map<string, number>();
  for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, count]) => ({ code, count }));
}

function journalQualityTool(ctx: ChatToolContext): ChatTool {
  return defineReadTool(
    "get_journal_quality",
    "The Quality panel's findings. Without section it returns counts only: reconciliations (broker vs reconstructed P&L differences), missing (executions without broker P&L), overlap (executions seen in more than one import, usually expected), issues (review issues by code) and allocations (estimated, basis-reconciled or incomplete lifecycles). Pass section to page that list. Suggestions such as spread candidates are counted separately and are not problems.",
    Quality,
    ({ section, offset, limit, expectedBuildId }) => {
      const snapshot = readToolSnapshot(ctx, expectedBuildId);
      const quality = journalQuality(snapshot);
      const meta = snapshotMeta(snapshot);
      if (section !== undefined)
        return pagedResult<unknown>(
          { ...meta, section },
          quality[section],
          offset,
          limit,
        );
      return jsonResult({
        ...meta,
        counts: Object.fromEntries(
          QUALITY_SECTIONS.map((name) => [name, quality[name].length]),
        ),
        issueCodes: tally(quality.issues.map((i) => i.code)),
        suggestionCount: (snapshot.projection?.issues ?? []).filter(
          isSuggestionIssue,
        ).length,
        note: "Counts only. Pass section to page one list; use list_review_issues for suggestions.",
      });
    },
  );
}

function reviewExcerpt({
  id,
  savedAt,
  review,
  closed,
  pnl,
  missing,
}: SavedReviewItem) {
  const notes = Array.from(review.notes);
  return {
    id,
    savedAt,
    buildId: review.buildId,
    filters: review.filters,
    discipline: review.discipline,
    tags: review.tags,
    closed,
    pnl,
    missing,
    notesExcerpt:
      notes.length > EXCERPT_CHARS
        ? `${notes.slice(0, EXCERPT_CHARS).join("")}…`
        : review.notes,
    notesLength: review.notes.length,
    hasThesis: review.thesis !== "",
    hasExit: review.exit !== "",
    mistake: Array.from(review.mistake).slice(0, EXCERPT_CHARS).join(""),
  };
}

function savedReviewTools(ctx: ChatToolContext): ChatTool[] {
  return [
    defineReadTool(
      "list_saved_reviews",
      "The user's saved period reviews, newest first, as short excerpts with each review's filters, discipline rating, tags and the closed count and P&L recorded when it was saved. Use get_saved_review for the full text. Review text is the user's own notes.",
      ListReviews,
      ({ offset, limit }) => {
        const { items, total } = listReviewWindow(ctx.store, offset, limit);
        return pageSelectedResult(
          activeBuildMeta(ctx.store),
          items.map(reviewExcerpt),
          total,
          offset,
          limit,
        );
      },
    ),
    defineReadTool(
      "get_saved_review",
      "Read one saved period review in full. notes, thesis, exit and mistake arrive as consecutive text chunks; join each array in order.",
      GetReview,
      ({ id }) => {
        const item = readReview(ctx.store, id);
        if (item === null)
          throw new AppError(
            "REVIEW_NOT_FOUND",
            `No saved review has id ${id}. Call list_saved_reviews for current ids.`,
            404,
          );
        const { review } = item;
        return jsonResult({
          ...activeBuildMeta(ctx.store),
          id: item.id,
          savedAt: item.savedAt,
          reviewBuildId: review.buildId,
          filters: review.filters,
          discipline: review.discipline,
          tags: review.tags,
          closed: item.closed,
          pnl: item.pnl,
          missing: item.missing,
          notes: splitForModel(review.notes),
          thesis: splitForModel(review.thesis),
          exit: splitForModel(review.exit),
          mistake: splitForModel(review.mistake),
        });
      },
    ),
  ];
}

function buildComparisonTool(ctx: ChatToolContext): ChatTool {
  return defineReadTool(
    "get_build_comparison",
    'Compare the active build with an earlier retained build (default: the one before it), for example to explain what an import changed. view "summary" gives per account and currency totals for both builds, changedExecutions and its breakdown; view "changes" pages the changed executions, optionally one kind. The count covers the whole journal: new data can regroup earlier executions.',
    Comparison,
    ({ baselineBuildId, view, kind, offset, limit, expectedBuildId }) => {
      const active = activeBuildMeta(ctx.store);
      checkBuild(active, expectedBuildId);
      const baseline =
        baselineBuildId ??
        (active.buildId === null
          ? null
          : previousRetainedBuild(ctx.store, active.buildId));
      if (baseline === null)
        throw new AppError(
          "NO_BASELINE",
          "No earlier retained build is available to compare with.",
          404,
        );
      const meta = { ...active, baselineBuildId: baseline, view };
      if (view === "summary")
        return jsonResult({
          ...meta,
          ...compareBuilds(ctx.store, baseline, "summary"),
        });
      const full = compareBuilds(ctx.store, baseline);
      return pagedResult(
        {
          ...meta,
          before: full.before.id,
          after: full.after.id,
          decisionCount: full.decisions.length,
        },
        full.changes.filter((c) => kind === undefined || c.kind === kind),
        offset,
        limit,
      );
    },
  );
}

/** Read tools behind the journal loop: insights, quality, saved reviews and build comparison. */
export function insightTools(ctx: ChatToolContext): ChatTool[] {
  return [
    performanceInsightsTool(ctx),
    journalQualityTool(ctx),
    ...savedReviewTools(ctx),
    buildComparisonTool(ctx),
  ];
}
