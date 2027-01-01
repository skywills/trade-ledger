import { randomUUID } from "node:crypto";
import { AppError } from "../../shared/errors.js";
import { loadProjection, readActiveBuild } from "../builds/read-model.js";
import { retainedNormalizationInputsChanged } from "../builds/snapshot.js";
import { LEDGER_PARSER_VERSION } from "../ledger/normalize.js";
import { readLifecycleAnchors } from "../lifecycles/repository.js";
import { validateLifecycleDecision } from "../lifecycles/validate-decision.js";
import { type Store, write } from "../storage/database.js";
import { loadLedgerSnapshot } from "../storage/ledger.js";
import { groupStrategies } from "../strategies/grouping.js";
import {
  type Decision,
  type DecisionRow,
  decisionWatermark,
  effectiveDecisions,
  readDecisionRow,
  readDecisions,
} from "./read.js";
import { findStrategyId, strategyAnchorKey } from "./registry.js";
import { DECISION_KINDS, DecisionInputSchema, notesInput } from "./schemas.js";

import { validateDecisionInput } from "./validation.js";

export {
  type Decision,
  decisionWatermark,
  effectiveDecisions,
  readDecisions,
  readStrategyMetadata,
  type StrategyMetadata,
} from "./read.js";

/**
 * Appends a retained user decision. The expectedWatermark argument is the
 * current high-water mark observed by the caller; if the database has moved on
 * the call rejects with STALE_INPUT rather than racing the queue. Decisions
 * are immutable, and a reversal is recorded by appending a new decision that
 * supersedes the earlier one. Duplicate requests (same clientRequestId)
 * return the original decision without writing again.
 */
export async function appendDecision(
  store: Store,
  rawInput: unknown,
  expectedWatermark: number,
): Promise<Decision> {
  return write(store, () => {
    if (
      !rawInput ||
      typeof rawInput !== "object" ||
      !("carriedNoteText" in rawInput)
    )
      return appendDecisionInTransaction(store, rawInput, expectedWatermark);

    const parsed = DecisionInputSchema.safeParse(rawInput);
    const text = rawInput.carriedNoteText;
    if (
      !parsed.success ||
      parsed.data.kind !== "group_merge" ||
      parsed.data.payload.legRecords ||
      typeof text !== "string" ||
      !text.length
    )
      throw new AppError(
        "INVALID_INPUT",
        "Carried notes require a combined spread.",
        400,
      );

    const merge = parsed.data;
    const strategyId = merge.payload.chosenStrategyId;
    const clientRequestId = `${merge.clientRequestId}:note`;
    // A lost response may replay both writes. Never attach an unrelated
    // existing note to a new merge or advance past a concurrent decision.
    const existing = store.db.prepare(
      "SELECT kind, payload_json, sequence FROM decisions WHERE client_request_id = ?",
    );
    const prior = existing.get(merge.clientRequestId) as
      | Pick<DecisionRow, "kind" | "payload_json" | "sequence">
      | undefined;
    const note = existing.get(clientRequestId) as typeof prior;
    if (prior || note) {
      if (
        prior?.kind === "group_merge" &&
        note?.kind === "notes" &&
        prior.sequence === note.sequence + 1 &&
        prior.payload_json === JSON.stringify(merge.payload) &&
        note.payload_json === JSON.stringify({ strategyId, text })
      )
        return appendDecisionInTransaction(store, rawInput, expectedWatermark);
      throw new AppError(
        "STALE_INPUT",
        "This request ID was already used for different changes.",
        409,
      );
    }
    appendDecisionInTransaction(
      store,
      notesInput({ strategyId, text, clientRequestId, author: merge.author }),
      expectedWatermark,
    );
    return appendDecisionInTransaction(store, rawInput, expectedWatermark + 1);
  });
}

/** Caller owns the serialized SQLite transaction, including any related proposal state. */
export function appendDecisionInTransaction(
  store: Store,
  rawInput: unknown,
  expectedWatermark: number,
): Decision {
  if (
    typeof rawInput === "object" &&
    rawInput !== null &&
    "kind" in rawInput &&
    typeof rawInput.kind === "string" &&
    !(DECISION_KINDS as readonly string[]).includes(rawInput.kind)
  ) {
    throw new AppError(
      "INVALID_KIND",
      `Unknown decision kind: ${rawInput.kind}`,
      400,
    );
  }
  const parsed = DecisionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      "INVALID_INPUT",
      `Decision input failed validation: ${parsed.error.message}`,
      400,
    );
  }
  const input = parsed.data;
  const current = decisionWatermark(store);
  const existing = store.db
    .prepare(`SELECT id, sequence FROM decisions WHERE client_request_id = ?`)
    .get(input.clientRequestId) as { id: string; sequence: number } | undefined;
  if (existing !== undefined) {
    const row = store.db
      .prepare(
        `SELECT id, sequence, kind, source_refs_json, strategy_ids_json,
                  payload_json, supersedes_id, client_request_id, author, created_at
           FROM decisions WHERE id = ?`,
      )
      .get(existing.id) as DecisionRow;
    return readDecisionRow(row);
  }
  if (
    rawInput &&
    typeof rawInput === "object" &&
    "expectedBuildId" in rawInput
  ) {
    const build = readActiveBuild(store.db);
    if (
      !build ||
      rawInput.expectedBuildId !== build.id ||
      (input.kind === "group_merge" &&
        retainedNormalizationInputsChanged(
          store,
          build.ledger_build_id,
          current,
          LEDGER_PARSER_VERSION,
        ))
    ) {
      throw new AppError(
        "STALE_INPUT",
        "The build or imports changed. Rebuild and refresh Review before continuing.",
        409,
      );
    }
  }
  if (current !== expectedWatermark) {
    throw new AppError(
      "STALE_INPUT",
      `Expected watermark ${expectedWatermark} but current watermark is ${current}.`,
      409,
    );
  }
  validateDecisionInput(store, input, current);
  if (input.kind.startsWith("lifecycle_") || input.kind.startsWith("wheel_")) {
    const build = readActiveBuild(store.db);
    if (!build)
      throw new AppError(
        "LIFECYCLE_REBUILD_REQUIRED",
        "Rebuild before editing lifecycles.",
        409,
      );
    const projection = loadProjection(store.db, build.id);
    if (!projection.lifecycles)
      throw new AppError(
        "LIFECYCLE_REBUILD_REQUIRED",
        "Rebuild before editing lifecycles.",
        409,
      );
    if (
      retainedNormalizationInputsChanged(
        store,
        build.ledger_build_id,
        current,
        LEDGER_PARSER_VERSION,
      )
    )
      throw new AppError(
        "STALE_INPUT",
        "Rebuild after import changes before editing lifecycles.",
        409,
      );
    const ledger = loadLedgerSnapshot(store.db, build.ledger_build_id);
    const history = readDecisions(store, current);
    const prior = effectiveDecisions(history).filter(
      (d) => d.id !== input.supersedesId,
    );
    const origins = groupStrategies(
      ledger,
      prior.filter((d) => d.kind !== "group_merge"),
      (account, openingKeys) =>
        findStrategyId(store, { account, openingKeys }) ??
        strategyAnchorKey({ account, openingKeys }),
    );
    validateLifecycleDecision(
      ledger,
      projection,
      prior,
      {
        id: "__validate__",
        sequence: current + 1,
        kind: input.kind,
        payload: input.payload,
        sources: input.sources,
        strategyIds: input.strategyIds,
        supersedesId: input.supersedesId,
      },
      origins,
      readLifecycleAnchors(store.db),
      history,
    );
  }
  const id = randomUUID();
  const sequence = current + 1;
  store.db
    .prepare(
      `INSERT INTO decisions (
           id, sequence, kind, source_refs_json, strategy_ids_json,
           payload_json, supersedes_id, client_request_id, author, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      sequence,
      input.kind,
      JSON.stringify(input.sources),
      JSON.stringify(input.strategyIds),
      JSON.stringify(input.payload),
      input.supersedesId,
      input.clientRequestId,
      input.author,
      new Date().toISOString(),
    );
  const row = store.db
    .prepare(
      `SELECT id, sequence, kind, source_refs_json, strategy_ids_json,
                payload_json, supersedes_id, client_request_id, author, created_at
         FROM decisions WHERE id = ?`,
    )
    .get(id) as DecisionRow;
  return readDecisionRow(row);
}
