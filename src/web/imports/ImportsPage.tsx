import { type DragEvent, useEffect, useRef, useState } from "react";
import {
  BuildResponseSchema,
  CommitResponseSchema,
  ImportRowsEnvelope,
  ImportRowViewSchema,
  ImportSummarySchema,
  ImportsEnvelope,
  pollJob,
  request,
  requestJson,
  requestMultipart,
  useJobSignal,
  useJson,
} from "../api.js";
import {
  ErrorPanel,
  Loading,
  PageLinks,
  pageNumber,
  TableScroll,
  Timestamp,
} from "../components.js";
import { enumLabel } from "../labels.js";
import { Link, useQuery } from "../navigation.js";
import { formatDateRange } from "../timestamps.js";
import { useUnsavedGuard } from "../unsaved.js";
import { FlexFetchPanel } from "./FlexFetchPanel.js";
import type { FlexStagedPreview } from "./flex-api.js";
import { ImportChanges } from "./ImportChanges.js";
import {
  accountsLabel,
  awaitingFirstListing,
  type ScopedImportPreview,
  ScopedPreviewResponseSchema,
} from "./preview.js";
import { importLeaveWarning, parseStagedPreview } from "./staged.js";

function ImportRowDetail({
  importId,
  rowNumber,
}: {
  importId: string;
  rowNumber: number;
}) {
  const remote = useJson(
    `/api/imports/${encodeURIComponent(importId)}/rows/${rowNumber}`,
    ImportRowViewSchema,
  );
  if (remote.status === "loading")
    return <Loading label="Loading source row…" />;
  if (!remote.data)
    return (
      <ErrorPanel
        message={remote.error?.message ?? "Failed to load the source row."}
        onRetry={remote.reload}
      />
    );
  const row = remote.data;
  return (
    <div data-testid="import-row-detail" className="row-detail">
      <h3>
        Import row {row.rowNumber} · {enumLabel(row.kind)}
      </h3>
      {row.issues.length > 0 && (
        <section aria-label="Row issues">
          <h4>Row issues</h4>
          <ul>
            {row.issues.map((issue) => (
              <li key={issue.key}>
                {enumLabel(issue.severity)} · {enumLabel(issue.code)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <dl>
        {Object.entries(row.fields)
          .filter(([, value]) => value !== "")
          .map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

function ImportRows({
  importId,
  page,
  listPage,
}: {
  importId: string;
  page: number;
  listPage: number;
}) {
  const remote = useJson(
    `/api/imports/${encodeURIComponent(importId)}/rows?pageSize=50&page=${page}`,
    ImportRowsEnvelope,
  );
  if (remote.status === "loading")
    return <Loading label="Loading source rows…" />;
  if (!remote.data)
    return (
      <ErrorPanel
        message={remote.error?.message ?? "Failed to load source rows."}
        onRetry={remote.reload}
      />
    );
  const href = (n: number) =>
    `/imports?import=${encodeURIComponent(importId)}&page=${n}&listPage=${listPage}`;
  return (
    <>
      {remote.data.items.length ? (
        <TableScroll label="Source rows">
          <table className="source-rows" aria-label="Source rows">
            <thead>
              <tr>
                <th>Row</th>
                <th>Section</th>
                <th>Kind</th>
              </tr>
            </thead>
            <tbody>
              {remote.data.items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <Link to={`${href(page)}&row=${row.rowNumber}`}>
                      Row {row.rowNumber}
                    </Link>
                  </td>
                  <td>{row.section ?? "—"}</td>
                  <td>{enumLabel(row.kind)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : (
        <p>No retained rows on this page.</p>
      )}
      <PageLinks {...remote.data} href={href} />
    </>
  );
}

type ImportStep = "idle" | "uploading" | "committing" | "building";

const STEPS: { id: Exclude<ImportStep, "idle">; label: string }[] = [
  { id: "uploading", label: "Validate" },
  { id: "committing", label: "Commit" },
  { id: "building", label: "Rebuild journal" },
];

const STEP_LABEL: Record<ImportStep, string> = {
  idle: "",
  uploading: "Uploading and validating files…",
  committing: "Committing imports…",
  building: "Rebuilding the journal…",
};

function stepClass(id: ImportStep, current: ImportStep): string {
  const order = STEPS.map((entry) => entry.id);
  const position = order.indexOf(id as Exclude<ImportStep, "idle">);
  const now = order.indexOf(current as Exclude<ImportStep, "idle">);
  if (position < now) return "step-done";
  return position === now ? "step-current" : "step-todo";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Import screen: preview, commit, auto-rebuild and raw row drilldown. */
export function ImportsPage() {
  const query = useQuery();
  const listPage = pageNumber(query.get("listPage"));
  const selectedImport = query.get("import");
  return selectedImport ? (
    <ImportSource
      key={selectedImport}
      selectedImport={selectedImport}
      listPage={listPage}
    />
  ) : (
    <ImportForm listPage={listPage} />
  );
}

function ImportForm({ listPage }: { listPage: number }) {
  const imports = useJson(
    `/api/imports?pageSize=100&page=${listPage}`,
    ImportsEnvelope,
  );
  const jobSignal = useJobSignal();
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<ImportStep>("idle");
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previews, setPreviews] = useState<ScopedImportPreview[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<string | null | undefined>(null);
  const input = useRef<HTMLInputElement>(null);
  const [previewReady, setPreviewReady] = useState(false);
  // A statement fetched from IBKR under review: it has a server-side preview
  // but no File, so it is named here and committed by its preview id.
  const [stagedName, setStagedName] = useState<string | null>(null);
  const [flexOpened, setFlexOpened] = useState(false);
  const [flexRevision, setFlexRevision] = useState(0);
  const actions = useRef<HTMLParagraphElement>(null);
  const names =
    stagedName !== null ? [stagedName] : files.map((file) => file.name);
  const pending = files.length > 0 || stagedName !== null;
  const canConfirm =
    files.length > 0 ||
    (stagedName !== null && previews.every((entry) => entry.committable));
  // Leaving before confirming drops the selection. A confirmed import keeps
  // committing and rebuilding after navigation, so it never prompts.
  const leaveWarning = importLeaveWarning({
    busy,
    fileCount: files.length,
    staged: stagedName !== null,
    done: result !== null,
  });
  useUnsavedGuard(leaveWarning !== null, leaveWarning ?? undefined);
  useEffect(() => {
    if (stagedName !== null)
      actions.current?.scrollIntoView({ block: "center" });
  }, [stagedName]);

  function onReviewStaged(fetched: FlexStagedPreview) {
    const staged = parseStagedPreview(fetched);
    setFiles([]);
    if (input.current) input.current.value = "";
    setOutcomes({});
    setResult(null);
    if (!staged.ok) {
      setStagedName(null);
      setPreviews([]);
      setPreviewReady(false);
      setError(staged.message);
      return;
    }
    setStagedName(staged.filename);
    setPreviews([staged.preview]);
    setPreviewReady(true);
    setError(
      staged.preview.committable
        ? null
        : "The fetched statement has errors and cannot be imported. Correct the Flex query in Client Portal and fetch it again.",
    );
  }

  async function onConfirm(previewOnly = false) {
    if (!canConfirm) return;
    const signal = jobSignal();
    setBusy(true);
    setError(null);
    setResult(null);
    setPreviewReady(false);
    setOutcomes({});
    let activeFile: string | undefined;
    let confirmed = 0;
    let duplicates = 0;
    try {
      setStep("uploading");
      let entries = previews;
      // A fetched statement is already previewed on the server; a retry after
      // a failed commit reuses that preview instead of uploading anything.
      if (!previewReady && stagedName === null) {
        setPreviews([]);
        const form = new FormData();
        for (const file of files) form.append("files", file);
        const previewResponse = await requestMultipart(
          "/api/imports/preview",
          ScopedPreviewResponseSchema,
          form,
        );
        signal.throwIfAborted();
        entries = previewResponse.previews;
        setPreviews(entries);
        if (previewResponse.previews.some((entry) => !entry.committable)) {
          throw new Error(
            "No files were committed. Correct the files with errors or select only valid files and try again.",
          );
        }
      }
      if (
        previewOnly ||
        (!previewReady &&
          stagedName === null &&
          entries.some((entry) => entry.backfill))
      ) {
        setPreviewReady(true);
        return;
      }
      if (!signal.aborted) setStep("committing");
      // Another tab may have rolled back the build since the form opened.
      const prior = await request("/api/imports?pageSize=1", ImportsEnvelope, {
        signal,
      }).catch(() => null);
      signal.throwIfAborted();
      for (const [index, entry] of entries.entries()) {
        activeFile = names[index];
        const commit = await requestJson(
          `/api/imports/${encodeURIComponent(entry.id)}/commit`,
          CommitResponseSchema,
          "POST",
          entry.backfill?.target
            ? { positionTarget: entry.backfill.target }
            : undefined,
        );
        confirmed++;
        if (commit.duplicate) duplicates++;
        if (!signal.aborted)
          setOutcomes((current) => ({
            ...current,
            [entry.id]: commit.duplicate ? "Already imported" : "Committed",
          }));
      }
      activeFile = undefined;
      if (!signal.aborted) setStep("building");
      const build = await requestJson(
        "/api/builds",
        BuildResponseSchema,
        "POST",
        { mode: "full" },
      );
      const job = await pollJob(build.jobId, undefined, { signal });
      signal.throwIfAborted();
      if (job.status !== "complete")
        throw new Error(job.error ?? `Build ${job.status}.`);
      setBaseline(prior?.buildId);
      setResult(
        `Import complete. New files: ${confirmed - duplicates}. Already imported: ${duplicates}.`,
      );
      imports.reload();
      // The fetch history now shows this statement as imported.
      if (stagedName !== null) setFlexRevision((revision) => revision + 1);
    } catch (caught) {
      if (signal.aborted) return;
      const reason = caught instanceof Error ? caught.message : String(caught);
      const guidance =
        confirmed > 0
          ? ` Retry the import to complete the rebuild. New files: ${confirmed - duplicates}. Already imported: ${duplicates}.`
          : "";
      setError(
        `${activeFile ? `Could not confirm ${activeFile}. ` : ""}${reason}${guidance}`,
      );
      imports.reload();
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        setStep("idle");
      }
    }
  }

  const activeBuild =
    imports.status === "ready" ? imports.data?.buildId : undefined;
  const activated =
    activeBuild && activeBuild !== baseline && !imports.data?.stale;
  function addFiles(list: FileList | null) {
    const picked = Array.from(list ?? []).filter(
      (file) =>
        file.name.toLowerCase().endsWith(".csv") || file.type === "text/csv",
    );
    setPreviewReady(false);
    setStagedName(null);
    setFiles(picked);
    setPreviews([]);
    setOutcomes({});
    setResult(null);
    setError(
      picked.length === 0 && (list?.length ?? 0) > 0
        ? "Only .csv files can be imported."
        : null,
    );
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    if (!busy) addFiles(event.dataTransfer.files);
  }

  return (
    <section>
      <h2>Imports</h2>
      <section
        className={`dropzone${dragging ? " dropzone-active" : ""}`}
        aria-label="Upload area"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <p className="dropzone-title">Drop IBKR Flex CSV files here</p>
        <p className="muted">or choose them from your computer</p>
        <input
          ref={input}
          type="file"
          multiple
          accept=".csv,text/csv"
          aria-label="CSV files"
          disabled={busy}
          onChange={(event) => addFiles(event.target.files)}
        />
        {files.length > 0 ? (
          <ul className="file-list" aria-label="Selected files">
            {files.map((file) => (
              <li key={`${file.name}-${file.size}-${file.lastModified}`}>
                {file.name}{" "}
                <span className="muted">({formatBytes(file.size)})</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      <p className="action-row" ref={actions}>
        {result ? (
          <button
            type="button"
            onClick={() => {
              if (input.current) {
                input.current.value = "";
                input.current.click();
              }
            }}
          >
            Choose more files
          </button>
        ) : (
          <>
            {!previewReady && stagedName === null && (
              <button
                type="button"
                disabled={busy || !files.length}
                onClick={() => onConfirm(true)}
              >
                Preview files
              </button>
            )}
            <button
              type="button"
              className="primary"
              onClick={() => onConfirm()}
              disabled={busy || !canConfirm}
            >
              {(previewReady || stagedName !== null) &&
              previews.some((p) => p.backfill?.target)
                ? previews.every((p) => p.backfill?.target)
                  ? "Confirm positions only"
                  : "Confirm imports and position backfills"
                : "Confirm import"}
            </button>
          </>
        )}
        {!pending && !busy ? (
          <span className="muted">
            {" "}
            Choose at least one CSV file to continue.
          </span>
        ) : null}
      </p>
      {previewReady && (
        <p role="status">
          {stagedName !== null
            ? `Fetched statement ${stagedName} is ready to review. `
            : "Preview ready. "}
          Review the counts and warnings below before confirming. No files have
          been committed.
        </p>
      )}
      {busy ? (
        <ol className="steps" aria-label="Import progress">
          {STEPS.map((entry) => (
            <li
              key={entry.id}
              aria-current={entry.id === step ? "step" : undefined}
              className={stepClass(entry.id, step)}
            >
              {entry.label}
            </li>
          ))}
        </ol>
      ) : null}
      {busy ? <Loading label={STEP_LABEL[step]} /> : null}

      {error !== null ? <ErrorPanel message={error} /> : null}
      {result !== null ? (
        <div className={activated ? "success-panel" : "card"}>
          <p data-testid="import-result" role="status">
            {result}
            {activated ? " Build complete." : ""}
          </p>
          {imports.status === "loading" && (
            <Loading label="Checking the active build…" />
          )}
          {imports.status === "error" && (
            <p>
              Could not confirm the active build. Retry the imports list below.
            </p>
          )}
          {imports.status === "ready" && !activated && (
            <div role="alert">
              <p>
                {!activeBuild
                  ? "No build is active."
                  : activeBuild === baseline
                    ? "The active build has not changed."
                    : "The active build is stale."}{" "}
                Your files are saved. Run a full rebuild to refresh the journal.
              </p>
              <a href="/maintenance#rebuild">Go to rebuild</a>
            </div>
          )}
          {activated && (
            <div className="action-row">
              <Link to="/dashboard">Open dashboard</Link>
              <Link to="/journal">See your strategies →</Link>
            </div>
          )}
          {activated && baseline === undefined && (
            <p>
              The previous build could not be checked. Comparison unavailable.
            </p>
          )}
          {baseline && activeBuild && activated && (
            <ImportChanges
              key={baseline + activeBuild}
              baseline={baseline}
              active={activeBuild}
              refresh={imports.reload}
            />
          )}
        </div>
      ) : null}

      {previews.length > 0 ? (
        <div data-testid="import-preview" className="preview">
          <h3>{result ? "File results" : "Import preview"}</h3>
          {previews.map((preview, index) => (
            <div key={preview.id}>
              <h4>{names[index]}</h4>
              <p className="muted" data-testid="import-scope">
                {accountsLabel(preview.accounts)} ·{" "}
                {preview.activity ? (
                  <>
                    Activity{" "}
                    <time
                      dateTime={
                        preview.activity.from === preview.activity.to
                          ? preview.activity.from
                          : `${preview.activity.from}/${preview.activity.to}`
                      }
                    >
                      {formatDateRange(preview.activity)}
                    </time>
                  </>
                ) : (
                  "No dated activity found"
                )}
              </p>
              <p>
                <span
                  className={`badge ${preview.committable ? "badge-success" : "badge-danger"}`}
                >
                  {outcomes[preview.id] ??
                    (preview.committable ? "Validated" : "Not committable")}
                </span>{" "}
                <span className="badge">
                  {preview.counts.executions} execution
                  {preview.counts.executions === 1 ? "" : "s"}
                </span>{" "}
                <span className="badge">
                  {preview.counts.lots} lot
                  {preview.counts.lots === 1 ? "" : "s"}
                </span>{" "}
                {preview.counts.summaries > 0 && (
                  <span className="badge">
                    {preview.counts.summaries} summary{" "}
                    {preview.counts.summaries === 1 ? "row" : "rows"}
                  </span>
                )}{" "}
                {preview.counts.cashTransactions > 0 && (
                  <span className="badge">
                    {preview.counts.cashTransactions} cash evidence row
                    {preview.counts.cashTransactions === 1 ? "" : "s"}
                  </span>
                )}{" "}
                <span
                  className={`badge ${preview.counts.quarantined > 0 ? "badge-warn" : ""}`}
                >
                  {preview.counts.quarantined} quarantined
                </span>
              </p>
              {preview.backfill &&
                (preview.backfill.target ? (
                  <section aria-label="Position backfill">
                    <strong>
                      Open Positions only · {preview.backfill.source} →{" "}
                      {preview.backfill.target}
                    </strong>
                    <p>
                      All {preview.backfill.matched} trade rows matched an
                      existing export. Confirm the destination account to add{" "}
                      {preview.backfill.positions} dated holdings. No trades,
                      cash or lots will be added. The original CSV keeps its
                      masked account ID.
                    </p>
                  </section>
                ) : (
                  <p role="alert">
                    Masked account {preview.backfill.source} overlaps an
                    existing account. A backfill requires a complete matching
                    trade export with broker IDs and Open Positions for one
                    account. Check the account and export period.
                  </p>
                ))}
              {preview.enrichment && (
                <section aria-label="Execution impact">
                  <strong>Estimated change from this file</strong>
                  <p>
                    {preview.enrichment.existing} existing executions ·{" "}
                    {preview.enrichment.added} new executions ·{" "}
                    {preview.enrichment.enriched} missing Conid
                    {preview.enrichment.enriched === 1 ? "" : "s"} filled ·{" "}
                    {preview.enrichment.unchanged} existing executions without a
                    new Conid · {preview.enrichment.conflicts} identity
                    conflicts
                  </p>
                  {preview.enrichment.conflicts > 0 && (
                    <p role="alert">
                      {preview.enrichment.unsafe
                        ? "This export would change a saved trade or contract ID, split a contract, or drop a reported amount. Keep the original broker ID columns and check Conids and financial fields."
                        : preview.enrichment.weak > 0
                          ? "Some overlapping fills have no reliable broker ID. Export the complete original trade period in the same order with only Conid added, or import Open Positions separately."
                          : "Conflicting broker identifiers or financial details require review. Check the source trades before importing. The rebuild may fail."}
                    </p>
                  )}
                  {previews.length > 1 && (
                    <p>
                      Each estimate compares one file with the committed
                      journal. Overlapping files can affect each other.
                    </p>
                  )}
                </section>
              )}
              <p className="muted field-help">
                Optional statements · Open Positions{" "}
                {preview.capabilities.includes("section:OpenPositions")
                  ? "present"
                  : "absent"}{" "}
                · Change in NAV{" "}
                {preview.capabilities.includes("section:ChangeInNAV")
                  ? "present"
                  : "absent"}
              </p>
              {preview.capabilities.includes("section:OpenPositions") && (
                <p className="muted field-help">
                  Positions supply comparison IDs only. They cannot change
                  historical trade grouping. Compare only when your trade
                  history covers the same report date. Historical Conid updates
                  can use Trades alone.
                </p>
              )}
              {preview.counts.quarantined > 0 && (
                <p className="muted field-help">
                  Quarantined rows are lines the importer could not recognise as
                  a trade, cash entry or lot. They are kept with the file but
                  left out of the journal; after importing, use View rows to
                  inspect them.
                </p>
              )}
              <details>
                <summary>Detected capabilities</summary>
                <p>{preview.capabilities.join(", ") || "none"}</p>
              </details>
              {preview.issues.length > 0 ? (
                <ul>
                  {preview.issues.map((issue) => (
                    <li key={issue.key}>
                      {enumLabel(issue.severity)}: {enumLabel(issue.code)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <details
        className="card"
        data-testid="flex-fetch-disclosure"
        onToggle={(event) => {
          if (event.currentTarget.open) setFlexOpened(true);
        }}
      >
        <summary>Fetch from IBKR (optional)</summary>
        <p className="muted">
          Uploading a CSV above always works. Fetching asks IBKR for the same
          statement for you; it is off until you turn it on.
        </p>
        {flexOpened && (
          <FlexFetchPanel
            key={flexRevision}
            {...(busy ? {} : { onReviewPreview: onReviewStaged })}
            importHref={(importId) =>
              `/imports?import=${encodeURIComponent(importId)}&listPage=${listPage}`
            }
          />
        )}
      </details>

      <h3>Committed imports</h3>
      {imports.status === "loading" ||
      (imports.data && imports.data.page !== listPage) ? (
        <Loading label="Loading imports…" />
      ) : imports.status === "error" ? (
        <ErrorPanel
          message="Failed to load imports."
          onRetry={imports.reload}
        />
      ) : awaitingFirstListing(step, imports.data?.items.length ?? 0) ? (
        <Loading
          label="Building the journal… Your files will be listed here when the rebuild finishes."
          testId="imports-building"
        />
      ) : !imports.data?.items.length ? (
        <p className="empty-state">
          {imports.data?.total
            ? "No files on this page."
            : "No files imported yet."}
        </p>
      ) : (
        <TableScroll label="Committed imports">
          <table aria-label="Imports">
            <thead>
              <tr>
                <th>Filename</th>
                <th>Status</th>
                <th>Imported at</th>
                <th title="Start of the file's SHA-256 fingerprint; identical files share it.">
                  Hash
                </th>
                <th>Rows</th>
              </tr>
            </thead>
            <tbody>
              {(imports.data?.items ?? []).map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.filename}</td>
                  <td>{enumLabel(entry.status)}</td>
                  <td>
                    <Timestamp value={entry.importedAt} />
                  </td>
                  <td>{entry.sha256.slice(0, 12)}</td>
                  <td>
                    <Link
                      to={`/imports?import=${encodeURIComponent(entry.id)}&listPage=${listPage}`}
                    >
                      View rows
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
      {imports.status === "ready" && imports.data?.page === listPage && (
        <PageLinks {...imports.data} href={(n) => `/imports?listPage=${n}`} />
      )}
    </section>
  );
}

export function importRowNumber(query: URLSearchParams) {
  const raw = query.get("row");
  if (!query.get("import") || !raw || !/^\d+$/.test(raw)) return null;
  const row = Number(raw);
  return Number.isSafeInteger(row) && row > 0 ? row : null;
}

function ImportSource({
  selectedImport,
  listPage,
}: {
  selectedImport: string;
  listPage: number;
}) {
  const query = useQuery();
  const page = pageNumber(query.get("page"));
  const selectedRow = importRowNumber(query);
  const summary = useJson(
    `/api/imports/${encodeURIComponent(selectedImport)}`,
    ImportSummarySchema,
  );
  return (
    <section>
      <p>
        <Link to={listPage > 1 ? `/imports?listPage=${listPage}` : "/imports"}>
          ← Imports
        </Link>
      </p>
      <h2>{summary.data?.filename ?? "Import source rows"}</h2>
      {summary.error && (
        <ErrorPanel message={summary.error.message} onRetry={summary.reload} />
      )}
      {selectedRow !== null ? (
        <>
          <Link
            to={`/imports?import=${encodeURIComponent(selectedImport)}&page=${page}&listPage=${listPage}`}
          >
            Browse source rows
          </Link>
          <ImportRowDetail
            key={`${selectedImport}/${selectedRow}`}
            importId={selectedImport}
            rowNumber={selectedRow}
          />
        </>
      ) : (
        <ImportRows
          key={`${selectedImport}/${page}`}
          importId={selectedImport}
          listPage={listPage}
          page={page}
        />
      )}
    </section>
  );
}
