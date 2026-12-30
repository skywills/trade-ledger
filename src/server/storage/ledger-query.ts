import type Database from "better-sqlite3";
import { Decimal } from "decimal.js";
import type { Execution, Id } from "../../shared/domain.js";
import {
  ACTIVE_HEAD,
  executionFromRow,
  REVISION_COLUMNS,
  type RevisionRow,
  readSources,
} from "./ledger.js";

export const EXECUTION_SORT_KEYS = [
  "date",
  "symbol",
  "currency",
  "quantity",
  "amount",
  "commission",
] as const;
export type ExecutionSortKey = (typeof EXECUTION_SORT_KEYS)[number];

export interface ExecutionFilters {
  /** Case-insensitive substring of the contract symbol or its underlying. */
  search?: string | undefined;
  /** Inclusive ISO trade-date bounds. */
  from?: string | undefined;
  to?: string | undefined;
  assetClass?: string | undefined;
  side?: "buy" | "sell" | undefined;
  action?: Execution["action"] | undefined;
}

export interface ExecutionPageQuery extends ExecutionFilters {
  sort: { key: ExecutionSortKey; direction: "asc" | "desc" };
  limit: number;
  offset: number;
}

export interface ExecutionPage {
  items: Execution[];
  total: number;
  /** Every asset class in the ledger, regardless of the filters applied. */
  assetClasses: string[];
}

const SYMBOL = "json_extract(r.instrument_json, '$.symbol')";
const UNDERLYING = "json_extract(r.instrument_json, '$.underlying')";
const ASSET_CLASS = "json_extract(r.instrument_json, '$.assetClass')";
const QUANTITY = "CAST(r.signed_quantity AS REAL)";

type NumericSortKey = "quantity" | "amount" | "commission";
type TextSortKey = Exclude<ExecutionSortKey, NumericSortKey>;

/**
 * Fixed SQL per sort key: request input only ever selects an entry, it is
 * never interpolated.
 */
const TEXT_SORT_SQL: Record<TextSortKey, string> = {
  date: "r.original_datetime",
  symbol: `${SYMBOL} COLLATE NOCASE`,
  currency: "r.currency",
};
/** Decimal text columns. These are ordered exactly, never through floats. */
const NUMERIC_SORT_COLUMN: Record<NumericSortKey, string> = {
  quantity: "r.signed_quantity",
  amount: "r.net_cash",
  commission: "r.commission",
};

function isNumericSort(key: ExecutionSortKey): key is NumericSortKey {
  return Object.hasOwn(NUMERIC_SORT_COLUMN, key);
}

/** Escapes LIKE wildcards so the search text only ever matches literally. */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

function whereClause(filters: ExecutionFilters): Where {
  const clauses: string[] = [];
  const params: string[] = [];
  const add = (sql: string, ...values: string[]) => {
    clauses.push(sql);
    params.push(...values);
  };
  if (filters.search) {
    const pattern = likePattern(filters.search);
    add(
      `(${SYMBOL} LIKE ? ESCAPE '\\' OR ${UNDERLYING} LIKE ? ESCAPE '\\')`,
      pattern,
      pattern,
    );
  }
  if (filters.from)
    add("substr(r.original_datetime, 1, 10) >= ?", filters.from);
  if (filters.to) add("substr(r.original_datetime, 1, 10) <= ?", filters.to);
  if (filters.assetClass) add(`${ASSET_CLASS} = ?`, filters.assetClass);
  if (filters.side === "buy") add(`${QUANTITY} > 0`);
  if (filters.side === "sell") add(`${QUANTITY} < 0`);
  if (filters.action) add("COALESCE(r.action, 'unknown') = ?", filters.action);
  return {
    sql: clauses.map((clause) => `AND ${clause}`).join("\n         "),
    params,
  };
}

const FROM_ACTIVE = `FROM transaction_revisions r
       JOIN accounts a ON a.id = r.account_id
       WHERE r.ledger_build_id = ? AND ${ACTIVE_HEAD}`;

interface Where {
  sql: string;
  params: string[];
}

interface PageRows {
  rows: RevisionRow[];
  total: number;
}

/** Text and date columns are ordered, counted and sliced by SQLite. */
function textSortedPage(
  db: Database.Database,
  ledgerId: Id,
  where: Where,
  key: TextSortKey,
  query: ExecutionPageQuery,
): PageRows {
  const direction = query.sort.direction === "desc" ? "DESC" : "ASC";
  const rows = db
    .prepare(
      `SELECT ${REVISION_COLUMNS}
       ${FROM_ACTIVE}
         ${where.sql}
       ORDER BY ${TEXT_SORT_SQL[key]} ${direction}, r.logical_transaction_key
       LIMIT ? OFFSET ?`,
    )
    .all(ledgerId, ...where.params, query.limit, query.offset) as RevisionRow[];
  const { total } = db
    .prepare(`SELECT COUNT(*) AS total ${FROM_ACTIVE} ${where.sql}`)
    .get(ledgerId, ...where.params) as { total: number };
  return { rows, total };
}

interface SortCell {
  id: string;
  key: string;
  value: string | null;
}

function compareCells(left: SortCell, right: SortCell, sign: number): number {
  const byKey = left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
  if (left.value === null || right.value === null) {
    if (left.value === right.value) return byKey;
    return left.value === null ? 1 : -1;
  }
  return sign * new Decimal(left.value).cmp(right.value) || byKey;
}

/**
 * Decimal columns are compared exactly: only the id, key and sort value of
 * each matching row are read and ordered here, then the page's full rows are
 * fetched by id. Missing values sort last in both directions.
 */
function numericSortedPage(
  db: Database.Database,
  ledgerId: Id,
  where: Where,
  key: NumericSortKey,
  query: ExecutionPageQuery,
): PageRows {
  const cells = db
    .prepare(
      `SELECT r.id, r.logical_transaction_key AS key,
              ${NUMERIC_SORT_COLUMN[key]} AS value
       ${FROM_ACTIVE}
         ${where.sql}`,
    )
    .all(ledgerId, ...where.params) as SortCell[];
  const sign = query.sort.direction === "desc" ? -1 : 1;
  const ids = [...cells]
    .sort((left, right) => compareCells(left, right, sign))
    .slice(query.offset, query.offset + query.limit)
    .map((cell) => cell.id);
  const rows = db
    .prepare(
      `SELECT ${REVISION_COLUMNS}
       FROM transaction_revisions r
       JOIN accounts a ON a.id = r.account_id
       WHERE r.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids)) as RevisionRow[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    rows: ids.flatMap((id) => byId.get(id) ?? []),
    total: cells.length,
  };
}

/**
 * One page of the active executions of a ledger generation, filtered, sorted
 * and counted over the whole ledger so the controls work across every page.
 * Ties fall back to the ascending logical key so paging is stable.
 */
export function queryExecutions(
  db: Database.Database,
  ledgerId: Id,
  query: ExecutionPageQuery,
): ExecutionPage {
  const where = whereClause(query);
  const { rows, total } = isNumericSort(query.sort.key)
    ? numericSortedPage(db, ledgerId, where, query.sort.key, query)
    : textSortedPage(db, ledgerId, where, query.sort.key, query);
  const classes = db
    .prepare(
      `SELECT DISTINCT ${ASSET_CLASS} AS asset_class ${FROM_ACTIVE}
       ORDER BY asset_class`,
    )
    .all(ledgerId) as Array<{ asset_class: string | null }>;
  const sources = readSources(
    db,
    ledgerId,
    rows.map((row) => row.id),
  );
  return {
    items: rows.map((row) => executionFromRow(row, sources.get(row.id) ?? [])),
    total,
    assetClasses: classes.flatMap((row) =>
      row.asset_class === null ? [] : [row.asset_class],
    ),
  };
}
