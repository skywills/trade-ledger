import { Decimal } from "decimal.js";
import type { Id, LedgerSnapshot, SourceRef } from "../../shared/domain.js";
import { AppError } from "../../shared/errors.js";
import type { Store } from "../storage/database.js";
import { loadLedgerSnapshot } from "../storage/ledger.js";
import { validateProjection } from "../strategies/accounting.js";
import { groupStrategies } from "../strategies/grouping.js";
import { type Decision, effectiveDecisions, readDecisions } from "./read.js";
import { findStrategyId, strategyAnchorKey } from "./registry.js";
import type { DecisionInput } from "./schemas.js";

function activeLedgerBuildId(
  db: import("better-sqlite3").Database,
): string | null {
  const row = db
    .prepare(`SELECT active_build_id AS id FROM app_state WHERE singleton = 1`)
    .get() as { id: string | null } | undefined;
  return row?.id ?? null;
}

function ledgerBuildIdForBuild(
  db: import("better-sqlite3").Database,
  buildId: string | null,
): string | null {
  if (buildId === null) return null;
  const row = db
    .prepare(`SELECT ledger_build_id AS id FROM builds WHERE id = ?`)
    .get(buildId) as { id: string } | undefined;
  return row?.id ?? null;
}

function resolveLedgerBuildId(
  db: import("better-sqlite3").Database,
): string | null {
  return ledgerBuildIdForBuild(db, activeLedgerBuildId(db));
}

interface SourceValidation {
  ok: boolean;
  reason?: string;
}

function findImportRowId(
  db: import("better-sqlite3").Database,
  source: SourceRef,
): string | null {
  const row = db
    .prepare(
      `SELECT id FROM import_rows WHERE import_id = ? AND row_number = ?`,
    )
    .get(source.importId, source.rowNumber) as { id: string } | undefined;
  return row?.id ?? null;
}

function validateSourceAgainstLedger(
  db: import("better-sqlite3").Database,
  source: SourceRef,
): SourceValidation {
  const importRowId = findImportRowId(db, source);
  if (importRowId === null) {
    return { ok: false, reason: `Source row not found` };
  }
  const ledgerBuildId = resolveLedgerBuildId(db);
  if (ledgerBuildId === null) {
    return { ok: false, reason: `No active ledger build` };
  }
  const referenced = db
    .prepare(
      `SELECT 1 FROM transaction_sources ts
       WHERE ts.import_row_id = ?
         AND ts.ledger_build_id = ?
       LIMIT 1`,
    )
    .get(importRowId, ledgerBuildId);
  if (referenced !== undefined) return { ok: true };
  const lotReferenced = db
    .prepare(
      `SELECT 1 FROM lot_details ld
       WHERE ld.import_row_id = ? AND ld.ledger_build_id = ?
       LIMIT 1`,
    )
    .get(importRowId, ledgerBuildId);
  return lotReferenced !== undefined
    ? { ok: true }
    : { ok: false, reason: `Source not referenced by current ledger` };
}

function validateIdentityBindingQuantity(
  db: import("better-sqlite3").Database,
  source: SourceRef,
  expectedQuantity: string,
): SourceValidation {
  const importRowId = findImportRowId(db, source);
  if (importRowId === null) {
    return { ok: false, reason: `Source row not found` };
  }
  const ledgerBuildId = resolveLedgerBuildId(db);
  if (ledgerBuildId === null) {
    return { ok: false, reason: `No active ledger build` };
  }
  const row = db
    .prepare(
      `SELECT signed_quantity FROM transaction_sources ts
       JOIN transaction_revisions tr ON tr.id = ts.revision_id
       WHERE ts.import_row_id = ? AND ts.ledger_build_id = ? LIMIT 1`,
    )
    .get(importRowId, ledgerBuildId) as { signed_quantity: string } | undefined;
  if (row === undefined) return { ok: true };
  return row.signed_quantity === expectedQuantity
    ? { ok: true }
    : {
        ok: false,
        reason: `Source quantity ${row.signed_quantity} does not match decision expected ${expectedQuantity}`,
      };
}

interface AllocationValidation {
  ok: boolean;
  reason?: string;
}

function validateAllocationsAgainstExistingDecisions(
  db: import("better-sqlite3").Database,
  source: SourceRef,
  strategyId: Id,
  supersedesId: Id | null,
): AllocationValidation {
  const conflictRows = db
    .prepare(
      `SELECT id, strategy_ids_json, supersedes_id FROM decisions
       WHERE kind = 'manual_allocation' AND id <> ?`,
    )
    .all(supersedesId ?? "") as Array<{
    id: string;
    strategy_ids_json: string;
    supersedes_id: string | null;
  }>;
  const superseded = new Set<string>();
  for (const row of conflictRows) {
    if (row.supersedes_id !== null) superseded.add(row.supersedes_id);
  }
  const importRowId = findImportRowId(db, source);
  if (importRowId === null) {
    return { ok: false, reason: `Source row not found` };
  }
  for (const row of conflictRows) {
    if (superseded.has(row.id)) continue;
    const strategies = JSON.parse(row.strategy_ids_json) as Id[];
    const payloadMatch = db
      .prepare(`SELECT payload_json FROM decisions WHERE id = ?`)
      .get(row.id) as { payload_json: string } | undefined;
    if (payloadMatch === undefined) continue;
    const payload = JSON.parse(payloadMatch.payload_json) as {
      source?: SourceRef;
      strategyId?: Id;
    };
    if (payload.source?.importId !== source.importId) continue;
    if (payload.source?.rowNumber !== source.rowNumber) continue;
    if (strategies.includes(strategyId)) continue;
    return {
      ok: false,
      reason: `Execution already manually allocated to a different strategy`,
    };
  }
  return { ok: true };
}

/** Build-time conservation codes, most specific first. */
const CONSERVATION_CODES = [
  "ALLOCATION_OVERFLOW",
  "ALLOCATION_SIGN_MISMATCH",
  "ALLOCATION_CASH_MISMATCH",
];

function conservationIssueKeys(
  ledger: LedgerSnapshot,
  decisions: readonly Decision[],
  resolveId: (account: string, openingKeys: string[]) => Id,
): Map<string, string> {
  const issues = validateProjection(
    ledger,
    groupStrategies(ledger, decisions, resolveId),
  );
  return new Map(
    issues
      .filter((issue) => CONSERVATION_CODES.includes(issue.code))
      .map((issue) => [issue.key, issue.code]),
  );
}

/**
 * Rejects a manual allocation the next build would fail on. Every row must
 * name an execution in the active ledger with a non-zero quantity. The
 * decision is then grouped together with the effective retained decisions and
 * checked with the same conservation rules build validation applies, so a
 * decision accepted here cannot turn every later rebuild into a failure.
 * Conservation errors that already exist without this decision are not
 * attributed to it.
 */
function assertConservingAllocations(
  store: Store,
  input: Extract<DecisionInput, { kind: "manual_allocation" }>,
  watermark: number,
): void {
  const ledgerBuildId = resolveLedgerBuildId(store.db);
  if (ledgerBuildId === null) return;
  const ledger = loadLedgerSnapshot(store.db, ledgerBuildId);
  const executionKeys = new Set(ledger.executions.map((e) => e.key));
  for (const row of input.payload.allocations) {
    if (!executionKeys.has(row.executionKey)) {
      throw new AppError(
        "UNKNOWN_EXECUTION",
        `Execution ${row.executionKey} is not in the current ledger.`,
        400,
      );
    }
    if (new Decimal(row.quantity).isZero()) {
      throw new AppError(
        "ALLOCATION_SIGN_MISMATCH",
        `Allocation for execution ${row.executionKey} must have a non-zero quantity.`,
        400,
      );
    }
  }
  const prior = effectiveDecisions(readDecisions(store, watermark)).filter(
    (d) => d.id !== input.supersedesId,
  );
  const candidate: Decision = {
    id: "__validate__",
    sequence: watermark + 1,
    kind: input.kind,
    sources: input.sources,
    strategyIds: input.strategyIds,
    payload: input.payload,
    supersedesId: input.supersedesId,
    clientRequestId: input.clientRequestId,
    author: input.author,
    createdAt: new Date(0).toISOString(),
  };
  const resolveId = (account: string, openingKeys: string[]): Id =>
    findStrategyId(store, { account, openingKeys }) ??
    strategyAnchorKey({ account, openingKeys });
  const before = conservationIssueKeys(ledger, prior, resolveId);
  const after = conservationIssueKeys(ledger, [...prior, candidate], resolveId);
  const introduced = new Set(
    [...after].filter(([key]) => !before.has(key)).map(([, code]) => code),
  );
  const code = CONSERVATION_CODES.find((entry) => introduced.has(entry));
  if (code !== undefined) {
    throw new AppError(
      code,
      `Manual allocation does not conserve the execution quantity, sign or net cash (${code}).`,
      400,
    );
  }
}

interface StrategyDimension {
  account: string;
  currency: string;
}

function strategyDimensions(
  db: import("better-sqlite3").Database,
  strategyId: Id,
): StrategyDimension[] {
  const buildId = activeLedgerBuildId(db);
  if (buildId === null) return [];
  const rows = db
    .prepare(
      `SELECT DISTINCT a.broker_account_id AS account, r.currency AS currency
       FROM strategy_allocations sa
       JOIN transaction_revisions r
         ON r.ledger_build_id = sa.ledger_build_id AND r.id = sa.revision_id
       JOIN accounts a ON a.id = r.account_id
       WHERE sa.build_id = ? AND sa.strategy_id = ?`,
    )
    .all(buildId, strategyId) as StrategyDimension[];
  return rows;
}

function sourceDimensions(
  db: import("better-sqlite3").Database,
  source: SourceRef,
): StrategyDimension[] {
  const rowId = findImportRowId(db, source);
  const buildId = activeLedgerBuildId(db);
  if (rowId === null || buildId === null) return [];
  const ledgerBuildId = resolveLedgerBuildId(db);
  if (ledgerBuildId === null) return [];
  return db
    .prepare(
      `SELECT DISTINCT a.broker_account_id AS account, r.currency AS currency
       FROM transaction_sources ts
       JOIN transaction_revisions r
         ON r.ledger_build_id = ts.ledger_build_id AND r.id = ts.revision_id
       JOIN accounts a ON a.id = r.account_id
       WHERE ts.ledger_build_id = ? AND ts.import_row_id = ?`,
    )
    .all(ledgerBuildId, rowId) as StrategyDimension[];
}

function executionDimensions(
  db: import("better-sqlite3").Database,
  executionKey: string,
): StrategyDimension[] {
  const ledgerBuildId = resolveLedgerBuildId(db);
  if (ledgerBuildId === null) return [];
  return db
    .prepare(
      `SELECT DISTINCT a.broker_account_id AS account, r.currency AS currency
       FROM transaction_revisions r
       JOIN accounts a ON a.id = r.account_id
       WHERE r.ledger_build_id = ? AND r.logical_transaction_key = ?`,
    )
    .all(ledgerBuildId, executionKey) as StrategyDimension[];
}

function assertCompatibleStrategyMembership(
  db: import("better-sqlite3").Database,
  source: SourceRef,
  strategyId: Id,
): void {
  const sourceRows = sourceDimensions(db, source);
  const strategyRows = strategyDimensions(db, strategyId);
  if (sourceRows.length === 0 || strategyRows.length === 0) return;
  const dimensions = new Set(
    [...sourceRows, ...strategyRows].map(
      ({ account, currency }) => `${account}\u0000${currency}`,
    ),
  );
  if (dimensions.size > 1) {
    throw new AppError(
      "INCOMPATIBLE_STRATEGY_MEMBERSHIP",
      `Strategy ${strategyId} cannot include evidence from a different account or currency.`,
      409,
    );
  }
}

function assertCompatibleStrategyMerge(
  db: import("better-sqlite3").Database,
  chosenStrategyId: Id,
  mergedStrategyIds: readonly Id[],
): void {
  const dimensions = new Set<string>();
  for (const strategyId of [chosenStrategyId, ...mergedStrategyIds]) {
    for (const { account, currency } of strategyDimensions(db, strategyId)) {
      dimensions.add(`${account}\u0000${currency}`);
    }
  }
  if (dimensions.size > 1) {
    throw new AppError(
      "INCOMPATIBLE_STRATEGY_MERGE",
      "Strategies from different accounts or currencies cannot be merged.",
      409,
    );
  }
}

function assertValidSource(
  db: import("better-sqlite3").Database,
  source: SourceRef,
): void {
  const result = validateSourceAgainstLedger(db, source);
  if (!result.ok) {
    throw new AppError(
      "INVALID_SOURCE",
      result.reason ?? "Invalid source",
      400,
    );
  }
}

export function validateDecisionInput(
  store: Store,
  input: DecisionInput,
  watermark: number,
): void {
  if (input.supersedesId !== null) {
    const target = store.db
      .prepare(`SELECT sequence FROM decisions WHERE id = ?`)
      .get(input.supersedesId) as { sequence: number } | undefined;
    if (target === undefined) {
      throw new AppError(
        "STALE_INPUT",
        `Supersede target ${input.supersedesId} does not exist.`,
        400,
      );
    }
    if (target.sequence >= watermark + 1) {
      throw new AppError(
        "STALE_INPUT",
        `Supersede target sequence ${target.sequence} is not earlier than the new decision.`,
        400,
      );
    }
  }
  switch (input.kind) {
    case "spread_dismissal_withdrawal": {
      const target = effectiveDecisions(readDecisions(store, watermark)).find(
        (d) => d.id === input.supersedesId,
      );
      if (
        target?.kind !== "rejection" ||
        target.payload.evidenceHash !== input.payload.evidenceHash
      )
        throw new AppError(
          "STALE_INPUT",
          "This spread dismissal is no longer active.",
          409,
        );
      break;
    }
    case "identity_binding":
      assertValidSource(store.db, input.payload.source);
      {
        const quantityCheck = validateIdentityBindingQuantity(
          store.db,
          input.payload.source,
          input.payload.expectedQuantity,
        );
        if (!quantityCheck.ok) {
          throw new AppError(
            "INVALID_SOURCE",
            quantityCheck.reason ?? "Invalid source quantity",
            400,
          );
        }
      }
      break;
    case "manual_allocation":
      assertValidSource(store.db, input.payload.source);
      {
        const dimensionRows = [
          ...sourceDimensions(store.db, input.payload.source),
          ...strategyDimensions(store.db, input.payload.strategyId),
          ...input.payload.allocations.flatMap((allocation) =>
            executionDimensions(store.db, allocation.executionKey),
          ),
        ];
        const dimensions = new Set(
          dimensionRows.map(
            ({ account, currency }) => `${account}\u0000${currency}`,
          ),
        );
        if (dimensions.size > 1) {
          throw new AppError(
            "INCOMPATIBLE_STRATEGY_MEMBERSHIP",
            `Strategy ${input.payload.strategyId} cannot include evidence from a different account or currency.`,
            409,
          );
        }
      }
      {
        const allocationCheck = validateAllocationsAgainstExistingDecisions(
          store.db,
          input.payload.source,
          input.payload.strategyId,
          input.supersedesId,
        );
        if (!allocationCheck.ok) {
          throw new AppError(
            "ALLOCATION_CONFLICT",
            allocationCheck.reason ?? "Allocation conflict",
            409,
          );
        }
      }
      assertConservingAllocations(store, input, watermark);
      break;
    case "group_explicit":
      assertValidSource(store.db, input.payload.source);
      assertCompatibleStrategyMembership(
        store.db,
        input.payload.source,
        input.payload.strategyId,
      );
      break;
    case "group_merge":
      assertCompatibleStrategyMerge(
        store.db,
        input.payload.chosenStrategyId,
        input.payload.mergedStrategyIds,
      );
      break;
    case "lifecycle":
      assertValidSource(store.db, input.payload.sourceRef);
      assertValidSource(store.db, input.payload.targetRef);
      break;
    default:
      break;
  }
}
