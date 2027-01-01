import { Decimal } from "decimal.js";
import type {
  Execution,
  Issue,
  RawRow,
  SourceRef,
} from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import { hasBrokerIdentity } from "../imports/classification.js";
import { parseOccSymbol } from "../imports/normalization.js";
import { fallback, parsePosition } from "../imports/position-statement.js";
import type { Candidate } from "./identity.js";

type Row = RawRow & { id: string; importId: string };
const malformed = (r: Row) =>
  r.issues.some((i) => i.code === "column_count_mismatch");
const strong = (r: Row) =>
  hasBrokerIdentity(r.fields.TradeID) || hasBrokerIdentity(r.fields.IBExecID);
function signature(rows: Row[], trade = false) {
  return JSON.stringify(
    rows.map((row) =>
      Object.entries(row.fields)
        .filter(([name]) => name && (!trade || name !== "Conid"))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  );
}

/** An exact ordered replay is supplemental evidence, including id-less rows
 * in accounts anchored by a broker ID. A new position section can also
 * supplement a unique original trade section without adding trade Conids. */
export function replayPlan(rows: Row[]) {
  const aliases = new Map<string, SourceRef>();
  const skip = new Set<string>();
  const files = [...groupBy(rows, (r) => r.importId).values()]
    .map((file) => ({
      file,
      trades: file.filter((r) => r.kind === "execution"),
    }))
    .filter((f) => f.trades.length && !f.trades.some(malformed));
  for (const group of groupBy(files, (f) =>
    signature(f.trades, true),
  ).values()) {
    if (group.length < 2) continue;
    const original = group.filter((f) =>
      f.trades.every((r) => !r.fields.Conid?.trim()),
    );
    const plain = group.filter(
      (f) => !f.file.some((r) => r.section === "OpenPositions"),
    );
    const base =
      original.length === 1 &&
      !original[0]?.file.some((r) => r.section === "OpenPositions")
        ? original[0]
        : plain.length === 1 || (plain.length === 0 && original.length === 1)
          ? (plain[0] ?? original[0])
          : undefined;
    if (!base) continue;
    const anchors = new Set(
      base.trades.filter(strong).map((r) => r.fields.ClientAccountID),
    );
    if (base.trades.some((r) => !anchors.has(r.fields.ClientAccountID)))
      continue;
    for (const other of group) {
      if (other === base) continue;
      other.trades.forEach((row, i) => {
        const source = base.trades[i];
        if (source && !strong(row))
          aliases.set(row.id, {
            importId: source.importId,
            rowNumber: source.rowNumber,
          });
      });
      for (const kind of ["cash", "lot"]) {
        const prior = base.file.filter((r) => r.kind === kind);
        const repeated = other.file.filter((r) => r.kind === kind);
        if (
          prior.length &&
          !repeated.some(malformed) &&
          signature(prior) === signature(repeated)
        )
          for (const row of repeated) skip.add(row.id);
      }
    }
  }
  return { aliases, skip };
}

export function weakOverlap(
  candidates: Candidate[],
  supplement?: string,
): Issue[] {
  const unanchored = candidates.filter((c) => !c.replayOf);
  const issues: Issue[] = [];
  for (const group of groupBy(unanchored, ({ execution: e }) =>
    JSON.stringify([
      e.account,
      e.currency,
      e.instrument.assetClass,
      e.instrument.symbol,
      e.rawDateTime,
      new Decimal(e.quantity).toFixed(),
    ]),
  ).values()) {
    if (
      group.length < 2 ||
      !group.some(
        (c) =>
          !c.execution.brokerIds.TradeID && !c.execution.brokerIds.IBExecID,
      )
    )
      continue;
    const ids = new Set(group.map((c) => c.execution.instrument.conid));
    if (
      (ids.size < 2 && !group.some((c) => c.source.importId === supplement)) ||
      new Set(group.map((c) => c.source.importId)).size < 2
    )
      continue;
    const first = group[0]?.source;
    issues.push({
      key: `ledger:unanchored_overlap:${first?.importId}:${first?.rowNumber}`,
      code: "unanchored_overlap",
      severity: "error",
      sources: group.map((c) => c.source),
    });
  }
  return issues;
}

// A dated holding cannot establish the identity of a previous round trip.
// Work in whole trade days. If the remaining lot ownership is uncertain
// (partial exits or same-day churn), leave it to read-only reconciliation.
function openOnly(group: Execution[], quantity: string) {
  let net = new Decimal(0);
  const open: Execution[] = [];
  const days = groupBy(group, (e) => e.date);
  for (const date of [...days.keys()].sort()) {
    for (const fill of days.get(date) ?? []) {
      net = net.plus(fill.quantity);
      open.push(fill);
    }
    if (net.isZero()) open.length = 0;
  }
  return net.eq(quantity) &&
    open.every(
      (e) =>
        e.action === "open" &&
        new Decimal(e.quantity).isNegative() === net.isNegative(),
    )
    ? open
    : [];
}

/** Preserve legacy keys used in decisions. Only propagate a unique, scoped
 * identity. Statement evidence applies to open contracts at a current cutoff. */
export function enrichContracts(executions: Execution[], rows: Row[]) {
  const scoped = (account: string, currency: string, terms: string) =>
    JSON.stringify([account, currency, terms]);
  const latest = new Map<string, string>();
  const matches = new Map<string, Execution[]>();
  const occKeys = new Map<string, string | null>();
  const identities = new Map<string, string | null>();
  function record(index: Map<string, string | null>, id: string, key: string) {
    index.set(id, index.has(id) && index.get(id) !== key ? null : key);
  }
  for (const e of executions) {
    if ((latest.get(e.account) ?? "") < e.date) latest.set(e.account, e.date);
    const terms = fallback(e.instrument);
    if (!terms) continue;
    const key = scoped(e.account, e.currency, terms);
    const i = e.instrument;
    if (i.conid)
      record(identities, scoped(e.account, e.currency, i.conid), key);
    if (i.assetClass === "OPT") {
      const occ = parseOccSymbol(i.symbol);
      if (
        occ &&
        occ.expiry === i.expiry &&
        occ.putCall === i.putCall &&
        i.strike &&
        new Decimal(i.strike).eq(occ.strike)
      ) {
        record(occKeys, scoped(e.account, e.currency, i.symbol), key);
      }
    }
    const group = matches.get(key) ?? [];
    group.push(e);
    matches.set(key, group);
  }
  const reported = new Map<string, Map<string, string[]>>();
  const quantities = new Map<string, Set<string>>();
  for (const r of rows) {
    if (r.section !== "OpenPositions") continue;
    const p = parsePosition(r.fields, malformed(r));
    if (
      p.reason !== null ||
      !p.contract.conid ||
      p.date < (latest.get(p.owner) ?? "")
    )
      continue;
    const terms = fallback(p.contract);
    let key = terms ? scoped(p.owner, p.currency, terms) : null;
    // A seven-column report can omit separate option terms. Require an
    // exact OCC symbol with exactly one complete, consistent ledger contract.
    if (!key && p.contract.assetClass === "OPT") {
      key = occKeys.get(scoped(p.owner, p.currency, p.contract.symbol)) ?? null;
      const i = key ? matches.get(key)?.[0]?.instrument : null;
      if (
        !i ||
        (p.contract.underlying && p.contract.underlying !== i.underlying) ||
        (r.fields.Expiry?.trim() && p.contract.expiry !== i.expiry) ||
        (r.fields["Put/Call"]?.trim() && p.contract.putCall !== i.putCall) ||
        (r.fields.Strike?.trim() &&
          (!p.contract.strike ||
            !i.strike ||
            !new Decimal(i.strike).eq(p.contract.strike))) ||
        (r.fields.Multiplier?.trim() &&
          (!p.contract.multiplier ||
            !i.multiplier ||
            !new Decimal(i.multiplier).eq(p.contract.multiplier)))
      )
        continue;
    }
    if (!key) continue;
    record(identities, scoped(p.owner, p.currency, p.contract.conid), key);
    const amounts = quantities.get(key) ?? new Set<string>();
    amounts.add(p.quantity);
    quantities.set(key, amounts);
    const byReport = reported.get(key) ?? new Map<string, string[]>();
    const report = JSON.stringify([r.importId, p.date]);
    const ids = byReport.get(report) ?? [];
    ids.push(p.contract.conid);
    byReport.set(report, ids);
    reported.set(key, byReport);
  }
  for (const [key, group] of matches) {
    const known = new Set(
      group.flatMap((e) => (e.instrument.conid ? [e.instrument.conid] : [])),
    );
    const legacy = group.find((e) => !e.instrument.key.startsWith("conid:"));
    if (!legacy || known.size > 1) continue;
    const evidence = [...(reported.get(key)?.values() ?? [])];
    const brokerIds = new Set(evidence.flat());
    const direct = [...known][0];
    if (
      !direct &&
      (brokerIds.size !== 1 ||
        evidence.some((ids) => ids.length !== 1) ||
        quantities.get(key)?.size !== 1)
    )
      continue;
    const conid = direct ?? [...brokerIds][0];
    if (
      !conid ||
      (!direct &&
        identities.get(scoped(legacy.account, legacy.currency, conid)) !== key)
    )
      continue;
    const eligible = direct
      ? group
      : openOnly(group, [...(quantities.get(key) ?? [])][0] ?? "0");
    for (const e of eligible) {
      e.instrument = direct
        ? { ...e.instrument, conid, key: legacy.instrument.key }
        : { ...e.instrument, statementConid: conid };
    }
  }
}
