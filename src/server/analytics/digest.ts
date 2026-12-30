import { validDay } from "../../shared/analytics.js";
import type { Issue } from "../../shared/domain.js";
import { AppError } from "../../shared/errors.js";
import type { ComparisonSummary } from "../../shared/insights.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { compareBuilds } from "../builds/compare.js";
import { loadProjection } from "../builds/read-model.js";
import type { Store } from "../storage/database.js";
import { SPREAD_CANDIDATE } from "../strategies/spread-suggestions.js";
import { selectOpenPositions } from "./open-positions.js";
import { isSuggestionIssue } from "./quality.js";
import { type AnalyticsSnapshot, readAnalyticsSnapshot } from "./snapshot.js";

export const DIGEST_EXPIRY_DAYS = 7;
const MAX_ISSUE_ITEMS = 10;
const MAX_SUGGESTION_ITEMS = 5;
const MAX_EXPIRING_ITEMS = 20;
const DAY_MS = 86_400_000;

export interface DigestIssue {
  key: string;
  code: string;
  severity: Issue["severity"];
}
export interface DigestSuggestion {
  key: string;
  shape: string | null;
  underlying: string | null;
  expiry: string | null;
  currency: string | null;
  premium: string | null;
  legCount: number | null;
  /** null when no baseline build is available to compare against. */
  isNew: boolean | null;
}
export interface DigestExpiry {
  account: string;
  currency: string;
  symbol: string;
  underlying: string;
  assetClass: string;
  expiry: string;
  daysLeft: number;
  netQuantity: string;
}
/** A deterministic summary of the journal after an import. No model is involved. */
export interface ImportDigest {
  buildId: string | null;
  stale: boolean;
  generatedAt: string;
  /** The calendar day expiries are measured from. */
  asOf: string;
  latestImport: { id: string; filename: string; importedAt: string } | null;
  baselineBuildId: string | null;
  comparison: ComparisonSummary | null;
  /** Why `comparison` is null: NO_BUILD, NO_BASELINE or the comparison error code. */
  comparisonUnavailable: string | null;
  /** Data problems only; suggestions are reported separately. `newCount` is null without a baseline. */
  issues: {
    total: number;
    newCount: number | null;
    byCode: Array<{ code: string; count: number; newCount: number | null }>;
    items: DigestIssue[];
  };
  spreadSuggestions: {
    total: number;
    newCount: number | null;
    items: DigestSuggestion[];
  };
  expiring: {
    withinDays: number;
    total: number;
    items: DigestExpiry[];
    /** Open positions whose expiry is already past: likely missing a closing or expiry row. */
    pastExpiry: number;
    /** Open quantities that could not be attributed to a contract, so their expiry is unknown. */
    unresolved: number;
  };
}
export interface DigestOptions {
  /** Retained build to compare against; defaults to the build before the active one. */
  baseline?: string | undefined;
  /** The user's local day (YYYY-MM-DD); defaults to the server's UTC day. */
  today?: string | undefined;
  now?: Date | undefined;
}

/** The newest restorable build created before `activeId`, if one is retained. */
export function previousRetainedBuild(
  store: Store,
  activeId: string,
): string | null {
  const id = store.db
    .prepare(
      `SELECT b.id FROM builds b
       WHERE b.status IN ('active','stale') AND b.id <> ?
         AND b.rowid < (SELECT rowid FROM builds WHERE id = ?)
       ORDER BY b.rowid DESC LIMIT 1`,
    )
    .pluck()
    .get(activeId, activeId);
  return typeof id === "string" ? id : null;
}

function latestImport(store: Store): ImportDigest["latestImport"] {
  const row = store.db
    .prepare(
      `SELECT id, filename, imported_at AS importedAt FROM imports
       ORDER BY imported_at DESC, rowid DESC LIMIT 1`,
    )
    .get() as ImportDigest["latestImport"] | undefined;
  return row ?? null;
}

function compare(
  store: Store,
  baseline: string | null,
): Pick<ImportDigest, "comparison" | "comparisonUnavailable"> {
  if (baseline === null)
    return { comparison: null, comparisonUnavailable: "NO_BASELINE" };
  try {
    return {
      comparison: compareBuilds(store, baseline, "summary"),
      comparisonUnavailable: null,
    };
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500)
      return { comparison: null, comparisonUnavailable: error.code };
    throw error;
  }
}

/** Issue keys in the baseline build, or null when that build cannot be read. */
function baselineIssueKeys(
  store: Store,
  baseline: string | null,
  unavailable: string | null,
): Set<string> | null {
  if (baseline === null || unavailable === "BUILD_NOT_FOUND") return null;
  try {
    return new Set(loadProjection(store.db, baseline).issues.map((i) => i.key));
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) return null;
    throw error;
  }
}

function issueSection(
  issues: readonly Issue[],
  known: Set<string> | null,
): ImportDigest["issues"] {
  const fresh = known ? issues.filter((i) => !known.has(i.key)) : null;
  const codes = new Map<string, { count: number; newCount: number }>();
  for (const issue of issues) {
    const entry = codes.get(issue.code) ?? { count: 0, newCount: 0 };
    entry.count++;
    if (known && !known.has(issue.key)) entry.newCount++;
    codes.set(issue.code, entry);
  }
  return {
    total: issues.length,
    newCount: fresh ? fresh.length : null,
    byCode: [...codes]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, entry]) => ({
        code,
        count: entry.count,
        newCount: known ? entry.newCount : null,
      })),
    items: (fresh ?? [])
      .slice(0, MAX_ISSUE_ITEMS)
      .map(({ key, code, severity }) => ({ key, code, severity })),
  };
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

function suggestionSection(
  issues: readonly Issue[],
  known: Set<string> | null,
): ImportDigest["spreadSuggestions"] {
  const rows = issues.map((issue): DigestSuggestion => {
    const meta = issue.candidateMetadata ?? {};
    return {
      key: issue.key,
      shape: text(meta.shape),
      underlying: text(meta.underlying),
      expiry: text(meta.expiry),
      currency: text(meta.currency),
      premium: text(meta.premium),
      legCount: Array.isArray(meta.legs) ? meta.legs.length : null,
      isNew: known ? !known.has(issue.key) : null,
    };
  });
  // New suggestions lead; the build's own order is kept within each group.
  const ordered = [
    ...rows.filter((r) => r.isNew === true),
    ...rows.filter((r) => r.isNew !== true),
  ];
  return {
    total: rows.length,
    newCount: known ? rows.filter((r) => r.isNew).length : null,
    items: ordered.slice(0, MAX_SUGGESTION_ITEMS),
  };
}

function expiringSection(
  snapshot: AnalyticsSnapshot,
  asOf: string,
): ImportDigest["expiring"] {
  const open = selectOpenPositions(snapshot, {});
  const start = Date.parse(`${asOf}T00:00:00Z`);
  let pastExpiry = 0;
  const rows: DigestExpiry[] = [];
  for (const row of open.items) {
    const expiry = row.instrument.expiry;
    if (expiry === null || !validDay(expiry)) continue;
    const daysLeft = Math.round(
      (Date.parse(`${expiry}T00:00:00Z`) - start) / DAY_MS,
    );
    if (daysLeft < 0) pastExpiry++;
    else if (daysLeft <= DIGEST_EXPIRY_DAYS)
      rows.push({
        account: row.account,
        currency: row.currency,
        symbol: row.instrument.symbol,
        underlying: underlyingSymbol(row.instrument),
        assetClass: row.instrument.assetClass,
        expiry,
        daysLeft,
        netQuantity: row.netQuantity,
      });
  }
  rows.sort(
    (a, b) =>
      a.expiry.localeCompare(b.expiry) ||
      a.symbol.localeCompare(b.symbol) ||
      a.account.localeCompare(b.account),
  );
  return {
    withinDays: DIGEST_EXPIRY_DAYS,
    total: rows.length,
    items: rows.slice(0, MAX_EXPIRING_ITEMS),
    pastExpiry,
    unresolved: open.unresolved.length + open.unscopedUnresolvedCount,
  };
}

/**
 * What changed with the latest import: the build comparison, new review
 * issues, spread suggestions and positions expiring soon. Composed only from
 * stored data, on one database snapshot.
 */
export function importDigest(
  store: Store,
  options: DigestOptions = {},
): ImportDigest {
  return store.db.transaction((): ImportDigest => {
    const now = options.now ?? new Date();
    const snapshot = readAnalyticsSnapshot(store, now);
    const asOf = options.today ?? now.toISOString().slice(0, 10);
    const baseline =
      snapshot.buildId === null
        ? null
        : (options.baseline ?? previousRetainedBuild(store, snapshot.buildId));
    const compared =
      snapshot.buildId === null
        ? { comparison: null, comparisonUnavailable: "NO_BUILD" }
        : compare(store, baseline);
    const known = baselineIssueKeys(
      store,
      baseline,
      compared.comparisonUnavailable,
    );
    const all = snapshot.projection?.issues ?? [];
    return {
      buildId: snapshot.buildId,
      stale: snapshot.stale,
      generatedAt: snapshot.generatedAt,
      asOf,
      latestImport: latestImport(store),
      baselineBuildId: baseline,
      ...compared,
      issues: issueSection(
        all.filter((i) => !isSuggestionIssue(i)),
        known,
      ),
      spreadSuggestions: suggestionSection(
        all.filter((i) => i.code === SPREAD_CANDIDATE),
        known,
      ),
      expiring: expiringSection(snapshot, asOf),
    };
  })();
}
