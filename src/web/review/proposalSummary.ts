import type { SubmittedProposalDto } from "../../shared/api.js";

/**
 * Readable one-line descriptions of retained decisions and agent proposals.
 * Identifiers are shown by name when the caller can resolve them, otherwise
 * shortened, with the full value kept for a `title` attribute.
 */

/** A piece of a line: plain text, or a reference whose full value is `title`. */
export type SummaryPart = string | { text: string; title: string };

/** Optional name lookups; each returns undefined when it does not know the id. */
export interface SummaryRefs {
  strategy?: (id: string) => string | undefined;
  lifecycle?: (id: string) => string | undefined;
  campaign?: (id: string) => string | undefined;
  /** An import's filename. */
  importName?: (id: string) => string | undefined;
}

const SHORT_ID_LENGTH = 8;
const MAX_PLAIN_ID_LENGTH = 12;
const UNAVAILABLE = "unavailable";
const SPREAD_KEY_PREFIX = "strategy:SPREAD_CANDIDATE:";

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown) {
  return typeof value === "string" ? value : UNAVAILABLE;
}
function strings(value: unknown) {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}
function records(value: unknown) {
  return Array.isArray(value) ? value.map(object) : [];
}

/** "3f9c2a1b…" for a long identifier; short ones are already readable. */
export function shortId(id: string): string {
  return id.length <= MAX_PLAIN_ID_LENGTH
    ? id
    : `${id.slice(0, SHORT_ID_LENGTH)}…`;
}

/** A name when known, else the shortened id; the full id is the title. */
function reference(
  value: unknown,
  lookup?: (id: string) => string | undefined,
): SummaryPart {
  if (typeof value !== "string") return UNAVAILABLE;
  const shown = lookup?.(value) ?? shortId(value);
  return shown === value ? value : { text: shown, title: value };
}

function list(parts: SummaryPart[]): SummaryPart[] {
  return parts.flatMap((part, index) => (index === 0 ? [part] : [", ", part]));
}

function evidence(value: unknown): SummaryPart[] {
  if (typeof value !== "string") return ["Rejected evidence ", UNAVAILABLE];
  if (value.startsWith(SPREAD_KEY_PREFIX))
    return [
      "Dismissed spread suggestion ",
      reference(value.slice(SPREAD_KEY_PREFIX.length), () => undefined),
    ].map((part) =>
      typeof part === "string" ? part : { ...part, title: value },
    );
  return ["Rejected evidence ", reference(value)];
}

function partsFor(
  proposal: SubmittedProposalDto["proposal"],
  refs: SummaryRefs,
): SummaryPart[][] {
  const p = proposal.payload;
  const strategy = (id: unknown) => reference(id, refs.strategy);
  const lifecycle = (id: unknown) => reference(id, refs.lifecycle);
  const campaign = (id: unknown) => reference(id, refs.campaign);
  const importRef = (id: unknown) => reference(id, refs.importName);
  const source = (value: unknown): SummaryPart[] => {
    const ref = object(value);
    const row = typeof ref.rowNumber === "number" ? ref.rowNumber : UNAVAILABLE;
    return [importRef(ref.importId), ` row ${row}`];
  };
  switch (proposal.kind) {
    case "spread_dismissal_withdrawal":
      return [["Withdrew spread dismissal ", ...evidence(p.evidenceHash)]];
    case "rejection":
      return [
        [...evidence(p.evidenceHash), p.reason ? ` · ${text(p.reason)}` : ""],
      ];
    case "group_split":
      return [
        [
          "Split ",
          strategy(p.parentStrategyId),
          " into ",
          ...list(strings(p.childStrategyIds).map(strategy)),
          ".",
        ],
      ];
    case "lifecycle_valuation":
      return [
        [
          `Price snapshot for ${text(p.account)} at ${text(p.asOf)} (${text(p.currency)}).`,
        ],
        ...records(p.marks).map((m) => [
          `${text(m.instrumentKey)}: ${text(m.price)}`,
        ]),
      ];
    case "notes":
      return [["Strategy ", strategy(p.strategyId), `: ${text(p.text)}`]];
    case "stop_loss":
      return [
        [
          "Set strategy ",
          strategy(p.strategyId),
          ` stop-loss price to ${text(p.price)}.`,
        ],
      ];
    case "identity_binding":
      return [
        [
          "Bind ",
          ...source(p.source),
          ` to ${text(p.canonicalIdentity)} with expected quantity ${text(p.expectedQuantity)}.`,
        ],
      ];
    case "manual_allocation":
      return [
        ["Allocate to strategy ", strategy(p.strategyId), "."],
        ...records(p.allocations).map((a) => [
          `${text(a.executionKey)}: quantity ${text(a.quantity)}, net cash ${text(a.netCash)}, broker P&L ${a.brokerPnl === null ? UNAVAILABLE : text(a.brokerPnl)}.`,
        ]),
      ];
    case "group_explicit":
      return [
        [
          "Group ",
          ...source(p.source),
          " into strategy ",
          strategy(p.strategyId),
          ".",
        ],
      ];
    case "group_merge":
      return [
        [
          "Merge ",
          ...list(strings(p.mergedStrategyIds).map(strategy)),
          " into ",
          strategy(p.chosenStrategyId),
          ".",
        ],
      ];
    case "lifecycle":
      return [
        [
          `${text(p.event)}: `,
          ...source(p.sourceRef),
          " → ",
          ...source(p.targetRef),
          ".",
        ],
      ];
    case "import_exclusion":
      return [
        ["Exclude import ", importRef(p.importId), " from the next rebuild."],
      ];
    case "import_inclusion":
      return [
        ["Include import ", importRef(p.importId), " in the next rebuild."],
      ];
    case "lifecycle_attachment":
      return [
        [`Call opening ${text(object(p.opening).executionKey)}.`],
        ...records(p.targets).map((t) => [
          `Attach ${text(t.quantity)} contracts to lifecycle `,
          lifecycle(t.lifecycleId),
          ".",
        ]),
      ];
    case "lifecycle_membership":
      return records(p.assignments).map((a) => [
        `Assign ${text(a.quantity)} of ${text(object(a.allocation).executionKey)} to lifecycle `,
        lifecycle(a.lifecycleId),
        ".",
      ]);
    case "lifecycle_attachment_rejection":
      return [
        [
          `Keep call opening ${text(object(p.callOpening).executionKey)} independent of lifecycles `,
          ...list(strings(p.candidateLifecycleIds).map(lifecycle)),
          ".",
        ],
        [text(p.reason)],
      ];
    case "wheel_campaign":
      return [
        [
          "Campaign ",
          campaign(p.campaignId),
          `: ${text(p.name)} (${text(p.account)}, ${text(p.currency)}, ${text(p.underlyingKey)}).`,
        ],
      ];
    case "wheel_campaign_membership":
      return [
        p.campaignId === null
          ? [
              "Remove lifecycle ",
              lifecycle(p.lifecycleId),
              " from its campaign.",
            ]
          : [
              "Add lifecycle ",
              lifecycle(p.lifecycleId),
              " to campaign ",
              campaign(p.campaignId),
              ".",
            ],
      ];
    default:
      return [
        [
          "Review this legacy proposal's rationale and evidence before accepting.",
        ],
      ];
  }
}

/**
 * Structured lines for a component that wants the full identifiers on hover:
 * render an object part as `<span title={part.title}>{part.text}</span>`.
 */
export function proposalSummaryParts(
  proposal: SubmittedProposalDto["proposal"],
  refs: SummaryRefs = {},
): SummaryPart[][] {
  const lines = partsFor(proposal, refs);
  return proposal.supersedesId
    ? [
        ...lines,
        ["Supersedes decision ", reference(proposal.supersedesId), "."],
      ]
    : lines;
}

function joined(
  lines: SummaryPart[][],
  pick: (part: { text: string; title: string }) => string,
): string[] {
  return lines.map((line) =>
    line.map((part) => (typeof part === "string" ? part : pick(part))).join(""),
  );
}

/**
 * Exact strings with every identifier in full, for approval cards where the
 * user must see precisely what a proposal names before accepting it. Plain
 * strings only; the component renders broker/user content as React text.
 */
export function proposalSummary(
  proposal: SubmittedProposalDto["proposal"],
): string[] {
  return joined(proposalSummaryParts(proposal), (part) => part.title);
}

/**
 * Readable strings for history lines: names where `refs` resolves them and
 * shortened identifiers otherwise. Use `proposalSummaryParts` (or
 * `ProposalSummaryLines`) when the full value should be available on hover.
 */
export function readableProposalSummary(
  proposal: SubmittedProposalDto["proposal"],
  refs: SummaryRefs = {},
): string[] {
  return joined(proposalSummaryParts(proposal, refs), (part) => part.text);
}
