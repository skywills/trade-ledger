import { useEffect, useState } from "react";
import { z } from "zod";
import {
  ApiError,
  BuildResponseSchema,
  type Job,
  JobEnvelopeSchema,
  JournalEnvelope,
  pollJob,
  RestoreInstructionsSchema,
  RollbackResponseSchema,
  requestJson,
  useJobSignal,
  useJson,
} from "../api.js";
import { BuildBadge, ErrorPanel } from "../components.js";
import { BuildComparison } from "../insights/Compare.js";
import { BackupsPanel } from "./BackupsPanel.js";
import { ModelsPanel } from "./ModelsPanel.js";
import { ResetJournal } from "./ResetJournal.js";

const RetainedBuilds = z.object({
  builds: z.array(
    z.object({
      id: z.string(),
      createdAt: z.string(),
      status: z.string(),
      active: z.number(),
    }),
  ),
});

/**
 * Maintenance owns rebuild/rollback, backup, and offline restore controls, plus
 * the model profiles panel. It never fabricates any chart or risk metric.
 */
export function MaintenancePage() {
  const jobSignal = useJobSignal();
  const journal = useJson("/api/journal?pageSize=1", JournalEnvelope);
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rollbackId, setRollbackId] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingRollback, setConfirmingRollback] = useState(false);
  const retained = useJson("/api/maintenance/builds", RetainedBuilds);
  const target = retained.data?.builds.find(
    (b) => b.id === rollbackId && !b.active,
  );
  const restore = useJson(
    "/api/maintenance/restore",
    RestoreInstructionsSchema,
  );

  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (["model-profiles", "rebuild", "recovery"].includes(id)) {
      document.getElementById(id)?.focus();
      document.getElementById(id)?.scrollIntoView();
    }
  }, []);

  async function startBuild(mode: "full" | "projection") {
    const signal = jobSignal();
    setBusy(true);
    setError(null);
    setNotice(null);
    setJob(null);
    try {
      const { jobId } = await requestJson(
        "/api/builds",
        BuildResponseSchema,
        "POST",
        { mode },
      );
      const finished = await pollJob(jobId, setJob, { signal });
      signal.throwIfAborted();
      setJob(finished);
      journal.reload();
      retained.reload();
    } catch (caught) {
      if (!signal.aborted)
        setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function cancel() {
    if (job === null) return;
    try {
      const { job: cancelled } = await requestJson(
        `/api/jobs/${job.id}/cancel`,
        JobEnvelopeSchema,
        "POST",
      );
      setJob(cancelled);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  async function rollback() {
    setConfirmingRollback(false);
    if (!target) return;
    setError(null);
    setNotice(null);
    try {
      const response = await requestJson(
        `/api/builds/${encodeURIComponent(target.id)}/rollback`,
        RollbackResponseSchema,
        "POST",
      );
      setNotice(
        `Restored build ${response.buildId ?? "unknown"}${response.stale ? " (stale)" : ""}.`,
      );
      journal.reload();
      retained.reload();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : String(caught));
    }
  }

  return (
    <section>
      <h2>Maintenance</h2>
      <nav aria-label="Maintenance tasks" className="task-links">
        <a href="#rebuild">Rebuild</a>
        {retained.data?.builds.some((b) => !b.active) && (
          <a href="#compare-builds">Compare</a>
        )}
        <a href="#recovery">Recovery</a>
        <a href="#model-profiles">Models</a>
      </nav>
      {journal.data && (
        <BuildBadge buildId={journal.data.buildId} stale={journal.data.stale} />
      )}

      <section className="card">
        <h3 id="rebuild" tabIndex={-1}>
          Rebuild
        </h3>
        <p className="muted">
          A build is a saved snapshot of the journal, calculated from your
          imported files and review decisions.
        </p>
        <ul className="muted field-help">
          <li>
            <strong>Rebuild full</strong> re-reads every imported file and
            recalculates everything. Use it after importing new files.
          </li>
          <li>
            <strong>Rebuild projection</strong> keeps the trades already read
            and only re-applies your decisions (groupings, connections and
            corrections). It is faster; use it after changing decisions.
          </li>
        </ul>
        <p className="action-row">
          <button
            type="button"
            onClick={() => void startBuild("full")}
            disabled={busy}
          >
            Rebuild full
          </button>{" "}
          <button
            type="button"
            onClick={() => void startBuild("projection")}
            disabled={busy}
          >
            Rebuild projection
          </button>
          {job !== null &&
          !["complete", "failed", "cancelled", "interrupted"].includes(
            job.status,
          ) ? (
            <button
              type="button"
              className="danger"
              onClick={() => void cancel()}
            >
              Cancel job
            </button>
          ) : null}
        </p>
        {job !== null ? (
          <p role="status">
            <span data-testid="job-status">Job {job.status}</span>
            {job.progress !== null ? (
              <span data-testid="job-progress"> · {job.progress}</span>
            ) : null}
            {job.error !== null ? <span> · {job.error}</span> : null}
          </p>
        ) : null}
      </section>
      {retained.data && <BuildComparison builds={retained.data.builds} />}
      <section className="card">
        <h3 id="recovery" tabIndex={-1}>
          Rollback
        </h3>
        <p className="muted">
          Switch the journal back to an earlier build (snapshot). This replaces
          the active build; your imported files and decisions are kept.
        </p>
        <p>
          <label>
            Build to restore{" "}
            <select
              value={rollbackId}
              onChange={(event) => {
                setRollbackId(event.target.value);
                setConfirmingRollback(false);
              }}
            >
              <option value="" disabled>
                Choose a retained build
              </option>
              {retained.data?.builds.map((build) => (
                <option
                  key={build.id}
                  value={build.id}
                  disabled={Boolean(build.active)}
                >
                  {new Date(build.createdAt).toLocaleString()} ·{" "}
                  {build.id.slice(0, 8)}
                  {build.active ? " (current)" : ""}
                </option>
              ))}
            </select>
          </label>{" "}
          {confirmingRollback && target ? (
            <>
              <button
                type="button"
                className="danger"
                onClick={() => void rollback()}
              >
                Confirm rollback
              </button>{" "}
              <button
                type="button"
                onClick={() => setConfirmingRollback(false)}
              >
                Keep current build
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!target}
              onClick={() => {
                setError(null);
                setConfirmingRollback(true);
              }}
            >
              Rollback
            </button>
          )}
        </p>
        {confirmingRollback && target ? (
          <p role="alert" className="muted">
            Restore build {target.id} created{" "}
            {new Date(target.createdAt).toLocaleString()}? The active build will
            be replaced.
          </p>
        ) : null}
        {retained.error && (
          <ErrorPanel
            message={retained.error.message}
            onRetry={retained.reload}
          />
        )}
        {retained.status === "ready" &&
          !retained.data?.builds.some((build) => !build.active) && (
            <p>No previous builds are available to restore.</p>
          )}
        {notice !== null ? (
          <p data-testid="rollback-notice" role="status">
            {notice}
          </p>
        ) : null}
      </section>
      <BackupsPanel />
      <section className="card">
        <h3>Restore</h3>

        <p>
          Restore is an offline operation; this page never performs one. Follow
          these steps on the host:
        </p>
        <ol data-testid="restore-instructions">
          {(restore.data?.instructions ?? []).map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </section>

      {error !== null ? <ErrorPanel message={error} /> : null}

      <ResetJournal
        onReset={() => {
          journal.reload();
          retained.reload();
          setJob(null);
          setConfirmingRollback(false);
          setRollbackId("");
          setNotice(null);
          setError(null);
        }}
      />
      <ModelsPanel />
    </section>
  );
}
