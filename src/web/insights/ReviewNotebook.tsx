import { useState } from "react";
import type { AnalyticsResponse } from "../../shared/analytics.js";
import {
  ReviewHistory,
  ReviewInput,
  SavedReview,
} from "../../shared/insights.js";
import { requestJson, useJson } from "../api.js";
import { WeeklyResults } from "../dashboard/WeeklyReview.js";
import { assetClassLabel, enumLabel } from "../labels.js";
import { Link } from "../navigation.js";
import { AgentDraft } from "./AgentDraft.js";

const path = "/api/insights/reviews";
const initial = {
  thesis: "",
  exit: "",
  mistake: "",
  tags: "",
  discipline: "unrated",
};
function FrozenReview({ id }: { id: string }) {
  const { data, error, reload } = useJson(
    `${path}/${encodeURIComponent(id)}`,
    SavedReview,
  );
  if (error)
    return (
      <button type="button" onClick={reload}>
        Retry frozen review
      </button>
    );
  if (!data?.weekly) return <p>Loading snapshot…</p>;
  return (
    <WeeklyResults
      account={data.review.filters.account}
      currency={data.review.filters.currency}
      report={data.weekly}
      buildId={data.review.buildId}
    />
  );
}
function WeeklyHistory({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Frozen weekly review</summary>
      {open && <FrozenReview id={id} />}
    </details>
  );
}
function History() {
  const [page, setPage] = useState(1);
  const { data, error, reload } = useJson(
    `${path}?pageSize=10&page=${page}`,
    ReviewHistory,
  );
  if (error)
    return (
      <button type="button" onClick={reload}>
        Retry review history
      </button>
    );
  if (!data) return null;
  return (
    <details>
      <summary>Saved reviews ({data.total})</summary>
      <p>
        Newest first across all report scopes. Opening a scope uses the current
        build.
      </p>
      {data.items.map(({ id, savedAt, review, closed, pnl, missing }) => {
        const q = new URLSearchParams();
        for (const [key, v] of Object.entries(review.filters))
          if (v) q.set(key, v);
        if (!q.has("from") && !q.has("to")) q.set("preset", "all");
        const f = review.filters;
        return (
          <article className="card" key={id}>
            <h4>
              {f.from ?? "Start"} — {f.to ?? "Latest"} ·{" "}
              {f.account ?? "All accounts"} · {f.currency} ·{" "}
              {enumLabel(f.basis)} · {enumLabel(f.unit)}
            </h4>
            <p className="muted">
              {new Date(savedAt).toLocaleString()} · Build {review.buildId} ·{" "}
              {closed} closed · P&amp;L {pnl ?? "—"} · {missing} missing
            </p>
            <p>
              {[
                f.symbol,
                f.underlying,
                f.strategyType && enumLabel(f.strategyType),
                f.assetClass && assetClassLabel(f.assetClass),
                f.campaignId,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="saved-text">{review.notes}</p>
            {review.thesis && <p>Thesis · {review.thesis}</p>}
            {review.exit && <p>Exit · {review.exit}</p>}
            {review.mistake && <p>Mistake · {review.mistake}</p>}
            <p>
              Discipline · {review.discipline}{" "}
              {review.tags.map((tag) => ` #${tag}`).join("")}
            </p>
            {review.weekly && <WeeklyHistory id={id} />}
            <Link to={`/dashboard/reports?${q}`}>Open report scope</Link>
          </article>
        );
      })}
      {page > 1 && (
        <button type="button" onClick={() => setPage(page - 1)}>
          Newer reviews
        </button>
      )}
      {page * 10 < data.total && (
        <button type="button" onClick={() => setPage(page + 1)}>
          Older reviews
        </button>
      )}
      {data.items.length > 0 && (
        <AgentDraft
          label="Draft review comparison"
          question="Compare the saved reviews on this page. Identify recurring mistakes and evidence of strategy discipline. Cite dates and builds. Keep currencies and reporting scopes distinct."
          context={data.items}
        />
      )}
    </details>
  );
}
export function ReviewNotebook({
  data,
  notes,
  drafts,
  scope,
  historyVersion = 0,
}: {
  historyVersion?: number;
  data: AnalyticsResponse;
  notes: string;
  drafts: Map<string, string>;
  scope: string;
}) {
  const key = `fields:${scope}`;
  const [fields, setFields] = useState<typeof initial>(
    () => JSON.parse(drafts.get(key) ?? "null") ?? initial,
  );
  const revision = JSON.stringify([notes, fields]);
  const [receipt, setReceipt] = useState({ revision: "", message: "" });
  const setMessage = (message: string) => setReceipt({ revision, message });
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState(0);
  function update(name: keyof typeof fields, value: string) {
    const next = { ...fields, [name]: value };
    setFields(next);
    drafts.set(key, JSON.stringify(next));
    setMessage("");
  }
  async function save() {
    const review = ReviewInput.safeParse({
      buildId: data.buildId,
      filters: data.filters,
      notes,
      ...fields,
      tags: [
        ...new Set(
          fields.tags
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ],
    });
    if (!review.success) {
      setMessage(review.error.issues[0]?.message ?? "Check review fields.");
      return;
    }
    setSaving(true);
    try {
      await requestJson(path, SavedReview, "POST", review.data);
      setMessage("Review saved.");
      setVersion((v) => v + 1);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not save review.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="insights notebook">
      <div className="review-fields">
        {(
          [
            ["thesis", "Trade thesis"],
            ["exit", "Exit rationale"],
            ["mistake", "Mistake category"],
            ["tags", "Tags, separated by commas"],
          ] as const
        ).map(([name, label]) => (
          <label key={name}>
            {label}
            <input
              maxLength={1500}
              value={fields[name]}
              onChange={(e) => update(name, e.target.value)}
            />
          </label>
        ))}
        <label>
          Strategy discipline
          <select
            value={fields.discipline}
            onChange={(e) => update("discipline", e.target.value)}
          >
            <option value="unrated">Not rated</option>
            <option value="followed">Followed plan</option>
            <option value="partial">Partly followed</option>
            <option value="missed">Missed plan</option>
          </select>
        </label>
      </div>
      <p>
        <button
          type="button"
          disabled={saving || !data.buildId}
          onClick={() => void save()}
        >
          Save review
        </button>{" "}
        <AgentDraft
          label="Draft report question"
          question="Summarize this trading period, including coverage and performance by strategy. Cite the build and scope, and identify questions for the next review."
          context={{
            buildId: data.buildId,
            scope: data.filters,
            performance: data.performance,
            quality: data.quality,
            notes,
            ...fields,
            strategies: data.byStrategyType,
          }}
        />
      </p>
      <p role="status">
        {receipt.revision === revision ? receipt.message : ""}
      </p>
      <History key={`${version}:${historyVersion}`} />
    </div>
  );
}
