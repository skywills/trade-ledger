import type { SubmittedProposalDto } from "../../shared/api.js";
import { proposalSummaryParts, type SummaryRefs } from "./proposalSummary.js";

/**
 * Readable summary lines for one retained decision or proposal. Identifiers
 * appear by name or shortened; hovering one shows its full value.
 */
export function ProposalSummaryLines({
  proposal,
  refs,
}: {
  proposal: SubmittedProposalDto["proposal"];
  refs?: SummaryRefs;
}) {
  return (
    <>
      {proposalSummaryParts(proposal, refs).map((line, lineIndex) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: immutable summary lines
        <p key={lineIndex}>
          {line.map((part, partIndex) =>
            typeof part === "string" ? (
              part
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: immutable summary parts
              <span key={partIndex} title={part.title}>
                {part.text}
              </span>
            ),
          )}
        </p>
      ))}
    </>
  );
}
