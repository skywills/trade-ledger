import { Decimal } from "decimal.js";
import type {
  Allocation,
  Id,
  Issue,
  Projection,
  ReconciliationContext,
  Strategy,
} from "../../shared/domain.js";
import { AppError } from "../../shared/errors.js";
import { loadLifecycleProjection } from "../lifecycles/repository.js";
import type { Store } from "../storage/database.js";
export interface BuildRow {
  id: string;
  ledger_build_id: string;
  decision_watermark: number;
  algorithm_version: string;
  input_hash: string;
  status: string;
  validation_json: string;
  created_at: string;
  finished_at: string | null;
}

export function readBuild(db: Store["db"], id: Id): BuildRow | null {
  const row = db
    .prepare(
      `SELECT id, ledger_build_id, decision_watermark, algorithm_version,
              input_hash, status, validation_json, created_at, finished_at
       FROM builds WHERE id = ?`,
    )
    .get(id) as BuildRow | undefined;
  return row ?? null;
}

export function readActiveBuild(db: Store["db"]): BuildRow | null {
  const row = db
    .prepare(
      `SELECT b.id, b.ledger_build_id, b.decision_watermark, b.algorithm_version,
              b.input_hash, b.status, b.validation_json, b.created_at, b.finished_at
       FROM app_state s
       JOIN builds b ON b.id = s.active_build_id
       WHERE s.singleton = 1`,
    )
    .get() as BuildRow | undefined;
  return row ?? null;
}

function readReasons(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function readCandidateMetadata(
  json: string,
): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== "object" || value === null || Array.isArray(value))
      return undefined;
    const { reconciliation: _reconciliation, ...other } = value as Record<
      string,
      unknown
    >;
    return Object.keys(other).length ? other : undefined;
  } catch {
    return undefined;
  }
}

function readReconciliation(json: string): ReconciliationContext | undefined {
  try {
    const metadata: unknown = JSON.parse(json);
    const record = (value: unknown): value is Record<string, unknown> =>
      typeof value === "object" && value !== null && !Array.isArray(value);
    if (!record(metadata) || !record(metadata.reconciliation)) return undefined;
    const context = metadata.reconciliation;
    const finiteDecimal = (value: unknown): boolean => {
      if (typeof value !== "string") return false;
      try {
        return new Decimal(value).isFinite();
      } catch {
        return false;
      }
    };
    if (
      context.version !== 1 ||
      !Array.isArray(context.owners) ||
      !Array.isArray(context.slices) ||
      typeof context.currency !== "string" ||
      !finiteDecimal(context.brokerPnl) ||
      !finiteDecimal(context.reconstructedPnl) ||
      !context.owners.every(
        (owner: unknown) =>
          record(owner) &&
          (owner.kind === "strategy" || owner.kind === "lifecycle") &&
          typeof owner.id === "string",
      ) ||
      !context.slices.every(
        (slice: unknown) =>
          record(slice) &&
          typeof slice.executionKey === "string" &&
          (slice.role === "open" || slice.role === "close") &&
          typeof slice.quantity === "string" &&
          typeof slice.netCash === "string",
      )
    )
      return undefined;
    return {
      version: 1,
      owners: context.owners.map((owner) => ({
        kind: owner.kind,
        id: owner.id,
      })),
      slices: context.slices.map((slice) => ({
        executionKey: slice.executionKey,
        role: slice.role,
        quantity: slice.quantity,
        netCash: slice.netCash,
      })),
      currency: context.currency,
      brokerPnl: context.brokerPnl as string,
      reconstructedPnl: context.reconstructedPnl as string,
    };
  } catch {
    return undefined;
  }
}

/** Reconstructs a projection from the persisted build tables. */
export function loadProjection(db: Store["db"], buildId: Id): Projection {
  const build = readBuild(db, buildId);
  if (build === null) {
    throw new AppError(
      "BUILD_NOT_FOUND",
      `No build exists for id ${buildId}.`,
      404,
    );
  }

  const viewRows = db
    .prepare(
      `SELECT strategy_id, description, type, currency, opening_date,
              close_date, expiry, expiry_year, status, history_complete,
              opening_amount, broker_pnl, reconstructed_pnl, cashflow,
              reasons_json
       FROM strategy_views WHERE build_id = ? ORDER BY strategy_id`,
    )
    .all(buildId) as Array<{
    strategy_id: string;
    description: string;
    type: string;
    currency: string;
    opening_date: string | null;
    close_date: string | null;
    expiry: string | null;
    expiry_year: number | null;
    status: string;
    history_complete: number;
    opening_amount: string | null;
    broker_pnl: string | null;
    reconstructed_pnl: string | null;
    cashflow: string | null;
    reasons_json: string;
  }>;

  const positionRows = db
    .prepare(
      `SELECT strategy_id, instrument_key, remaining_quantity
       FROM position_views WHERE build_id = ?
       ORDER BY strategy_id, instrument_key`,
    )
    .all(buildId) as Array<{
    strategy_id: string;
    instrument_key: string;
    remaining_quantity: string;
  }>;
  const positionsByStrategy = new Map<string, Strategy["positions"]>();
  for (const row of positionRows) {
    const entries = positionsByStrategy.get(row.strategy_id) ?? [];
    entries.push({
      instrumentKey: row.instrument_key,
      quantity: row.remaining_quantity,
    });
    positionsByStrategy.set(row.strategy_id, entries);
  }

  const strategies: Strategy[] = viewRows.map((row) => ({
    id: row.strategy_id,
    type: row.type,
    currency: row.currency,
    description: row.description,
    openingDate: row.opening_date,
    closeDate: row.close_date,
    expiry: row.expiry,
    expiryYear: row.expiry_year,
    status: row.status as Strategy["status"],
    complete: row.history_complete === 1,
    openingAmount: row.opening_amount,
    cashflow: row.cashflow,
    brokerPnl: row.broker_pnl,
    reconstructedPnl: row.reconstructed_pnl,
    positions: positionsByStrategy.get(row.strategy_id) ?? [],
    reasons: readReasons(row.reasons_json),
  }));

  const allocationRows = db
    .prepare(
      `SELECT sa.strategy_id, tr.logical_transaction_key AS execution_key,
              sa.allocation_role, sa.allocated_quantity, sa.allocated_cash,
              sa.broker_pnl, sa.pnl_estimated, sa.pnl_attribution
       FROM strategy_allocations sa
       JOIN transaction_revisions tr
         ON tr.id = sa.revision_id AND tr.ledger_build_id = sa.ledger_build_id
       WHERE sa.build_id = ?
       ORDER BY sa.strategy_id, tr.logical_transaction_key, sa.allocation_role`,
    )
    .all(buildId) as Array<{
    strategy_id: string;
    execution_key: string;
    allocation_role: string;
    allocated_quantity: string;
    allocated_cash: string | null;
    broker_pnl: string | null;
    pnl_estimated: number;
    pnl_attribution: NonNullable<Allocation["pnlAttribution"]> | null;
  }>;
  const allocations: Allocation[] = allocationRows.map((row) => ({
    strategyId: row.strategy_id,
    executionKey: row.execution_key,
    quantity: row.allocated_quantity,
    netCash: row.allocated_cash ?? "",
    brokerPnl: row.broker_pnl,
    pnlEstimated: row.pnl_estimated === 1,
    ...(row.pnl_attribution === null
      ? {}
      : { pnlAttribution: row.pnl_attribution }),
    role: row.allocation_role as Allocation["role"],
  }));

  const linkRows = db
    .prepare(
      `SELECT source_strategy_id, target_strategy_id, link_type,
              source_references_json
       FROM strategy_links WHERE build_id = ?
       ORDER BY source_strategy_id, target_strategy_id, link_type`,
    )
    .all(buildId) as Array<{
    source_strategy_id: string;
    target_strategy_id: string;
    link_type: string;
    source_references_json: string;
  }>;
  const links: Projection["links"] = linkRows.map((row) => ({
    from: row.source_strategy_id,
    to: row.target_strategy_id,
    type: row.link_type,
    sources: JSON.parse(
      row.source_references_json,
    ) as Projection["links"][number]["sources"],
  }));

  const issues = loadReviewIssues(db, buildId);
  const lifecycles = loadLifecycleProjection(db, buildId);
  return {
    ...(lifecycles ? { lifecycles } : {}),
    ledgerId: build.ledger_build_id,
    watermark: build.decision_watermark,
    strategies,
    allocations,
    links,
    issues,
  };
}

export function loadReviewIssues(db: Store["db"], buildId: Id): Issue[] {
  const issueRows = db
    .prepare(
      `SELECT stable_issue_key, reason, source_references_json, candidate_json, severity
       FROM review_items WHERE build_id = ? ORDER BY stable_issue_key`,
    )
    .all(buildId) as Array<{
    stable_issue_key: string;
    reason: string;
    source_references_json: string;
    candidate_json: string;
    severity: string;
  }>;
  return issueRows.map((row) => {
    const reconciliation = readReconciliation(row.candidate_json);
    const candidateMetadata = readCandidateMetadata(row.candidate_json);
    return {
      key: row.stable_issue_key,
      code: row.reason,
      sources: JSON.parse(row.source_references_json) as Issue["sources"],
      severity: row.severity as Issue["severity"],
      ...(reconciliation ? { reconciliation } : {}),
      ...(candidateMetadata ? { candidateMetadata } : {}),
    };
  });
}
