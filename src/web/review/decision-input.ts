import type { Execution } from "../api.js";
export const KINDS = [
  { value: "notes", label: "Notes", consequential: false },
  { value: "stop_loss", label: "Stop loss", consequential: false },
  { value: "identity_binding", label: "Identity binding", consequential: true },
  { value: "group_explicit", label: "Group (explicit)", consequential: true },
  { value: "group_merge", label: "Merge strategies", consequential: true },
  { value: "lifecycle", label: "Lifecycle event", consequential: true },
  {
    value: "manual_allocation",
    label: "Manual allocation",
    consequential: true,
  },
  { value: "import_exclusion", label: "Exclude import", consequential: true },
  {
    value: "import_inclusion",
    label: "Reinstate import",
    consequential: true,
  },
  { value: "rejection", label: "Reject evidence", consequential: true },
] as const;

export type Kind = (typeof KINDS)[number]["value"];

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
      if (effectiveStrategyId === "")
        throw new Error("Select a strategy first.");
      if (notes.trim() === "") throw new Error("Please enter note text.");
      return {
        payload: {
          kind: "notes",
          sources: [],
          strategyIds: [effectiveStrategyId],
          payload: { strategyId: effectiveStrategyId, text: notes.trim() },
        },
        summary: `Note on ${strategyById.get(effectiveStrategyId)?.description ?? effectiveStrategyId}: ${notes.trim()}`,
      };
    }
    case "stop_loss": {
      if (effectiveStrategyId === "")
        throw new Error("Select a strategy first.");
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(stopPrice.trim()))
        throw new Error("Enter a numeric stop loss price.");
      return {
        payload: {
          kind: "stop_loss",
          sources: [],
          strategyIds: [effectiveStrategyId],
          payload: {
            strategyId: effectiveStrategyId,
            price: stopPrice.trim(),
          },
        },
        summary: `Stop loss ${stopPrice.trim()} on ${strategyById.get(effectiveStrategyId)?.description ?? effectiveStrategyId}`,
      };
    }
    case "import_exclusion":
    case "import_inclusion": {
      const entry = importList.find((item) => item.id === importId);
      if (!entry) throw new Error("Select an import.");
      const verb = kind === "import_exclusion" ? "Exclude" : "Reinstate";
      return {
        payload: {
          kind,
          sources: [],
          strategyIds: [],
          payload: { importId },
        },
        summary: `${verb} import ${entry.filename}`,
      };
    }
    case "rejection": {
      if (evidenceHash.trim() === "")
        throw new Error("Enter the evidence hash to reject.");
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
        summary: `Reject evidence ${evidenceHash.trim()}`,
      };
    }
    case "identity_binding": {
      if (selectedExecution === undefined)
        throw new Error("Select a source execution.");
      if (canonical.trim() === "")
        throw new Error("Enter the canonical identity.");
      const quantity = expectedQuantity.trim() || selectedExecution.quantity;
      return {
        payload: {
          kind,
          sources: [sourceOf(selectedExecution)],
          strategyIds: [canonical.trim()],
          payload: {
            source: sourceOf(selectedExecution),
            canonicalIdentity: canonical.trim(),
            expectedQuantity: quantity,
          },
        },
        summary: `Bind ${selectedExecution.instrument.symbol} (qty ${quantity}) to ${canonical.trim()}`,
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
        summary: `Group ${selectedExecution.instrument.symbol} into ${strategyById.get(effectiveStrategyId)?.description ?? effectiveStrategyId}`,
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
        summary: `${lifecycleEvent} from ${source.instrument.symbol} to ${target.instrument.symbol}`,
      };
    }
    case "manual_allocation": {
      if (effectiveStrategyId === "") throw new Error("Select a strategy.");
      if (selectedExecution === undefined)
        throw new Error("Select a source execution.");
      const quantity = allocQuantity.trim() || selectedExecution.quantity;
      const netCash = allocCash.trim() || selectedExecution.netCash;
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(quantity))
        throw new Error("Allocated quantity must be numeric.");
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(netCash))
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
