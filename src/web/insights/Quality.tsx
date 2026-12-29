import type { ReactNode } from "react";
import { useState } from "react";
import { z } from "zod";
import { QualitySchema } from "../../shared/insights.js";
import { useJson } from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { Verify } from "../maintenance/BackupsPanel.js";
import { Link } from "../navigation.js";
import { AgentDraft } from "./AgentDraft.js";
import { Sources } from "./Evidence.js";

function Findings<T>({
  title,
  items,
  render,
}: {
  title: string;
  items: T[];
  render: (item: T) => ReactNode;
}) {
  const [limit, setLimit] = useState(25);
  return (
    <details>
      <summary>
        {title} ({items.length})
      </summary>
      <ul>
        {items.slice(0, limit).map((item) => (
          <li key={JSON.stringify(item)}>{render(item)}</li>
        ))}
      </ul>
      {items.length > limit && (
        <button type="button" onClick={() => setLimit(limit + 25)}>
          Show more
        </button>
      )}
    </details>
  );
}
const Backups = z.object({
  archives: z.array(z.object({ id: z.string(), createdAt: z.string() })),
});
function BackupCheck() {
  const history = useJson("/api/maintenance/backups", Backups);
  const recent = history.data?.archives[0];
  return (
    <p>
      {recent ? (
        <>
          Latest completed backup ·{" "}
          {new Date(recent.createdAt).toLocaleString()}{" "}
          <Verify id={recent.id} />
        </>
      ) : history.error ? (
        "Backup history unavailable."
      ) : history.data ? (
        "No completed backup on file."
      ) : (
        "Checking backups…"
      )}{" "}
      <Link to="/maintenance">Manage backups</Link>
    </p>
  );
}
function Results() {
  const { data, error, reload } = useJson(
    "/api/insights/quality",
    QualitySchema,
  );
  if (error) return <ErrorPanel message={error.message} onRetry={reload} />;
  if (!data) return <Loading label="Checking evidence…" />;
  if (!data.buildId) return <p>Build a journal to check its evidence.</p>;
  return (
    <>
      <p>
        Build {data.buildId}
        {data.stale ? " · Stale, rebuild for current imports" : ""}
      </p>
      <p className="muted">
        Includes all accounts and dates. Overlapping evidence and missing
        amounts on opening fills may be expected.
      </p>
      <Findings
        title="Build issues and quarantines"
        items={data.issues}
        render={(i) => (
          <>
            {i.code} <Sources rows={i.sources} />
          </>
        )}
      />
      <Findings
        title="Lifecycle allocation quality"
        items={data.allocations}
        render={(l) => (
          <>
            {l.reason} ·{" "}
            <Link
              to={`/lifecycles/${encodeURIComponent(l.id)}?expectedBuildId=${data.buildId}`}
            >
              {l.description || l.id}
            </Link>
          </>
        )}
      />
      {(["missing", "overlap"] as const).map((key) => (
        <Findings
          key={key}
          title={
            key === "missing"
              ? "Executions missing broker P&L"
              : "Executions in multiple imports"
          }
          items={data[key]}
          render={(e) => (
            <>
              {e.account} · {e.symbol} · {e.date} <Sources rows={e.sources} />
            </>
          )}
        />
      ))}
      <BackupCheck />
      <AgentDraft
        label="Draft quality question"
        question="Prioritize reconciliation issues. Distinguish expected evidence overlap from errors and cite supporting rows."
        context={{
          buildId: data.buildId,
          stale: data.stale,
          issues: data.issues.slice(0, 12),
          allocations: data.allocations.slice(0, 10),
          missing: data.missing.length,
          overlap: data.overlap.length,
        }}
      />
    </>
  );
}
export function QualityPanel() {
  const [shown, setShown] = useState(false);
  return (
    <details
      className="card insights"
      onToggle={(e) => setShown(e.currentTarget.open)}
    >
      <summary>Journal quality</summary>
      {shown && <Results />}
    </details>
  );
}
