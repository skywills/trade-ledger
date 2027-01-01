import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  pageSlice,
  parsePageParams,
  parseSortSpec,
  sortWithAllowlist,
  toEnvelope,
} from "../../shared/api.js";
import type { Instrument, Projection, Strategy } from "../../shared/domain.js";
import { AppError } from "../../shared/errors.js";
import {
  filterStrategies,
  isJournalSortKey,
  JOURNAL_SORT_KEYS,
  journalDescription,
  reviewReason,
  sortStrategies,
  underlyingsOf,
} from "../../shared/journal-view.js";
import { normalizeStrategyDescription } from "../../shared/symbols.js";
import { normalizeDate } from "../../shared/timestamps.js";
import {
  NO_TRADE_TAGS,
  type TradeTags,
  tagVocabulary,
} from "../../shared/trade-tags.js";
import { readActiveBuild } from "../builds/read-model.js";
import {
  activeBuildMeta,
  activeLedgerSnapshot,
  activeProjection,
} from "../builds/service.js";
import {
  readMergedEntries,
  readMergedMembers,
  readProjectionTagIndex,
} from "../decisions/merged-metadata.js";
import {
  decisionWatermark,
  effectiveDecisions,
  indexStrategyMetadata,
  readDecisions,
  type StrategyTagIndex,
} from "../decisions/read.js";
import { readStrategyMetadata } from "../decisions/service.js";
import type { Store } from "../storage/database.js";
import {
  loadLedgerSnapshot,
  readExecutionInstruments,
} from "../storage/ledger.js";
import {
  EXECUTION_SORT_KEYS,
  type ExecutionSortKey,
  queryExecutions,
} from "../storage/ledger-query.js";
import { selectStrategyEvidence } from "../strategies/evidence.js";

/** An absent or empty query value means "no filter". */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (value === "" ? undefined : value),
    schema.optional(),
  );
const Text = (max: number) => z.string().trim().max(max);
const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => normalizeDate(value) === value);

const TransactionFilters = z.object({
  q: optional(Text(100)),
  from: optional(IsoDate),
  to: optional(IsoDate),
  assetClass: optional(Text(20)),
  side: optional(z.enum(["buy", "sell"])),
  action: optional(z.enum(["open", "close", "mixed", "unknown"])),
});

const JournalFilterQuery = z.object({
  q: optional(z.string().max(200)),
  currency: optional(Text(10)),
  status: optional(Text(40)),
  type: optional(Text(80)),
  underlying: optional(Text(40)),
  from: optional(IsoDate),
  to: optional(IsoDate),
  tag: optional(Text(60)),
});

const StrategyIdParams = z.object({ id: z.string().min(1).max(200) });

function parseQuery<T extends z.ZodType>(
  schema: T,
  query: unknown,
): z.infer<T> {
  const parsed = schema.safeParse(query ?? {});
  if (parsed.success) return parsed.data;
  const fields = [
    ...new Set(parsed.error.issues.map((issue) => String(issue.path[0]))),
  ].join(", ");
  throw new AppError("INVALID_INPUT", `Invalid filter: ${fields}.`, 400);
}

/** The active ledger generation, without reconstructing the projection. */
function activeLedgerId(store: Store): string | null {
  return readActiveBuild(store.db)?.ledger_build_id ?? null;
}

export interface JournalRow extends Strategy {
  /** Distinct underlying symbols of the strategy's transactions. */
  underlyings: string[];
  /** Plain-language reason an unresolved strategy needs review, else null. */
  reviewReason: string | null;
  /** The trader's setup, mistake categories and tags for this strategy. */
  tags: TradeTags;
}

function tradeTags(index: StrategyTagIndex, strategyId: string): TradeTags {
  const entry = index.get(strategyId);
  return entry === undefined
    ? NO_TRADE_TAGS
    : { setup: entry.setup, mistakes: entry.mistakes, tags: entry.tags };
}

/**
 * Journal rows for a projection: each strategy with its underlyings, a
 * descriptive name when the grouping left it anonymous, and the reason it
 * needs review. Instruments come from one ledger query for the whole list.
 */
function journalRows(
  store: Store,
  projection: Projection | null,
  tagIndex: StrategyTagIndex,
): JournalRow[] {
  if (projection === null) return [];
  const instruments = readExecutionInstruments(store.db, projection.ledgerId);
  const byStrategy = new Map<string, Instrument[]>();
  for (const allocation of projection.allocations) {
    const instrument = instruments.get(allocation.executionKey);
    if (instrument === undefined) continue;
    const list = byStrategy.get(allocation.strategyId);
    if (list === undefined) byStrategy.set(allocation.strategyId, [instrument]);
    else list.push(instrument);
  }
  return projection.strategies.map((strategy) => {
    const legs = byStrategy.get(strategy.id) ?? [];
    return {
      ...strategy,
      description: journalDescription(
        normalizeStrategyDescription(strategy.description),
        legs,
      ),
      underlyings: underlyingsOf(legs),
      reviewReason: reviewReason(
        strategy.status,
        strategy.reasons,
        strategy.openingDate,
      ),
      tags: tradeTags(tagIndex, strategy.id),
    };
  });
}

/** Journal, ledger and strategy read routes, all served from the active build. */
export async function registerJournalRoutes(
  app: FastifyInstance,
  store: Store,
): Promise<void> {
  app.get("/api/transactions", async (request) => {
    const params = parsePageParams(request.query);
    const sort = parseSortSpec(request.query, EXECUTION_SORT_KEYS, "date");
    const filters = parseQuery(TransactionFilters, request.query);
    const meta = activeBuildMeta(store);
    const ledgerId = activeLedgerId(store);
    const page =
      ledgerId === null
        ? { items: [], total: 0, assetClasses: [] }
        : queryExecutions(store.db, ledgerId, {
            ...filters,
            search: filters.q,
            sort: {
              key: sort.key as ExecutionSortKey,
              direction: sort.direction,
            },
            limit: params.pageSize,
            offset: (params.page - 1) * params.pageSize,
          });
    return {
      ...toEnvelope(page.items, params, page.total, meta.buildId, meta.stale),
      assetClasses: page.assetClasses,
    };
  });

  app.get("/api/lots", async (request) => {
    const params = parsePageParams(request.query);
    const sort = parseSortSpec(request.query, ["rowNumber"], "rowNumber");
    const ledger = activeLedgerSnapshot(store);
    const all = sortWithAllowlist(ledger?.lots ?? [], sort, {
      rowNumber: (entry) => entry.rowNumber,
    });
    const meta = activeBuildMeta(store);
    return toEnvelope(
      pageSlice(all, params),
      params,
      all.length,
      meta.buildId,
      meta.stale,
    );
  });

  app.get("/api/journal", async (request) => {
    const params = parsePageParams(request.query);
    const sort = parseSortSpec(
      request.query,
      ["id", "currency", "type", ...JOURNAL_SORT_KEYS],
      "openingDate",
    );
    const filters = parseQuery(JournalFilterQuery, request.query);
    const active = activeProjection(store);
    // Tags are the trader's own retained entries: like notes, the journal
    // shows the latest ones without waiting for a rebuild.
    const strategies = journalRows(
      store,
      active.projection,
      readProjectionTagIndex(store, active.projection),
    );
    const matches = filterStrategies(strategies, {
      query: filters.q ?? "",
      currency: filters.currency ?? "",
      status: filters.status ?? "",
      type: filters.type,
      underlying: filters.underlying,
      from: filters.from,
      to: filters.to,
      tag: filters.tag,
    });
    const sorted =
      (request.query as Record<string, unknown>).sort !== undefined &&
      isJournalSortKey(sort.key)
        ? sortStrategies(matches, { key: sort.key, direction: sort.direction })
        : sortWithAllowlist(matches, sort, {
            id: (entry) => entry.id,
            openingDate: (entry) => entry.openingDate ?? "",
            currency: (entry) => entry.currency,
            type: (entry) => entry.type,
          });
    const distinct = (values: string[]) => [...new Set(values)].sort();
    return {
      ...toEnvelope(
        pageSlice(sorted, params),
        params,
        sorted.length,
        active.buildId,
        active.stale,
      ),
      currencies: distinct(strategies.map((entry) => entry.currency)),
      types: distinct(strategies.map((entry) => entry.type)),
      underlyings: distinct(strategies.flatMap((entry) => entry.underlyings)),
      unresolved: strategies.filter((entry) => entry.status === "unresolved")
        .length,
      tagChoices: tagVocabulary(strategies.map((entry) => entry.tags)),
    };
  });

  /**
   * The labels of one strategy with the vocabulary already in use, for the
   * tag editor. Served from retained decisions, so it needs no active build;
   * with one, a combined trade also shows the labels of its merged members.
   */
  app.get("/api/strategies/:id/tags", async (request) => {
    const { id } = parseQuery(StrategyIdParams, request.params);
    const { projection } = activeProjection(store);
    const index = readProjectionTagIndex(store, projection);
    const entry = index.get(id);
    const absorbed = readMergedMembers(store, projection).get(id);
    return {
      strategyId: id,
      decisionId: entry?.decisionId ?? null,
      tags: tradeTags(index, id),
      vocabulary: tagVocabulary(index.values()),
      // Sent back on save, so the saved set replaces the merged labels too.
      ...(absorbed ? { absorbedStrategyIds: absorbed } : {}),
    };
  });

  app.get("/api/strategies/:id", async (request) => {
    const { id } = request.params as { id: string };
    const active = activeProjection(store);
    const query = request.query as Record<string, unknown>;
    if (
      query.expectedBuildId !== undefined &&
      typeof query.expectedBuildId !== "string"
    )
      throw new AppError(
        "INVALID_INPUT",
        "expectedBuildId must be a string.",
        400,
      );
    if (query.expectedBuildId && query.expectedBuildId !== active.buildId)
      throw new AppError(
        "ANALYTICS_BUILD_CHANGED",
        "The active build changed. Refresh before continuing.",
        409,
      );
    const strategy = active.projection?.strategies.find(
      (entry) => entry.id === id,
    );
    if (!active.projection || strategy === undefined) {
      throw new AppError(
        "STRATEGY_NOT_FOUND",
        `No strategy exists for id ${id} in the active build.`,
        404,
      );
    }
    const links = (active.projection?.links ?? []).filter(
      (entry) => entry.from === id || entry.to === id,
    );
    const ledger = loadLedgerSnapshot(store.db, active.projection.ledgerId);
    const evidence = selectStrategyEvidence(
      ledger,
      active.projection.allocations,
      id,
    );
    const metadata = readStrategyMetadata(store, id);
    const mergedEntries = readMergedEntries(store, active.projection, id);
    const members = readMergedMembers(store, active.projection).get(id);
    const legRecords = members
      ? readLegRecords(store, active.projection.watermark, id, members)
      : [];
    return {
      strategy: {
        ...strategy,
        description: normalizeStrategyDescription(strategy.description),
      },
      ...evidence,
      links,
      metadata,
      // Beside `metadata`, whose exact shape existing clients assert on.
      tags: tradeTags(readProjectionTagIndex(store, active.projection), id),
      ...(legRecords.length ? { legRecords } : {}),
      ...(mergedEntries.length > 0 ? { mergedEntries } : {}),
      buildId: active.buildId,
      stale: active.stale,
    };
  });
}

function readLegRecords(
  store: Store,
  watermark: number,
  id: string,
  members: readonly string[],
) {
  const ids = new Set([id, ...members]);
  const history = readDecisions(store, decisionWatermark(store));
  const merges = effectiveDecisions(
    history.filter((d) => d.sequence <= watermark),
  );
  const metadata = indexStrategyMetadata([...ids], effectiveDecisions(history));
  const labels = new Map<string, string>();
  for (const d of merges) {
    if (
      d.kind !== "group_merge" ||
      d.payload.chosenStrategyId !== id ||
      !Array.isArray(d.payload.legRecords)
    )
      continue;
    for (const leg of d.payload.legRecords) {
      if (leg && ids.has(leg.strategyId) && typeof leg.label === "string")
        labels.set(leg.strategyId, leg.label);
    }
  }
  return [...metadata.values()].flatMap((row) => {
    const label = labels.get(row.strategyId);
    return label ? [{ ...row, label }] : [];
  });
}
