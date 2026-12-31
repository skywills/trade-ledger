import { useState } from "react";
import {
  AcceptAnalysisResponseSchema,
  type AnalysisRunDto,
  RejectAnalysisResponseSchema,
} from "../../shared/api.js";
import { ApiError, requestJson } from "../api.js";
import { ErrorPanel } from "../components.js";
import { enumLabel } from "../labels.js";
import { BuildAction } from "../lifecycles/BuildAction.js";
import { AgentConnectionProposal } from "./AgentConnectionProposal.js";
import { notifyDecisionSaved } from "./DecisionHistory.js";
import { proposalSummary } from "./proposalSummary.js";

async function recordDecision(
  run: AnalysisRunDto,
  proposalId: string | null,
  pendingIds: string[],
) {
  // Evidence is immutable; let the server use the current decision watermark.
  if (proposalId !== null) {
    await requestJson(
      `/api/analysis/${run.id}/accept`,
      AcceptAnalysisResponseSchema,
      "POST",
      { proposalId },
    );
    return;
  }
  await requestJson(
    `/api/analysis/${run.id}/reject`,
    RejectAnalysisResponseSchema,
    "POST",
    { reason: "Rejected pending proposals", pendingIds },
  );
}

/** Accept/reject cards for one proposal run. Acceptance is what appends a decision. */
export function ProposalList({
  run,
  onChanged,
  compact = false,
}: {
  run: AnalysisRunDto;
  onChanged: () => void;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [needsUpdate, setNeedsUpdate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingIds = run.proposals
    .filter((p) => !p.accepted && !p.rejected)
    .map((p) => p.id);
  const pending = pendingIds.length;
  const [confirming, setConfirming] = useState<string | null>(null);
  const selection = JSON.stringify(pendingIds);
  function refresh() {
    notifyDecisionSaved();
    onChanged();
  }

  async function decide(proposalId: string | null) {
    setBusy(true);
    setError(null);
    try {
      await recordDecision(run, proposalId, pendingIds);
      setConfirming(null);
      refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "PROPOSALS_CHANGED") {
        setConfirming(null);
        onChanged();
      }
      setError(
        err instanceof ApiError
          ? err.message
          : "Failed to record the decision.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="proposal-list" data-testid="proposal-list">
      {error !== null ? <ErrorPanel message={error} /> : null}
      {needsUpdate && (
        <section
          className="connection-status"
          aria-label="Journal update needed"
        >
          <p role="status">
            A connection decision may already be saved. Update the journal
            before continuing.
          </p>
          <BuildAction
            onBuilt={() => {
              setNeedsUpdate(false);
              onChanged();
            }}
          />
        </section>
      )}
      <ul>
        {run.proposals.map((entry) => (
          <li key={entry.id} className="proposal-card">
            <AgentConnectionProposal
              run={run}
              entry={entry}
              onChanged={refresh}
              onRecoveryNeeded={() => setNeedsUpdate(true)}
            >
              <div>
                <strong>{enumLabel(entry.proposal.kind)}</strong>{" "}
                <span className="muted">
                  (
                  {entry.accepted
                    ? "accepted"
                    : entry.rejected
                      ? "rejected"
                      : "pending"}
                  )
                </span>
                {compact && (
                  <TradeSummary run={run} proposal={entry.proposal} />
                )}
                {compact && (entry.accepted || entry.rejected) ? (
                  <details>
                    <summary>View decision details</summary>
                    <Evidence proposal={entry.proposal} />
                  </details>
                ) : (
                  <Evidence proposal={entry.proposal} />
                )}
              </div>
              {entry.accepted || entry.rejected ? null : (
                <button
                  type="button"
                  onClick={() => void decide(entry.id)}
                  disabled={busy || needsUpdate}
                >
                  Accept
                </button>
              )}
            </AgentConnectionProposal>
          </li>
        ))}
      </ul>
      {pending > 0 && confirming === selection ? (
        <section className="preview" aria-label="Confirm rejection">
          <p>
            Reject {pending} pending {pending === 1 ? "proposal" : "proposals"}{" "}
            from this analysis?
          </p>
          <button
            type="button"
            disabled={busy || needsUpdate}
            onClick={() => void decide(null)}
          >
            Reject {pending} {pending === 1 ? "proposal" : "proposals"}
          </button>{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirming(null)}
          >
            Cancel
          </button>
        </section>
      ) : pending > 0 ? (
        <button
          type="button"
          className="secondary"
          onClick={() => setConfirming(selection)}
          disabled={busy || needsUpdate}
        >
          Reject all pending
        </button>
      ) : null}
    </div>
  );
}

type Proposal = AnalysisRunDto["proposals"][number]["proposal"];
function Evidence({ proposal }: { proposal: Proposal }) {
  return (
    <>
      {proposal.rationale ? <p>{proposal.rationale}</p> : null}
      <ul aria-label="Proposed changes" style={{ overflowWrap: "anywhere" }}>
        {proposalSummary(proposal).map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: immutable proposal lines
          <li key={index}>{line}</li>
        ))}
      </ul>
    </>
  );
}

// Only label assignments using the matching execution in the captured evidence.
function TradeSummary({
  run,
  proposal,
}: {
  run: AnalysisRunDto;
  proposal: Proposal;
}) {
  if (
    proposal.kind !== "lifecycle_membership" ||
    !Array.isArray(proposal.payload.assignments)
  )
    return null;
  const rows = new Map<string, string>();
  for (const row of run.evidence.rows) {
    if (!row || typeof row !== "object") continue;
    const { executionKey, symbol, date } = row as Record<string, unknown>;
    if (typeof executionKey === "string" && typeof symbol === "string")
      rows.set(
        executionKey,
        symbol + (typeof date === "string" ? ` · ${date}` : ""),
      );
  }
  const items = new Map<string, string[]>();
  for (const assignment of proposal.payload.assignments) {
    const label = rows.get(assignment?.allocation?.executionKey);
    if (!label || typeof assignment?.quantity !== "string") return null;
    const quantities = items.get(label) ?? [];
    quantities.push(assignment.quantity);
    items.set(label, quantities);
  }
  return (
    <ul className="trade-summary">
      {Array.from(items, ([label, quantities]) => (
        <li key={label}>
          {label} · Qty {quantities.join(" + ")}
        </li>
      ))}
    </ul>
  );
}
