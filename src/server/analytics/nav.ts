import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { NavReport } from "../../shared/nav.js";
import { normalizeDate } from "../../shared/timestamps.js";
import { readActiveBuild } from "../builds/read-model.js";
import {
  excludedImportIds,
  retainedNormalizationInputsChanged,
} from "../builds/snapshot.js";
import { decisionWatermark, readDecisions } from "../decisions/read.js";
import { LEDGER_PARSER_VERSION } from "../ledger/normalize.js";
import type { Store } from "../storage/database.js";
import { checkBuild } from "./details.js";
import { Money } from "./performance.js";

type Row = NavReport["rows"][number];
type Source = {
  importId: string;
  rowNumber: number;
  json: string;
  malformed: number;
};
const components = new Set([
  "marktomarket",
  "mtm",
  "realized",
  "changeinunrealized",
  "internalcashtransfers",
  "assettransfers",
  "dividends",
  "withholdingtax",
  "871mwithholding",
  "changeindividendaccruals",
  "interest",
  "changeininterestaccruals",
  "advisorfees",
  "clientfees",
  "otherfees",
  "feesreceivable",
  "commissions",
  "commissionsreceivable",
  "forexcommissions",
  "transactiontax",
  "transactiontaxes",
  "taxreceivables",
  "salestax",
  "softdollars",
  "netforextrading",
  "forextranslation",
  "fxtranslation",
  "linkingadjustments",
  "other",
]);
const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
function amount(raw?: string) {
  const value = raw?.trim();
  if (!value || !/^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    return null;
  return new Money(value.replaceAll(",", "")).toFixed();
}
function statement({ json, importId, rowNumber }: Source): Row | null {
  const fields = JSON.parse(json) as Record<string, string>;
  const account = fields.ClientAccountID?.trim();
  const model = fields.Model?.trim() ?? "";
  const base = (fields.BaseCurrency || fields.CurrencyPrimary)
    ?.trim()
    .toUpperCase();
  const currency = base && /^[A-Z]{3}$/.test(base) ? base : null;
  const from = normalizeDate(fields.FromDate),
    to = normalizeDate(fields.ToDate);
  const opening = amount(fields.StartingValue),
    closing = amount(fields.EndingValue);
  if (
    !account ||
    !from ||
    !to ||
    from > to ||
    opening === null ||
    closing === null
  )
    return null;
  const flows = amount(fields.DepositsWithdrawals);
  const twr = amount(
    (fields.TWR ?? fields.TimeWeightedRateOfReturn)?.trim().replace(/%$/, ""),
  );
  const parts = Object.entries(fields)
    .filter(([name]) => components.has(key(name)))
    .map(([name, raw]) => ({ name, value: amount(raw) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const names = new Set(parts.map((c) => key(c.name)));
  const mixed =
    (names.has("marktomarket") || names.has("mtm")) &&
    (names.has("realized") || names.has("changeinunrealized"));
  const change = new Money(closing).minus(opening);
  const residual =
    flows === null || mixed || parts.some((c) => c.value === null)
      ? null
      : parts
          .reduce((n, c) => n.minus(c.value ?? 0), change.minus(flows))
          .toFixed();
  return {
    account,
    model,
    currency,
    from,
    to,
    opening,
    closing,
    change: change.toFixed(),
    flows,
    twr,
    components: parts,
    residual,
    overlap: false,
    importId,
    rowNumber,
  };
}
export function navReport(store: Store, raw: unknown): NavReport {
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
          EXISTS(SELECT 1 FROM json_each(r.parse_errors_json) AS err WHERE json_extract(err.value,'$.code')='column_count_mismatch') AS malformed
          FROM import_rows r JOIN imports i ON i.id=r.import_id WHERE i.status='committed' AND r.section='ChangeInNAV' AND r.row_kind='summary' ORDER BY r.import_id,r.row_number`,
      )
      .all() as Source[];
    const rows: Row[] = [];
    const rejected: NavReport["rejected"] = [];
    let duplicates = 0;
    const seen = new Set<string>();
    for (const src of sources) {
      if (excluded.has(src.importId)) continue;
      const row = src.malformed ? null : statement(src);
      if (!row) {
        rejected.push({
          importId: src.importId,
          rowNumber: src.rowNumber,
          reason: src.malformed
            ? "Column count mismatch"
            : "Invalid account, dates or NAV values",
        });
        continue;
      }
      if (parsed.data.account && row.account !== parsed.data.account) continue;
      const id = JSON.stringify({
        ...row,
        importId: undefined,
        rowNumber: undefined,
      });
      if (seen.has(id)) {
        duplicates++;
        continue;
      }
      seen.add(id);
      rows.push(row);
    }
    const latest = new Map<string, Row>();
    for (const row of rows.sort((a, b) => a.from.localeCompare(b.from))) {
      const id = JSON.stringify([row.account, row.model]);
      const prior = latest.get(id);
      if (prior && prior.to >= row.from) {
        prior.overlap = true;
        row.overlap = true;
      }
      if (!prior || prior.to < row.to) latest.set(id, row);
    }
    rows.sort((a, b) => b.to.localeCompare(a.to));
    return NavReport.parse({
      invalid: rejected.length,
      rejected,
      duplicates,
      rows,
    });
  })();
}
