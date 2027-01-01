import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Strategy } from "../../shared/domain.js";
import { AppError } from "../../shared/errors.js";
import { groupBy } from "../../shared/group-by.js";
import type { SpreadImpact } from "../../shared/spread-impact.js";
import { sellerAnalytics } from "../analytics/option-seller.js";
import { sum } from "../analytics/performance.js";
import { parseAnalyticsQuery } from "../analytics/query.js";
import { resolveScope } from "../analytics/scope.js";
import {
  type AnalyticsSnapshot,
  readAnalyticsSnapshot,
} from "../analytics/snapshot.js";
import {
  ALGORITHM_VERSION,
  activeBuildMeta,
  rebuild,
} from "../builds/service.js";
import { retainedNormalizationInputsChanged } from "../builds/snapshot.js";
import { appendDecision, decisionWatermark } from "../decisions/service.js";
import { LEDGER_PARSER_VERSION } from "../ledger/normalize.js";
import { closeStore, openStore, type Store } from "../storage/database.js";
import {
  SPREAD_CANDIDATE,
  spreadSuggestionKey,
} from "../strategies/spread-suggestions.js";

const input = z.object({
  expectedBuildId: z.string().min(1),
  expectedWatermark: z.number().int().nonnegative(),
  merges: z
    .array(
      z.object({
        chosenStrategyId: z.string(),
        mergedStrategyIds: z.array(z.string()).min(1).max(3),
      }),
    )
    .min(1),
});
function totals(rows: Strategy[]) {
  return {
    closed: rows.length,
    broker: sum(rows.map((s) => s.brokerPnl)),
    missing: rows.filter((s) => s.brokerPnl === null).length,
    reconstructed: sum(rows.map((s) => s.reconstructedPnl)),
    missingReconstructed: rows.filter((s) => s.reconstructedPnl === null)
      .length,
  };
}
function summarize(
  snapshot: AnalyticsSnapshot,
  account: string,
  currency: string,
) {
  const scope = resolveScope(
    snapshot,
    parseAnalyticsQuery({
      account,
      currency,
      basis: "broker",
      unit: "strategy",
    }),
  );
  const seller = sellerAnalytics(scope);
  return {
    summary: {
      strategies: scope.selected.length,
      open: scope.currentOpen.length,
      unresolved: scope.unresolved.length,
      ...totals(scope.closed),
      singles: seller.coverage.included,
      verticals: seller.verticals?.trades ?? 0,
    },
    months: groupBy(scope.closed, (s) => s.closeDate?.slice(0, 7) ?? ""),
  };
}

/** Preview the exact presentation merges on a private copy. Note text and stop
 * preferences do not change accounting. The live journal is only read. */
export async function previewSpreads(
  store: Store,
  body: unknown,
): Promise<SpreadImpact> {
  const parsed = input.safeParse(body);
  if (!parsed.success)
    throw new AppError(
      "INVALID_INPUT",
      "Choose valid spreads to preview.",
      400,
    );
  const { expectedBuildId, expectedWatermark, merges } = parsed.data;
  function check(db: Store) {
    if (
      activeBuildMeta(db).buildId !== expectedBuildId ||
      decisionWatermark(db) !== expectedWatermark
    )
      throw new AppError(
        "STALE_INPUT",
        "Journal changed. Refresh Review and preview again.",
        409,
      );
  }
  check(store);
  const directory = await mkdtemp(join(tmpdir(), "trade-ledger-spreads-"));
  let clone: Store | undefined;
  try {
    await store.db.backup(join(directory, "journal.sqlite"));
    clone = openStore(directory);
    check(clone);
    const before = readAnalyticsSnapshot(clone);
    // Annotations are read live and do not change the unfiltered totals.
    // Other pending writes would be included only in the "after" projection.
    if (
      !before.projection ||
      !before.ledgerId ||
      clone.db
        .prepare(`SELECT 1 FROM decisions WHERE sequence > ?
        AND kind NOT IN ('notes','stop_loss','strategy_tags') LIMIT 1`)
        .get(before.projection.watermark) ||
      retainedNormalizationInputsChanged(
        clone,
        before.ledgerId,
        expectedWatermark,
        LEDGER_PARSER_VERSION,
      )
    )
      throw new AppError(
        "STALE_INPUT",
        "Rebuild the journal in Maintenance before previewing pending changes.",
        409,
      );
    const candidates = new Map(
      before.projection?.issues
        .filter((i) => i.code === SPREAD_CANDIDATE)
        .map((i) => [i.key, i.candidateMetadata]),
    );
    const groups = new Map<string, { account: string; currency: string }>();
    for (const payload of merges) {
      const strategyIds = [
        payload.chosenStrategyId,
        ...payload.mergedStrategyIds,
      ];
      const key = spreadSuggestionKey(strategyIds);
      const meta = candidates.get(key);
      if (
        !meta ||
        typeof meta.account !== "string" ||
        typeof meta.currency !== "string"
      )
        throw new AppError(
          "STALE_INPUT",
          "This selection is no longer available. Refresh Review.",
          409,
        );
      candidates.delete(key);
      const { account, currency } = meta;
      groups.set(JSON.stringify([account, currency]), { account, currency });
      await appendDecision(
        clone,
        {
          kind: "group_merge",
          clientRequestId: randomUUID(),
          author: "user",
          strategyIds,
          payload,
        },
        decisionWatermark(clone),
      );
    }
    const build = await rebuild(clone, {
      mode: "projection",
      parserVersion: LEDGER_PARSER_VERSION,
      algorithmVersion: ALGORITHM_VERSION,
      signal: new AbortController().signal,
    });
    if (build.status !== "active")
      throw new AppError(
        "PREVIEW_FAILED",
        "The proposed grouping failed journal validation.",
        409,
      );
    const after = readAnalyticsSnapshot(clone);
    const ids = new Set(after.projection?.strategies.map((s) => s.id));
    if (
      merges.some(
        (m) =>
          !ids.has(m.chosenStrategyId) ||
          m.mergedStrategyIds.some((id) => ids.has(id)),
      )
    )
      throw new AppError(
        "STALE_INPUT",
        "The selected legs could not be combined. Rebuild and try again.",
        409,
      );
    check(store);
    return [...groups.values()].map(({ account, currency }) => {
      const a = summarize(before, account, currency),
        b = summarize(after, account, currency);
      const months = [...new Set([...a.months.keys(), ...b.months.keys()])]
        .sort()
        .flatMap((month) => {
          const left = totals(a.months.get(month) ?? []),
            right = totals(b.months.get(month) ?? []);
          return JSON.stringify(left) === JSON.stringify(right)
            ? []
            : [{ month, before: left, after: right }];
        });
      return { account, currency, before: a.summary, after: b.summary, months };
    });
  } finally {
    try {
      if (clone) await closeStore(clone);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
