import type { Execution } from "../api.js";
import { enumLabel } from "../labels.js";

/**
 * Every correction a person can record, named for what it does rather than
 * for the stored decision kind. `value` is the API kind and never changes;
 * `label` and `description` are display text only. `advanced` kinds change how
 * transactions are grouped or which files count, so they are previewed first
 * and kept out of the everyday note form.
 */
export const KINDS = [
  {
    value: "notes",
    label: "Add a note",
    description: "Write down why you took the trade or what you learned.",
    saveLabel: "Save note",
    consequential: false,
    advanced: false,
  },
  {
    value: "stop_loss",
    label: "Set a stop price",
    description: "Record the price at which you planned to exit.",
    saveLabel: "Save stop price",
    consequential: false,
    advanced: false,
  },
  {
    value: "group_explicit",
    label: "Move a transaction into a strategy",
    description:
      "Put one transaction in the strategy you choose instead of where the journal grouped it.",
    saveLabel: "Save",
    consequential: true,
    advanced: true,
  },
  {
    value: "manual_allocation",
    label: "Split a transaction between strategies",
    description:
      "Set how much of a transaction's quantity and cash belongs to a strategy.",
    saveLabel: "Save",
    consequential: true,
    advanced: true,
  },
  {
    value: "group_merge",
    label: "Merge strategies",
    description: "Combine several strategies into the one you keep.",
    saveLabel: "Save",
    consequential: true,
    advanced: true,
  },
  {
    value: "lifecycle",
    label: "Link two transactions",
    description:
      "Mark one transaction as the roll, assignment, exercise or expiry of another.",
    saveLabel: "Save",
    consequential: true,
    advanced: true,
  },
  {
    value: "identity_binding",
    label: "Match duplicate transactions",
    description:
      "Tell the journal that rows from different files are the same transaction.",
    saveLabel: "Save",
    consequential: true,
    advanced: true,
  },
  {
    value: "import_exclusion",
    label: "Leave out an imported file",
    description: "Ignore every row of a file from the next rebuild on.",
    saveLabel: "Save",
    consequential: true,
    advanced: true,
  },
  {
    value: "import_inclusion",
    label: "Restore an imported file",
    description: "Use a file you left out again from the next rebuild on.",
    saveLabel: "Save",
    consequential: true,
    advanced: true,
  },
  {
    value: "rejection",
    label: "Dismiss a suggestion",
    description:
      "Stop the assistant from repeating suggestions for evidence you have already reviewed.",
    saveLabel: "Save",
    consequential: true,
    advanced: true,
  },
] as const;

export type Kind = (typeof KINDS)[number]["value"];
export type KindDefinition = (typeof KINDS)[number];

/**
 * The one name a decision kind goes by everywhere it is shown: the picker,
 * the saved confirmation and the history. Kinds recorded elsewhere in the app
 * (lifecycle and campaign decisions) fall back to their humanized identifier.
 */
export function decisionKindLabel(kind: string): string {
  return (
    KINDS.find((entry) => entry.value === kind)?.label ??
    RECORDED_ELSEWHERE[kind]?.label ??
    enumLabel(kind)
  );
}

/**
 * Kinds saved by their own form rather than the correction picker, so they
 * are named in the history without being offered in `KINDS`.
 */
const RECORDED_ELSEWHERE: Readonly<
  Record<string, { label: string; description: string }>
> = {
  strategy_tags: {
    label: "Tag a trade",
    description:
      "Record the setup, mistake categories and tags of a trade for analysis.",
  },
};

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** Payload for a note on one strategy. Throws a message fit to show the user. */
export function noteDecision(strategyId: string, text: string) {
  if (strategyId === "") throw new Error("Select a strategy first.");
  if (text.trim() === "") throw new Error("Please enter note text.");
  return {
    kind: "notes",
    sources: [],
    strategyIds: [strategyId],
    payload: { strategyId, text: text.trim() },
  };
}

/** Payload for a stop price on one strategy. Throws a message fit to show the user. */
export function stopLossDecision(strategyId: string, price: string) {
  if (strategyId === "") throw new Error("Select a strategy first.");
  if (!DECIMAL.test(price.trim()))
    throw new Error("Enter a numeric stop loss price.");
  return {
    kind: "stop_loss",
    sources: [],
    strategyIds: [strategyId],
    payload: { strategyId, price: price.trim() },
  };
}

/**
 * Label that ties duplicate rows together. Rows of the same real transaction
 * share symbol, date and quantity, so each of them is offered the same label
 * and nobody has to invent or copy an identifier.
 */
export function defaultMatchLabel(
  execution: Pick<Execution, "instrument" | "date" | "quantity">,
): string {
  return [execution.instrument.symbol, execution.date, execution.quantity]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(" ");
}

export interface Built {
  payload: Record<string, unknown>;
  summary: string;
}

function sourceOf(execution: Execution) {
  const source = execution.sources[0];
  if (source === undefined) {
    throw new Error(`Execution ${execution.key} has no retained source row.`);
  }
  return { importId: source.importId, rowNumber: source.rowNumber };
}

interface Fields {
  kind: Kind;
  effectiveStrategyId: string;
  notes: string;
  stopPrice: string;
  importId: string;
  evidenceHash: string;
  reason: string;
  sourceKey: string;
  targetKey: string;
  canonical: string;
  expectedQuantity: string;
  chosenId: string;
  mergedIds: string[];
  lifecycleEvent: "assignment" | "exercise" | "expiry" | "roll";
  allocQuantity: string;
  allocCash: string;
  selectedExecution: Execution | undefined;
  strategyById: ReadonlyMap<string, { description: string }>;
  importList: readonly { id: string; filename: string }[];
  executions: readonly Execution[];
}
export function buildDecision({
  kind,
  effectiveStrategyId,
  notes,
  stopPrice,
  importId,
  evidenceHash,
  reason,
  sourceKey,
  targetKey,
  canonical,
  expectedQuantity,
  chosenId,
  mergedIds,
  lifecycleEvent,
  allocQuantity,
  allocCash,
  selectedExecution,
  strategyById,
  importList,
  executions,
}: Fields): Built {
  switch (kind) {
    case "notes": {
      return {
        payload: noteDecision(effectiveStrategyId, notes),
        summary: `Note on ${strategyById.get(effectiveStrategyId)?.description ?? effectiveStrategyId}: ${notes.trim()}`,
      };
    }
    case "stop_loss": {
      return {
        payload: stopLossDecision(effectiveStrategyId, stopPrice),
        summary: `Stop loss ${stopPrice.trim()} on ${strategyById.get(effectiveStrategyId)?.description ?? effectiveStrategyId}`,
      };
    }
    case "import_exclusion":
    case "import_inclusion": {
      const entry = importList.find((item) => item.id === importId);
      if (!entry) throw new Error("Select an import.");
      const verb = kind === "import_exclusion" ? "Leave out" : "Restore";
      return {
        payload: {
          kind,
          sources: [],
          strategyIds: [],
          payload: { importId },
        },
        summary: `${verb} imported file ${entry.filename}`,
      };
    }
    case "rejection": {
      if (evidenceHash.trim() === "")
        throw new Error("Choose the suggestion to dismiss.");
      return {
        payload: {
          kind,
          sources: [],
          strategyIds: [],
          payload: {
            evidenceHash: evidenceHash.trim(),
            ...(reason.trim() === "" ? {} : { reason: reason.trim() }),
          },
        },
        summary: `Dismiss suggestions based on evidence ${evidenceHash.trim()}`,
      };
    }
    case "identity_binding": {
      if (selectedExecution === undefined)
        throw new Error("Select a source execution.");
      const label = canonical.trim() || defaultMatchLabel(selectedExecution);
      if (label === "") throw new Error("Enter a matching label.");
      const quantity = expectedQuantity.trim() || selectedExecution.quantity;
      return {
        payload: {
          kind,
          sources: [sourceOf(selectedExecution)],
          strategyIds: [label],
          payload: {
            source: sourceOf(selectedExecution),
            canonicalIdentity: label,
            expectedQuantity: quantity,
          },
        },
        summary: `Match ${selectedExecution.instrument.symbol} (qty ${quantity}) under the label ${label}`,
      };
    }
    case "group_explicit": {
      if (effectiveStrategyId === "") throw new Error("Select a strategy.");
      if (selectedExecution === undefined)
        throw new Error("Select a source execution.");
      return {
        payload: {
          kind,
          sources: [sourceOf(selectedExecution)],
          strategyIds: [effectiveStrategyId],
          payload: {
            strategyId: effectiveStrategyId,
            source: sourceOf(selectedExecution),
          },
        },
        summary: `Move ${selectedExecution.instrument.symbol} into ${strategyById.get(effectiveStrategyId)?.description ?? effectiveStrategyId}`,
      };
    }
    case "group_merge": {
      if (chosenId === "") throw new Error("Choose the surviving strategy.");
      if (mergedIds.length === 0)
        throw new Error("Select at least one strategy to merge.");
      return {
        payload: {
          kind,
          sources: [],
          strategyIds: [chosenId, ...mergedIds],
          payload: {
            chosenStrategyId: chosenId,
            mergedStrategyIds: mergedIds,
          },
        },
        summary: `Merge ${mergedIds.length} strateg${mergedIds.length === 1 ? "y" : "ies"} into ${strategyById.get(chosenId)?.description ?? chosenId}`,
      };
    }
    case "lifecycle": {
      const source = executions.find((entry) => entry.key === sourceKey);
      const target = executions.find((entry) => entry.key === targetKey);
      if (source === undefined) throw new Error("Select a source execution.");
      if (target === undefined) throw new Error("Select a target execution.");
      return {
        payload: {
          kind,
          sources: [sourceOf(source), sourceOf(target)],
          strategyIds: [],
          payload: {
            event: lifecycleEvent,
            sourceRef: sourceOf(source),
            targetRef: sourceOf(target),
          },
        },
        summary: `${enumLabel(lifecycleEvent)} from ${source.instrument.symbol} to ${target.instrument.symbol}`,
      };
    }
    case "manual_allocation": {
      if (effectiveStrategyId === "") throw new Error("Select a strategy.");
      if (selectedExecution === undefined)
        throw new Error("Select a source execution.");
      const quantity = allocQuantity.trim() || selectedExecution.quantity;
      const netCash = allocCash.trim() || selectedExecution.netCash;
      if (!DECIMAL.test(quantity))
        throw new Error("Allocated quantity must be numeric.");
      if (!DECIMAL.test(netCash))
        throw new Error("Allocated cash must be numeric.");
      return {
        payload: {
          kind,
          sources: [sourceOf(selectedExecution)],
          strategyIds: [effectiveStrategyId],
          payload: {
            strategyId: effectiveStrategyId,
            source: sourceOf(selectedExecution),
            allocations: [
              {
                executionKey: selectedExecution.key,
                quantity,
                netCash,
                brokerPnl: selectedExecution.brokerPnl,
              },
            ],
          },
        },
        summary: `Allocate ${quantity} of ${selectedExecution.instrument.symbol} (cash ${netCash}) to ${strategyById.get(effectiveStrategyId)?.description ?? effectiveStrategyId}`,
      };
    }
  }
}
