import type { ReactNode } from "react";
import { useState } from "react";
import { z } from "zod";
import {
  QualitySchema,
  type ReconciliationFinding,
} from "../../shared/insights.js";
import { formatCount } from "../../shared/money.js";
import { useJson } from "../api.js";
import { ErrorPanel, Loading } from "../components.js";
import { assetClassLabel, enumLabel } from "../labels.js";
import { Verify } from "../maintenance/BackupsPanel.js";
import { Link } from "../navigation.js";
import { AgentDraft } from "./AgentDraft.js";
import { Sources } from "./Evidence.js";

/** Rows revealed per step, so a long journal never renders thousands at once. */
const FINDINGS_STEP = 25;

/** A list shown one step at a time with a count of what remains. */
function SteppedList<T>({
  items,
  noun,
  itemKey = (item) => JSON.stringify(item),
  render,
}: {
  items: T[];
  noun: string;
  itemKey?: (item: T, index: number) => string;
  render: (item: T) => ReactNode;
}) {
  const [limit, setLimit] = useState(FINDINGS_STEP);
  const remaining = items.length - limit;
  return (
    <>
      <ul>
        {items.slice(0, limit).map((item, index) => (
          <li key={itemKey(item, index)}>{render(item)}</li>
        ))}
      </ul>
      {remaining > 0 && (
        <p>
          <span className="muted">
            Showing {formatCount(limit)} of {formatCount(items.length)} {noun}.
          </span>{" "}
          <button
            type="button"
            onClick={() => setLimit((n) => n + FINDINGS_STEP)}
          >
            Show {Math.min(FINDINGS_STEP, remaining)} more
          </button>
        </p>
      )}
    </>
  );
}

function Findings<T>({
  title,
  help,
  items,
  render,
}: {
  title: string;
  /** Plain-language explanation of the heading's terms. */
  help?: string;
  items: T[];
  render: (item: T) => ReactNode;
}) {
  return (
    <details>
      <summary>
        {title} ({formatCount(items.length)})
      </summary>
      {help && <p className="muted">{help}</p>}
      <SteppedList items={items} noun="rows" render={render} />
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
export function Reconciliation({
  items,
  buildId,
}: {
  items: ReconciliationFinding[];
  buildId: string;
}) {
  return (
    <Findings
      title="P&L differences"
      items={items}
      render={(f) => (
        <>
          {f.difference === null ? (
            <p>
              No retained breakdown. Check the original rows or rebuild the
              journal. <Sources rows={f.sources} />
            </p>
          ) : (
            <>
              <p>
                <strong>
                  {f.difference} {f.currency}
                </strong>{" "}
                · Reconstructed {f.reconstructedPnl} minus broker {f.brokerPnl}
              </p>
              {f.owners.map((o) => (
                <p key={o.kind + o.id}>
                  <Link
                    to={`/${o.kind === "lifecycle" ? "lifecycles" : "strategies"}/${encodeURIComponent(o.id)}?expectedBuildId=${encodeURIComponent(buildId)}`}
                  >
                    View {o.kind} · {o.id}
                  </Link>
                </p>
              ))}
              <details>
                <summary>
                  Allocated fills ({formatCount(f.slices.length)})
                </summary>
                <p>
                  Compare the quantities and allocated cash with the broker
                  rows. For futures, reconstruction uses proceeds, commission
                  and taxes.
                </p>
                <SteppedList
                  items={f.slices}
                  noun="fills"
                  itemKey={(s, i) => JSON.stringify([i, s.executionKey])}
                  render={(s) => (
                    <>
                      {s.split === null
                        ? "Execution unavailable"
                        : `${s.date} · ${s.account} · ${s.symbol} · ${assetClassLabel(s.assetClass ?? "Unknown")} · ${enumLabel(s.event ?? "unknown")}`}{" "}
                      · {enumLabel(s.role)} {s.quantity} · Net cash {s.netCash}{" "}
                      {f.currency} {s.split && <strong>Split fill</strong>}{" "}
                      <Sources rows={s.sources} />
                      {s.basisCheck && (
                        <p>
                          Closing row check · Net cash plus signed cost basis (
                          {s.basisCheck.basis}) minus reported FIFO P&amp;L (
                          {s.basisCheck.reported}) leaves{" "}
                          <strong>
                            {s.basisCheck.residual} {f.currency}
                          </strong>
                          .
                        </p>
                      )}
                    </>
                  )}
                />
              </details>
            </>
          )}
        </>
      )}
    />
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
      <p>
        Identical strategy and lifecycle P&amp;L evidence appears once below.
        The build issue list retains each warning.
      </p>
      <Reconciliation items={data.reconciliations} buildId={data.buildId} />
      <Findings
        title="Build issues and quarantines"
        help="A quarantined row is an import row the journal could not read or trust, so it is set aside and left out of results until the import is corrected."
        items={data.issues}
        render={(i) => (
          <>
            {enumLabel(i.code)} <Sources rows={i.sources} />
          </>
        )}
      />
      <Findings
        title="Lifecycle allocation quality"
        items={data.allocations}
        render={(l) => (
          <>
            {enumLabel(l.reason)} ·{" "}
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
