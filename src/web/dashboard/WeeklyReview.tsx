import { useState } from "react";
import type { AnalyticsResponse } from "../../shared/analytics.js";
import { SavedReview } from "../../shared/insights.js";
import { Weekly, weekOf } from "../../shared/weekly.js";
import { requestJson } from "../api.js";
import { Link } from "../navigation.js";
import { localToday } from "./query.js";

export function WeeklyResults({
  report: r,
  buildId,
  account,
  currency,
}: {
  account?: string | undefined;
  currency?: string | undefined;
  report: Weekly;
  buildId: string;
}) {
  const [category, setCategory] = useState("");
  const [state, setState] = useState("");
  const [limit, setLimit] = useState(10);
  const [entryLimit, setEntryLimit] = useState(10);
  const items = r.items.filter(
    (i) =>
      (!category || category === i.category) && (!state || state === i.state),
  );
  const states = ["New", "Outstanding", "Resolved"];
  const { rules } = r;
  const checks = r.entries.flatMap((e) => e.checks);
  const repeats = [
    ...new Set(
      checks
        .filter(
          (c) => c.result === "Fail" && r.previousFailures.includes(c.rule),
        )
        .map((c) => c.rule),
    ),
  ];
  const link = (id: string) =>
    "/strategies/" +
    encodeURIComponent(id) +
    "?expectedBuildId=" +
    encodeURIComponent(buildId);
  return (
    <div className="weekly-results">
      <p>
        Latest trade · {r.latest ?? "Unknown"}{" "}
        {r.stale && " · Build inputs changed"}
      </p>
      {r.cutoffs.length > 1 && (
        <details>
          <summary>Activity by account</summary>
          {r.cutoffs.map((c) => (
            <p key={c.account}>
              {c.account} · {c.date}
            </p>
          ))}
        </details>
      )}
      <p className="dashboard-muted">
        Compared with{" "}
        {r.baseline
          ? new Date(r.baseline).toLocaleString()
          : "no earlier snapshot"}
        . Resolved means the item left the queue. Check the source for the
        reason.
      </p>
      <div className="weekly-controls">
        <label>
          Status
          <select
            value={state}
            onChange={(e) => {
              setState(e.target.value);
              setLimit(10);
            }}
          >
            <option value="">All ({r.items.length})</option>
            {states.map((s) => (
              <option key={s} value={s}>
                {s} ({r.items.filter((i) => i.state === s).length})
              </option>
            ))}
          </select>
        </label>
        <label>
          Exception type
          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setLimit(10);
            }}
          >
            <option value="">All types</option>
            {[...new Set(r.items.map((i) => i.category))].sort().map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      {!items.length && <p>No matching exceptions.</p>}
      {items.slice(0, limit).map((i) => (
        <div key={i.key} className="weekly-row">
          <strong>
            {i.state} · {i.category}
          </strong>
          <Link
            to={
              i.category === "Missing review"
                ? "/dashboard/reports?" +
                  new URLSearchParams({
                    preset: "custom",
                    unit: "strategy",
                    ...weekOf(i.key.slice(5)),
                    ...(account ? { account } : {}),
                    ...(currency ? { currency } : {}),
                  })
                : i.category === "Spread" || i.category === "Connection"
                  ? "/review?" +
                    new URLSearchParams(
                      i.category === "Spread"
                        ? { spread: i.key, expectedBuildId: buildId }
                        : {
                            connection: i.key.slice("call:".length),
                            expectedBuildId: buildId,
                          },
                    )
                  : i.strategyId
                    ? link(i.strategyId)
                    : "/review"
            }
          >
            {i.label.replaceAll("_", " ")}
          </Link>
        </div>
      ))}
      {limit < items.length && (
        <button type="button" onClick={() => setLimit(limit + 20)}>
          Show more exceptions ({items.length - limit})
        </button>
      )}
      <h4>Playbook · {r.version}</h4>
      <p>
        {r.entries.length} entries ·{" "}
        {r.entries.filter((e) => e.pnl === null).length} without a known closing
        result
      </p>
      <p>
        Entry DTE {rules.minDays ?? "Any"} to {rules.maxDays ?? "Any"} · Setups{" "}
        {rules.setups.join(", ") || "Any"} · Pre-entry note{" "}
        {rules.thesis ? "required" : "optional"}
      </p>
      {checks.length > 0 && (
        <p>
          {["Pass", "Fail", "Unknown"]
            .map((s) => `${s} ${checks.filter((c) => c.result === s).length}`)
            .join(" · ")}
        </p>
      )}
      {repeats.length > 0 && (
        <p>Also failed in the previous snapshot · {repeats.join(", ")}</p>
      )}
      {r.entries.slice(0, entryLimit).map((e) => (
        <div key={e.id} className="weekly-row">
          <Link to={link(e.id)}>{e.label}</Link>
          <span>
            {e.checks.map((c) => (
              <span className="weekly-check" key={c.rule}>
                <b>{c.result}</b> · {c.rule} · {c.evidence}
              </span>
            ))}
            P&amp;L {e.pnl ?? "—"}
          </span>
        </div>
      ))}
      {entryLimit < r.entries.length && (
        <button type="button" onClick={() => setEntryLimit(entryLimit + 20)}>
          Show more entries
        </button>
      )}
    </div>
  );
}

export function WeeklyReview({
  data,
  onSave,
  drafts,
}: {
  drafts: Map<string, string>;
  data: AnalyticsResponse;
  onSave: () => void;
}) {
  const { currency, account, basis } = data.filters;
  const [day, setDay] = useState(
    data.filters.from &&
      data.filters.to &&
      weekOf(data.filters.from).to === data.filters.to
      ? data.filters.from
      : (data.options.latestActivityDate ?? localToday()),
  );
  const [min, setMin] = useState(""),
    [max, setMax] = useState(""),
    [setups, setSetups] = useState(""),
    [thesis, setThesis] = useState(false);
  const [result, setResult] = useState<Weekly | null>(null);
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [typed, setTyped] = useState<{ key: string; text: string } | null>(
    null,
  );
  const week = day && /^\d{4}-/.test(day) ? weekOf(day) : null;
  const draftKey = JSON.stringify([
    "weekly",
    week?.from,
    account,
    currency,
    basis,
  ]);
  const notes =
    typed?.key === draftKey ? typed.text : (drafts.get(draftKey) ?? "");
  const filters = { ...week, unit: "strategy", account, currency, basis };
  const buildId = data.buildId;
  if (!currency || !buildId) return null;
  async function run(mode: "load" | "preview" | "save") {
    setBusy(true);
    setMessage("");
    try {
      if (mode === "save" && result) {
        await requestJson("/api/insights/reviews", SavedReview, "POST", {
          buildId,
          filters,
          notes,
          weekly: { rules: result.rules, token: result.token },
        });
        setMessage("Weekly snapshot saved.");
        onSave();
        return;
      }
      setResult(null);
      const rules =
        mode === "load"
          ? undefined
          : {
              minDays: min ? Number(min) : null,
              maxDays: max ? Number(max) : null,
              setups: setups
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean),
              thesis,
            };
      const r = await requestJson("/api/insights/weekly", Weekly, "POST", {
        buildId,
        filters,
        rules,
      });
      if (mode === "load") {
        setMin(r.rules.minDays?.toString() ?? "");
        setMax(r.rules.maxDays?.toString() ?? "");
        setThesis(r.rules.thesis);
        setSetups(r.rules.setups.join(", "));
        setMessage(
          r.baseline
            ? "Loaded the last saved playbook."
            : "No previous playbook for this scope.",
        );
      }
      setResult(r);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Review unavailable.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="dashboard-panel weekly-panel">
      <summary>Weekly exception review</summary>
      <section aria-label="Weekly review">
        <p>
          {account ?? "All accounts"} · {currency} · {basis} · All strategies.
          The queue covers the current build. The playbook checks only
          strategies opened in the selected week.
        </p>
        <fieldset
          disabled={busy}
          onChange={() => {
            setResult(null);
            setMessage("");
          }}
        >
          <legend>Week and entry rules</legend>
          <div className="weekly-controls">
            <label>
              Day in week
              <input
                type="date"
                value={day}
                onChange={(e) => {
                  setDay(e.target.value);
                }}
              />
            </label>
            <label>
              Minimum entry DTE
              <input
                type="number"
                placeholder="Any"
                min="0"
                value={min}
                onChange={(e) => setMin(e.target.value)}
              />
            </label>
            <label>
              Maximum entry DTE
              <input
                type="number"
                placeholder="Any"
                min="0"
                value={max}
                onChange={(e) => setMax(e.target.value)}
              />
            </label>
            <label>
              Allowed setups
              <input
                placeholder="Comma-separated labels"
                value={setups}
                onChange={(e) => setSetups(e.target.value)}
              />
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={thesis}
                  onChange={(e) => setThesis(e.target.checked)}
                />{" "}
                Require a pre-entry thesis note
              </span>
            </label>
          </div>
        </fieldset>
        <p className="dashboard-muted">
          DTE means days to expiry for each option opening. A note dated on or
          after entry cannot establish a pre-entry plan. Setup checks use
          recorded labels.
        </p>
        <p>
          {week?.from} — {week?.to}
        </p>
        <div className="weekly-actions">
          <button
            type="button"
            disabled={busy || !week}
            onClick={() => void run("load")}
          >
            Load previous playbook
          </button>
          <button
            type="button"
            disabled={busy || !week}
            onClick={() => void run("preview")}
          >
            Preview week
          </button>
        </div>
        {result && (
          <>
            {(!result.latest ||
              result.cutoffs.some((c) => c.date < localToday()) ||
              result.stale) && (
              <p className="dashboard-warning">
                Check data freshness. Expiries use the seven days from the
                latest trade in each account. Import recent activity before
                relying on the queue.
              </p>
            )}
            <WeeklyResults
              account={account}
              currency={currency}
              report={result}
              buildId={buildId}
              key={result.token}
            />
            <label>
              Weekly notes
              <textarea
                value={notes}
                maxLength={10000}
                disabled={busy}
                onChange={(e) => {
                  drafts.set(draftKey, e.target.value);
                  setTyped({ key: draftKey, text: e.target.value });
                  setMessage("");
                }}
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void run("save")}
            >
              Save weekly snapshot
            </button>
          </>
        )}
        <p role="status">{busy ? "Working…" : message}</p>
      </section>
    </details>
  );
}
