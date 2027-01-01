import { createHash } from "node:crypto";
import { validDay } from "../../shared/analytics.js";
import { AppError } from "../../shared/errors.js";
import { SavedReview } from "../../shared/insights.js";
import {
  type Rules,
  Weekly,
  WeeklyRequest,
  weekOf,
} from "../../shared/weekly.js";
import {
  readMergedMembers,
  readProjectionTagIndex,
} from "../decisions/merged-metadata.js";
import {
  decisionWatermark,
  effectiveDecisions,
  readDecisions,
} from "../decisions/read.js";
import type { Store } from "../storage/database.js";
import { SPREAD_CANDIDATE } from "../strategies/spread-suggestions.js";
import { checkBuild } from "./details.js";
import { DIGEST_EXPIRY_DAYS } from "./digest.js";
import { selectOpenPositions } from "./open-positions.js";
import { inPeriod, resolveScope, selectedPnl } from "./scope.js";
import { readAnalyticsSnapshot } from "./snapshot.js";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const DAY = 86400000;
const empty: Rules = {
  minDays: null,
  maxDays: null,
  setups: [],
  thesis: false,
};

export function weeklyReview(store: Store, raw: unknown): Weekly {
  return weeklyPreview(store, raw).report;
}
export function weeklyPreview(
  store: Store,
  raw: unknown,
  snapshot = readAnalyticsSnapshot(store),
) {
  const parsed = WeeklyRequest.safeParse(raw);
  if (!parsed.success)
    throw new AppError(
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ?? "Check review settings.",
      400,
    );
  const { buildId, filters: q } = parsed.data;
  checkBuild(snapshot, buildId);
  const { from, to, currency, account } = q;
  const p = snapshot.projection;
  if (
    !p ||
    !from ||
    !to ||
    !currency ||
    q.unit !== "strategy" ||
    weekOf(from).from !== from ||
    weekOf(from).to !== to ||
    Object.keys(q).some(
      (k) =>
        !["unit", "currency", "basis", "account", "from", "to"].includes(k),
    )
  )
    throw new AppError(
      "INVALID_INPUT",
      "Choose a Monday to Sunday week, currency and optional account.",
      400,
    );
  const scope = resolveScope(snapshot, q);
  function latestSnapshot(cutoff: string) {
    const prior = store.db
      .prepare(`SELECT review_json FROM report_reviews
 WHERE json_extract(review_json,'$.weekly.token') IS NOT NULL
 AND json_extract(review_json,'$.review.filters.account') IS ?
 AND json_extract(review_json,'$.review.filters.currency')=?
 AND json_extract(review_json,'$.review.filters.from') < ?
 ORDER BY json_extract(review_json,'$.review.filters.from') DESC,rowid DESC LIMIT 1`)
      .pluck()
      .get(account ?? null, currency, cutoff);
    return typeof prior === "string"
      ? SavedReview.parse(JSON.parse(prior))
      : null;
  }
  const previous = latestSnapshot(to);
  const baseline = previous?.weekly;
  const earlier =
    previous?.review.filters.from === from
      ? latestSnapshot(from)?.weekly
      : baseline;
  const rules = parsed.data.rules ?? baseline?.rules ?? empty;
  const version = hash(rules).slice(0, 12);
  const watermark = decisionWatermark(store);
  const notes = new Map<string, string>();
  for (const d of effectiveDecisions(readDecisions(store, watermark))) {
    if (
      d.kind === "notes" &&
      typeof d.payload.strategyId === "string" &&
      typeof d.payload.text === "string"
    ) {
      if (d.payload.text.trim()) notes.set(d.payload.strategyId, d.createdAt);
      else notes.delete(d.payload.strategyId);
    }
  }
  // Keep the earliest effective evidence across all legs of a retained merge.
  for (const [owner, members] of readMergedMembers(store, p)) {
    for (const id of members) {
      const date = notes.get(id),
        current = notes.get(owner);
      if (date && (!current || date < current)) notes.set(owner, date);
    }
  }
  const tags = readProjectionTagIndex(store, p);
  const ids = new Set(scope.selected.map((s) => s.id));
  const executions = new Map(
    (snapshot.ledger?.executions ?? [])
      .filter(
        (e) => e.currency === currency && (!account || account === e.account),
      )
      .map((e) => [e.key, e]),
  );
  const cutoffs = new Map<string, string>();
  for (const e of executions.values())
    if (validDay(e.date) && e.date > (cutoffs.get(e.account) ?? ""))
      cutoffs.set(e.account, e.date);
  const latest = [...cutoffs.values()].sort().at(-1) ?? null;
  const old = new Map(
    baseline?.items
      .filter((i) => i.state !== "Resolved")
      .map((i) => [i.key, i]),
  );
  const items = new Map<string, Weekly["items"][number]>();
  function add(
    key: string,
    category: string,
    label: string,
    strategyId: string | null,
  ) {
    items.set(key, {
      key,
      label,
      category,
      strategyId,
      state: old.has(key) ? "Outstanding" : "New",
    });
  }
  // A full week with executions is reviewable even if no strategy closed.
  const reviewed = new Set(
    store.db
      .prepare(`SELECT json_extract(review_json,'$.review.filters.from')
 FROM report_reviews
 WHERE json_extract(review_json,'$.review.filters.account') IS ?
 AND json_extract(review_json,'$.review.filters.currency')=?
 AND date(json_extract(review_json,'$.review.filters.from'),'+6 days')=json_extract(review_json,'$.review.filters.to')
 AND NOT EXISTS (SELECT 1 FROM json_each(review_json,'$.review.filters') WHERE key NOT IN ('account','currency','from','to','unit','basis'))`)
      .pluck()
      .all(account ?? null, currency),
  );
  for (const date of new Set([...executions.values()].map((e) => e.date))) {
    if (!validDay(date) || date >= from) continue;
    const week = weekOf(date);
    if (!reviewed.has(week.from))
      add(
        `week:${week.from}`,
        "Missing review",
        `${week.from} — ${week.to}`,
        null,
      );
  }
  const openings = new Map<string, Set<string>>();
  const owners = new Map<string, string>();
  const linked = new Set(
    p.links
      .filter((l) => l.type === "assignment")
      .flatMap((l) =>
        l.sources.map((s) => JSON.stringify([l.from, s.importId, s.rowNumber])),
      ),
  );
  for (const a of p.allocations) {
    const e = executions.get(a.executionKey);
    if (!e || !ids.has(a.strategyId)) continue;
    for (const src of e.sources)
      owners.set(JSON.stringify([src.importId, src.rowNumber]), a.strategyId);
    if (
      e.event === "assignment" &&
      e.instrument.assetClass === "OPT" &&
      !e.sources.some((src) =>
        linked.has(JSON.stringify([a.strategyId, src.importId, src.rowNumber])),
      )
    )
      add(
        `assignment:${e.key}`,
        "Assignment",
        `${e.instrument.symbol} · ${e.date}`,
        a.strategyId,
      );
    if (a.role === "open" && e.instrument.assetClass === "OPT") {
      const terms = openings.get(a.strategyId) ?? new Set<string>();
      const expiry = e.instrument.expiry;
      terms.add(
        expiry && validDay(expiry) && validDay(e.date) && expiry >= e.date
          ? String((Date.parse(expiry) - Date.parse(e.date)) / DAY)
          : "?",
      );
      openings.set(a.strategyId, terms);
    }
  }
  for (const issue of p.issues) {
    if (issue.code === "PENDING_CALL_ATTACHMENT") continue;
    const meta = issue.candidateMetadata;
    const owner = issue.sources
      .map((s) => owners.get(JSON.stringify([s.importId, s.rowNumber])))
      .find(Boolean);
    if (issue.code === SPREAD_CANDIDATE) {
      if (meta?.currency === currency && (!account || meta.account === account))
        add(
          issue.key,
          "Spread",
          [
            meta.underlying,
            meta.shape,
            meta.account,
            meta.openingDate,
            meta.expiry,
            Array.isArray(meta.legs)
              ? meta.legs.map((l) => l.strike + l.putCall).join(" / ")
              : null,
          ]
            .filter(Boolean)
            .join(" · "),
          Array.isArray(meta.strategyIds)
            ? (meta.strategyIds.find((id) => ids.has(id)) ?? null)
            : null,
        );
    } else if (owner)
      add(
        issue.key,
        "Review",
        `${issue.code} · ${issue.sources[0]?.rowNumber ?? ""}`,
        owner,
      );
  }
  for (const s of p.lifecycles?.suggestions ?? []) {
    const call = executions.get(s.callOpening.executionKey);
    if (ids.has(s.callOpening.strategyId))
      add(
        `call:${s.id}`,
        "Connection",
        [
          call?.instrument.symbol || "Call attachment",
          call?.account,
          call?.date,
          call?.instrument.expiry,
          call?.instrument.strike,
          call?.sources[0] && `Row ${call.sources[0].rowNumber}`,
        ]
          .filter(Boolean)
          .join(" · "),
        s.callOpening.strategyId,
      );
  }
  const positions = selectOpenPositions(snapshot, { account, currency });
  const contributor = new Map(
    positions.contributions.map((r) => [
      JSON.stringify([r.account, r.instrumentKey]),
      r.strategyId,
    ]),
  );
  for (const r of positions.items) {
    const expiry = r.instrument.expiry;
    const cutoff = cutoffs.get(r.account);
    if (!cutoff || !expiry || !validDay(expiry)) continue;
    const days = (Date.parse(expiry) - Date.parse(cutoff)) / DAY;
    if (days > DIGEST_EXPIRY_DAYS) continue;
    const key = JSON.stringify([r.account, r.instrument.key]);
    add(
      `expiry:${key}`,
      days < 0 ? "Past expiry" : "Expiring",
      `${r.account} · ${r.instrument.symbol} · ${expiry} (as of ${cutoff})`,
      contributor.get(key) ?? null,
    );
  }
  const entries: Weekly["entries"] = [];
  for (const s of scope.selected) {
    const label = s.description || s.id;
    if (s.status === "closed" && !notes.has(s.id))
      add(`note:${s.id}`, "Missing note", label, s.id);
    if (s.status === "unresolved" || !s.complete)
      add(`incomplete:${s.id}`, "Incomplete", label, s.id);
    if (!inPeriod(s.openingDate, q)) continue;
    const checks: Weekly["entries"][number]["checks"] = [];
    const terms = [...(openings.get(s.id) ?? [])];
    if (rules.minDays !== null || rules.maxDays !== null) {
      const failed = terms.some(
        (t) =>
          t !== "?" &&
          (Number(t) < (rules.minDays ?? 0) ||
            Number(t) > (rules.maxDays ?? Infinity)),
      );
      checks.push({
        rule: "Entry DTE",
        result: failed
          ? "Fail"
          : !terms.length || terms.includes("?")
            ? "Unknown"
            : "Pass",
        evidence: terms.length
          ? `${terms.join(", ")} days`
          : "No option expiry",
      });
    }
    if (rules.setups.length) {
      const setup = tags.get(s.id)?.setup;
      checks.push({
        rule: "Setup",
        result: !setup
          ? "Unknown"
          : rules.setups.includes(setup)
            ? "Pass"
            : "Fail",
        evidence: setup ?? "No setup recorded",
      });
    }
    if (rules.thesis) {
      const date = notes.get(s.id)?.slice(0, 10);
      checks.push({
        rule: "Pre-entry note",
        result: !date
          ? "Fail"
          : s.openingDate && validDay(date) && date < s.openingDate
            ? "Pass"
            : "Unknown",
        evidence: date
          ? `Note ${date} · entry ${s.openingDate}`
          : "No note recorded",
      });
    }
    entries.push({
      id: s.id,
      label,
      checks,
      pnl: s.status === "closed" ? selectedPnl(s, q) : null,
    });
  }
  const current = [...items.values()];
  // Pin the comparison baseline too. Exact save retries return the stored receipt.
  const token = hash([
    buildId,
    q,
    rules,
    watermark,
    snapshot.stale,
    previous?.id,
    earlier?.token,
    current.map(({ key }) => key),
    entries,
  ]);
  for (const [key, i] of old)
    if (!items.has(key)) items.set(key, { ...i, state: "Resolved" });
  const previousFailures = [
    ...new Set(
      (earlier?.version === version ? earlier : undefined)?.entries.flatMap(
        (e) => e.checks.filter((c) => c.result === "Fail").map((c) => c.rule),
      ),
    ),
  ];
  const report = Weekly.parse({
    token,
    version,
    rules,
    latest,
    stale: snapshot.stale,
    cutoffs: [...cutoffs].map(([account, date]) => ({ account, date })),
    baseline: previous?.savedAt ?? null,
    items: [...items.values()],
    entries,
    previousFailures,
  });
  return { report, previous };
}
