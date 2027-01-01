import { PositionCheck } from "../../shared/position-check.js";
import { parseOccSymbol } from "../imports/normalization.js";
import {
  type Contract,
  fallback,
  parsePosition,
} from "../imports/position-statement.js";
import type { Store } from "../storage/database.js";
import { selectOpenPositions } from "./open-positions.js";
import { Money } from "./performance.js";
import { readAnalyticsSnapshot } from "./snapshot.js";
import { readStatements } from "./statement-source.js";

type Statement = PositionCheck["statements"][number];
type Holding = {
  contract: Contract;
  quantity: string;
  rowNumber: number | null;
  strategyIds: string[];
};
function identity(c: Contract) {
  return c.conid
    ? `${c.assetClass} · Conid ${c.conid}`
    : [c.assetClass, c.underlying, c.expiry, c.strike, c.putCall, c.multiplier]
        .filter(Boolean)
        .join(" · ");
}
// A summary can omit Multiplier even when its exact OCC symbol and
// explicit terms agree. This read-only match never assigns IDs to fills.
function comparisonKey(c: Contract) {
  const occ = c.assetClass === "OPT" ? parseOccSymbol(c.symbol) : null;
  if (
    occ &&
    c.underlying &&
    c.expiry === occ.expiry &&
    c.putCall === occ.putCall &&
    c.strike &&
    new Money(c.strike).eq(occ.strike)
  )
    return JSON.stringify([
      "OCC",
      c.symbol,
      c.underlying,
      occ.expiry,
      occ.strike,
      occ.putCall,
    ]);
  return fallback(c);
}
function compare(broker: Holding[], journal: Holding[]) {
  const rows: Statement["rows"] = [];
  const indexes = new Map<string, Holding[]>();
  for (const h of [...broker, ...journal]) {
    const c = h.contract;
    for (const key of [
      c.conid && JSON.stringify([c.assetClass, c.conid]),
      comparisonKey(c),
    ])
      if (key) {
        const list = indexes.get(key) ?? [];
        list.push(h);
        indexes.set(key, list);
      }
  }
  function peers(h: Holding) {
    const c = h.contract;
    const byId = c.conid
      ? (indexes.get(JSON.stringify([c.assetClass, c.conid])) ?? [])
      : [];
    const byTerms = (indexes.get(comparisonKey(c) ?? "") ?? []).filter(
      ({ contract: other }) =>
        (!c.conid || !other.conid) &&
        (c.assetClass !== "OPT" ||
          (c.multiplier && other.multiplier
            ? new Money(c.multiplier).eq(other.multiplier)
            : !!(c.conid || other.conid) &&
              !!(c.multiplier || other.multiplier))),
    );
    return [...new Set([...byId, ...byTerms])].filter((other) => other !== h);
  }
  const used = new Set<Holding>();
  for (const h of [...broker, ...journal]) {
    if (used.has(h)) continue;
    const matches = peers(h);
    const other = matches[0];
    const ambiguous =
      !!other &&
      (matches.length !== 1 ||
        peers(other).length !== 1 ||
        (h.rowNumber === null) === (other.rowNumber === null));
    const pair = ambiguous ? undefined : other;
    if (pair) used.add(pair);
    const b = h.rowNumber !== null ? h : pair;
    const j = h.rowNumber === null ? h : pair;
    const difference =
      j && b ? new Money(j.quantity).minus(b.quantity).toFixed() : null;
    rows.push({
      symbol: h.contract.symbol || h.contract.underlying || "Unknown",
      identity: identity(h.contract),
      broker: b?.quantity ?? null,
      journal: j?.quantity ?? null,
      difference,
      rowNumber: b?.rowNumber ?? null,
      strategyIds: j?.strategyIds ?? [],
      status: ambiguous
        ? "Ambiguous"
        : !b
          ? "Journal only"
          : !j
            ? "Statement only"
            : difference === "0"
              ? "Matched"
              : "Quantity mismatch",
    });
  }
  return rows.sort(
    (a, b) =>
      Number(a.status === "Matched") - Number(b.status === "Matched") ||
      a.symbol.localeCompare(b.symbol),
  );
}
export function positionCheck(store: Store, raw: unknown) {
  return readStatements(store, raw, "OpenPositions", (sources, account) => {
    const snapshot = readAnalyticsSnapshot(store);
    const selection = selectOpenPositions(snapshot, { account });
    const report: PositionCheck = {
      unresolved:
        selection.unresolved.length + selection.unscopedUnresolvedCount,
      statements: [],
      rejected: [],
    };
    const groups = new Map<
      string,
      { statement: Statement; broker: Holding[] }
    >();
    const latest = new Map<string, string>();
    for (const e of snapshot.ledger?.executions ?? [])
      if (e.date > (latest.get(e.account) ?? "")) latest.set(e.account, e.date);
    for (const { importId, rowNumber, json, malformed } of sources) {
      const f = JSON.parse(json) as Record<string, string>;
      const parsed = parsePosition(f, !!malformed);
      if (!malformed && parsed.owner && account && parsed.owner !== account)
        continue;
      if (parsed.reason !== null) {
        report.rejected.push({ importId, rowNumber, reason: parsed.reason });
        continue;
      }
      const { owner, currency, date, quantity, contract } = parsed;
      const key = JSON.stringify([importId, owner, currency, date]);
      const last = latest.get(owner) ?? null;
      const group = groups.get(key) ?? {
        statement: {
          importId,
          account: owner,
          currency,
          date,
          latest: last,
          blocked: !!last && last > date,
          rows: [],
        },
        broker: [] as Holding[],
      };
      group.broker.push({ contract, quantity, rowNumber, strategyIds: [] });
      groups.set(key, group);
    }
    const ids = new Map<string, string[]>();
    for (const c of selection.contributions) {
      const key = JSON.stringify([c.account, c.currency, c.instrumentKey]);
      const list = ids.get(key) ?? [];
      list.push(c.strategyId);
      ids.set(key, list);
    }
    for (const { statement, broker } of groups.values()) {
      if (!statement.blocked) {
        const journal = selection.items
          .filter(
            (i) =>
              i.account === statement.account &&
              i.currency === statement.currency &&
              !new Money(i.netQuantity).isZero(),
          )
          .map((i) => ({
            contract: {
              ...i.instrument,
              conid: i.instrument.conid ?? i.instrument.statementConid ?? null,
            },
            quantity: i.netQuantity,
            rowNumber: null,
            strategyIds:
              ids.get(
                JSON.stringify([i.account, i.currency, i.instrument.key]),
              ) ?? [],
          }));
        statement.rows = compare(broker, journal);
      }
      report.statements.push(statement);
    }
    report.statements.sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        a.account.localeCompare(b.account) ||
        a.currency.localeCompare(b.currency),
    );
    return PositionCheck.parse(report);
  });
}
