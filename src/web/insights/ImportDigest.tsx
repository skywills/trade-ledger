import { useState } from "react";
import { formatCount } from "../../shared/money.js";
import { useJson } from "../api.js";
import { ErrorPanel, Loading, Money } from "../components.js";
import { changeBreakdown } from "../imports/ImportChanges.js";
import { enumLabel } from "../labels.js";
import { Link } from "../navigation.js";
import { AgentDraft } from "./AgentDraft.js";
import {
  type DigestExpiryView,
  type DigestSuggestionView,
  digestPath,
  ImportDigestSchema,
  type ImportDigestView,
} from "./digest-api.js";
import "./import-digest.css";

const plural = (n: number, one: string, many: string) =>
  `${formatCount(n)} ${n === 1 ? one : many}`;

const UNAVAILABLE: Record<string, string> = {
  NO_BUILD: "the journal has not been built yet",
  NO_BASELINE: "there is no earlier build to compare with",
  BUILD_NOT_FOUND: "the earlier build is no longer retained",
  BUILD_CHANGED: "the journal was rebuilt since this import",
  LIFECYCLE_REBUILD_REQUIRED: "one of the builds lacks lifecycle data",
};

function Changes({ digest }: { digest: ImportDigestView }) {
  const { comparison } = digest;
  if (comparison === null)
    return (
      <p>
        Changes unavailable:{" "}
        {UNAVAILABLE[digest.comparisonUnavailable ?? ""] ??
          "the comparison could not be made"}
        .
      </p>
    );
  const breakdown = changeBreakdown(comparison.breakdown);
  return (
    <p>
      {plural(comparison.changedExecutions, "execution", "executions")} changed
      {breakdown ? ` (${breakdown})` : ""} across the whole journal.
    </p>
  );
}

function Issues({ issues }: { issues: ImportDigestView["issues"] }) {
  const summary =
    issues.newCount === null
      ? `${formatCount(issues.total)} open · new count unavailable`
      : `${formatCount(issues.newCount)} new of ${formatCount(issues.total)}`;
  const codes = issues.byCode.filter((c) => (c.newCount ?? c.count) > 0);
  return (
    <>
      <p>
        {summary}
        {issues.total > 0 ? (
          <>
            {" · "}
            <Link to="/review">Open review</Link>
          </>
        ) : null}
      </p>
      {codes.length > 0 && (
        <ul className="digest-list">
          {codes.slice(0, 5).map((c) => (
            <li key={c.code}>
              {enumLabel(c.code)} · {formatCount(c.newCount ?? c.count)}
              {c.newCount === null ? "" : " new"}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Suggestion({ item }: { item: DigestSuggestionView }) {
  return (
    <li>
      {[
        item.underlying ?? "Unknown underlying",
        item.shape ? enumLabel(item.shape) : null,
        item.expiry ? `expires ${item.expiry}` : null,
        item.legCount === null ? null : plural(item.legCount, "leg", "legs"),
      ]
        .filter((part) => part !== null)
        .join(" · ")}
      {item.premium !== null && item.currency !== null ? (
        <>
          {" · "}
          <Money value={item.premium} currency={item.currency} delta />
        </>
      ) : null}
      {item.isNew ? <span className="digest-new"> New</span> : null}
    </li>
  );
}

function Suggestions({
  suggestions,
}: {
  suggestions: ImportDigestView["spreadSuggestions"];
}) {
  if (suggestions.total === 0) return <p>No possible spreads to combine.</p>;
  const more = suggestions.total - suggestions.items.length;
  return (
    <>
      <p>
        {plural(suggestions.total, "possible spread", "possible spreads")}
        {suggestions.newCount === null
          ? ""
          : ` (${formatCount(suggestions.newCount)} new)`}
        . These are suggestions, not errors ·{" "}
        <Link to="/review">Review suggestions</Link>
      </p>
      <ul className="digest-list">
        {suggestions.items.map((item) => (
          <Suggestion key={item.key} item={item} />
        ))}
        {more > 0 && <li className="muted">and {formatCount(more)} more</li>}
      </ul>
    </>
  );
}

const expiresIn = (days: number) =>
  days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;

function ExpiryRow({ row }: { row: DigestExpiryView }) {
  return (
    <li>
      {row.symbol} · {row.netQuantity} · {row.account || "Unknown account"} ·
      expires {row.expiry} ({expiresIn(row.daysLeft)})
    </li>
  );
}

function Expiring({ expiring }: { expiring: ImportDigestView["expiring"] }) {
  const more = expiring.total - expiring.items.length;
  return (
    <>
      {expiring.total === 0 ? (
        <p>Nothing expires in the next {expiring.withinDays} days.</p>
      ) : (
        <ul className="digest-list">
          {expiring.items.map((row) => (
            <ExpiryRow
              key={JSON.stringify([row.account, row.currency, row.symbol])}
              row={row}
            />
          ))}
          {more > 0 && <li className="muted">and {formatCount(more)} more</li>}
        </ul>
      )}
      {expiring.pastExpiry > 0 && (
        <p className="muted">
          {plural(
            expiring.pastExpiry,
            "open position is",
            "open positions are",
          )}{" "}
          past its expiry. A closing or expiry row may be missing.
        </p>
      )}
      {expiring.unresolved > 0 && (
        <p className="muted">
          {plural(expiring.unresolved, "open quantity", "open quantities")}{" "}
          could not be matched to a contract, so expiry is unknown.
        </p>
      )}
    </>
  );
}

/** Journal facts for the agent hand-off: counts and capped lists, no free text. */
export function digestQuestionContext(digest: ImportDigestView) {
  return {
    buildId: digest.buildId,
    stale: digest.stale,
    asOf: digest.asOf,
    baselineBuildId: digest.baselineBuildId,
    comparisonUnavailable: digest.comparisonUnavailable,
    changedExecutions: digest.comparison?.changedExecutions ?? null,
    breakdown: digest.comparison?.breakdown ?? null,
    issues: {
      total: digest.issues.total,
      newCount: digest.issues.newCount,
      byCode: digest.issues.byCode.slice(0, 12),
      newKeys: digest.issues.items.map((i) => i.key),
    },
    spreadSuggestions: {
      total: digest.spreadSuggestions.total,
      newCount: digest.spreadSuggestions.newCount,
      items: digest.spreadSuggestions.items,
    },
    expiring: {
      withinDays: digest.expiring.withinDays,
      total: digest.expiring.total,
      items: digest.expiring.items.slice(0, 10),
      pastExpiry: digest.expiring.pastExpiry,
      unresolved: digest.expiring.unresolved,
    },
  };
}

export function ImportDigestSummary({ digest }: { digest: ImportDigestView }) {
  return (
    <section className="import-digest" aria-label="Import digest">
      <h3>What this import changed</h3>
      <p className="muted">
        {digest.latestImport
          ? `Latest import: ${digest.latestImport.filename}. `
          : ""}
        Worked out from your journal data; no AI model was used.
      </p>
      {digest.stale && (
        <p role="status">
          The journal has changed since its last build, so these figures may be
          out of date. Rebuild to refresh them.
        </p>
      )}
      <dl>
        <div>
          <dt>Changes</dt>
          <dd>
            <Changes digest={digest} />
          </dd>
        </div>
        <div>
          <dt>Review issues</dt>
          <dd>
            <Issues issues={digest.issues} />
          </dd>
        </div>
        <div>
          <dt>Spread suggestions</dt>
          <dd>
            <Suggestions suggestions={digest.spreadSuggestions} />
          </dd>
        </div>
        <div>
          <dt>Expiring within {digest.expiring.withinDays} days</dt>
          <dd>
            <Expiring expiring={digest.expiring} />
          </dd>
        </div>
      </dl>
      <AgentDraft
        label="Ask the agent about this"
        question="Walk me through what this import changed: explain the changed executions, the new review issues, any possible spreads worth combining, and what to do about positions expiring soon. Use get_build_comparison, list_review_issues and get_open_positions_summary to check details before answering."
        context={digestQuestionContext(digest)}
      />
    </section>
  );
}

/**
 * Post-import digest for the import receipt. `baseline` is the build that was
 * active before the import; without it the previous retained build is used.
 */
export function ImportDigest({ baseline }: { baseline?: string }) {
  // One day per mount, so a re-render never changes the request.
  const [path] = useState(() =>
    digestPath(baseline === undefined ? {} : { baseline }),
  );
  const { status, data, error, reload } = useJson(path, ImportDigestSchema);
  if (error)
    return (
      <ErrorPanel
        message="Could not load the import digest. Your import is complete."
        onRetry={reload}
      />
    );
  if (status === "loading" || !data)
    return <Loading label="Summarising this import…" />;
  return <ImportDigestSummary digest={data} />;
}
