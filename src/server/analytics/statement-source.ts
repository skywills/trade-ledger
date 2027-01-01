import { z } from "zod";
import { AppError } from "../../shared/errors.js";

import { readActiveBuild } from "../builds/read-model.js";
import {
  excludedImportIds,
  retainedNormalizationInputsChanged,
} from "../builds/snapshot.js";
import { decisionWatermark, readDecisions } from "../decisions/read.js";
import { LEDGER_PARSER_VERSION } from "../ledger/normalize.js";
import type { Store } from "../storage/database.js";
import { checkBuild } from "./details.js";

export type Source = {
  importId: string;
  rowNumber: number;
  json: string;
  malformed: number;
  positionTarget?: string | null;
};
export function readStatements<T>(
  store: Store,
  raw: unknown,
  section: "ChangeInNAV" | "OpenPositions",
  consume: (sources: Source[], account: string | undefined) => T,
): T {
  const parsed = z
    .object({
      expectedBuildId: z.string().min(1),
      account: z.string().min(1).optional(),
    })
    .strict()
    .safeParse(raw);
  if (!parsed.success)
    throw new AppError(
      "INVALID_INPUT",
      "Supply the expected build and optional account.",
      400,
    );
  return store.db.transaction(() => {
    const build = readActiveBuild(store.db);
    checkBuild({ buildId: build?.id ?? null }, parsed.data.expectedBuildId);
    if (
      !build ||
      retainedNormalizationInputsChanged(
        store,
        build.ledger_build_id,
        decisionWatermark(store),
        LEDGER_PARSER_VERSION,
      )
    )
      throw new AppError(
        "STALE_INPUT",
        "Rebuild after import changes to see account statements.",
        409,
      );
    const excluded = excludedImportIds(
      readDecisions(store, build.decision_watermark),
    );
    const sources = store.db
      .prepare(
        `SELECT r.import_id AS importId,r.row_number AS rowNumber,r.raw_fields_json AS json,
          CASE WHEN json_valid(i.capability_json) THEN json_extract(i.capability_json,'$.positionBackfill.target') END AS positionTarget,
          EXISTS(SELECT 1 FROM json_each(r.parse_errors_json) AS err WHERE json_extract(err.value,'$.code')='column_count_mismatch') AS malformed
          FROM import_rows r JOIN imports i ON i.id=r.import_id WHERE i.status='committed' AND r.section=? AND r.row_kind='summary' ORDER BY r.import_id,r.row_number`,
      )
      .all(section) as Source[];
    return consume(
      sources.filter((src) => !excluded.has(src.importId)),
      parsed.data.account,
    );
  })();
}
