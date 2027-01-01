import type { ParsedImport, RawRow } from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import { excludedImportIds } from "../builds/snapshot.js";
import { decisionWatermark, readDecisions } from "../decisions/read.js";
import type { Store } from "../storage/database.js";
import { hasBrokerIdentity } from "./classification.js";
import { parsePosition } from "./position-statement.js";

export interface PositionBackfill {
  source: string;
  target: string | null;
  matched: number;
  positions: number;
}
type Fields = RawRow["fields"];
const owner = (fields: Fields) => fields.ClientAccountID?.trim() ?? "";
const masked = /^[A-Za-z]+[0-9]+X{2,}$/i;
const fits = (mask: string, id: string) =>
  masked.test(mask) &&
  /^[A-Za-z]+[0-9]+$/.test(id) &&
  id.length === mask.length &&
  id.startsWith(mask.replace(/X+$/i, ""));
const signature = (fields: Fields) =>
  JSON.stringify(
    Object.keys(fields)
      .sort()
      .filter((k) => k && k !== "ClientAccountID" && k !== "ExtExecID")
      .map((k) => [k, fields[k]]),
  );
const anchors = (fields: Fields) =>
  ["IBExecID", "TradeID"].flatMap((k) =>
    hasBrokerIdentity(fields[k]) ? [`${k}:${fields[k]?.trim()}`] : [],
  );
export const isPosition = (r: RawRow) =>
  r.kind === "summary" && r.section === "OpenPositions";

// Never alias ledger accounts. A masked statement may borrow an account for
// reporting only if a whole ordered execution section proves the match.
export function positionBackfill(
  store: Store,
  parsed: ParsedImport,
): PositionBackfill | undefined {
  const trades = parsed.rows.filter((r) => r.kind === "execution");
  const positions = parsed.rows.filter(isPosition);
  const sources = new Set(
    parsed.rows
      .filter(
        (r) => r.kind === "execution" || r.kind === "cash" || isPosition(r),
      )
      .map((r) => owner(r.fields)),
  );
  if (!sources.size) return;
  const hasMask = [...sources].some((a) => masked.test(a));
  // Unmasked imports only need this check when a masked ledger exists.
  if (
    !hasMask &&
    !store.db
      .prepare(
        "SELECT 1 FROM import_rows WHERE row_kind='execution' AND upper(json_extract(raw_fields_json,'$.ClientAccountID')) LIKE '%XX' LIMIT 1",
      )
      .get()
  )
    return;
  const excluded = excludedImportIds(
    readDecisions(store, decisionWatermark(store)),
  );
  const rows = (
    store.db
      .prepare(
        `SELECT r.import_id id,r.raw_fields_json raw,
        EXISTS(SELECT 1 FROM json_each(r.parse_errors_json) e WHERE json_extract(e.value,'$.code')='column_count_mismatch') malformed FROM import_rows r JOIN imports i ON i.id=r.import_id WHERE i.status='committed' AND r.row_kind='execution' ORDER BY r.import_id,r.row_number`,
      )
      .all() as { id: string; raw: string; malformed: number }[]
  )
    .filter((r) => !excluded.has(r.id))
    .map((r) => ({
      id: r.id,
      malformed: r.malformed,
      fields: JSON.parse(r.raw) as Fields,
    }));
  const books = new Set(rows.map((r) => owner(r.fields)));
  const source = [...sources].find((s) =>
    [...books].some((t) => fits(s, t) || fits(t, s)),
  );
  if (!source) return;
  const blocked = {
    source,
    target: null,
    matched: 0,
    positions: positions.length,
  };
  if (
    sources.size !== 1 ||
    !masked.test(source) ||
    books.has(source) ||
    !positions.length ||
    !trades.length ||
    parsed.rows.some(
      (r) =>
        r.kind === "quarantine" ||
        (owner(r.fields) !== "" && owner(r.fields) !== source) ||
        r.issues.some(
          (i) => i.severity === "error" || i.code === "column_count_mismatch",
        ) ||
        (r.section === "OpenPositions" &&
          !isPosition(r) &&
          r.kind !== "marker"),
    ) ||
    positions.some((r) => parsePosition(r.fields, false).reason !== null)
  )
    return blocked;
  const ids = new Set(trades.flatMap((r) => anchors(r.fields)));
  if (!ids.size) return blocked;
  const candidates = new Set(
    rows
      .filter(
        (r) =>
          fits(source, owner(r.fields)) &&
          anchors(r.fields).some((id) => ids.has(id)),
      )
      .map((r) => owner(r.fields)),
  );
  const [target] = candidates;
  if (!target || candidates.size !== 1) return blocked;
  const keys = trades.map((r) => signature(r.fields));
  const complete = [...groupBy(rows, (r) => r.id).values()].some(
    (group) =>
      group.length === keys.length &&
      group.every(
        (r, i) =>
          !r.malformed &&
          owner(r.fields) === target &&
          signature(r.fields) === keys[i],
      ),
  );
  return complete
    ? { source, target, matched: keys.length, positions: positions.length }
    : blocked;
}
