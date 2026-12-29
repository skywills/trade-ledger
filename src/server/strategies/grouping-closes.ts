import type { Execution } from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import { splitAmount } from "./allocation.js";
import { basisCloseAllocation } from "./grouping-basis.js";
import { basisPnlShares } from "./grouping-basis-pnl.js";
import {
  closeCandidates,
  equivalentOpeningLot,
} from "./grouping-close-candidates.js";
import { orderByKnownChronology } from "./grouping-close-order.js";
import { roleOf } from "./grouping-common.js";
import type { GroupingContext } from "./grouping-context.js";
import {
  fifoCloseAllocation,
  fifoLegAmounts,
  reportedLegAmounts,
} from "./grouping-fifo.js";
import { sameInstrument, signOf } from "./matching.js";
import { addLeg, legOf, makeIssue } from "./projection.js";

export function matchCloses(context: GroupingContext): Execution[] {
  const {
    ledger,
    executionByKey,
    resolveId,
    addIssue,
    draftFor,
    availableOf,
    residualNetCash,
    residualBrokerPnl,
    recordConsumption,
  } = context;
  // 4. Closes are matched to known openings by contract, lot evidence, and
  //    a unique compatible remaining position. Only the residual of a
  //    partially allocated execution is auto-matched; ambiguity or a missing
  //    opening becomes an unresolved review item rather than an invented match.
  const closeExecutions = ledger.executions.filter(
    (execution) =>
      execution.event !== "unsupported" &&
      roleOf(execution) === "close" &&
      !availableOf(execution).isZero(),
  );
  const lotKey = (account: string | undefined, tradeId: string | undefined) =>
    JSON.stringify([account, tradeId]);
  const lotsByTrade = groupBy(ledger.lots, (row) =>
    lotKey(row.fields.ClientAccountID?.trim(), row.fields.TradeID?.trim()),
  );
  const orderedCloseExecutions = orderByKnownChronology(closeExecutions);
  for (const close of orderedCloseExecutions) {
    const closeQuantity = availableOf(close).toFixed();

    const tradeId = close.brokerIds.TradeID;
    const lots = tradeId
      ? (lotsByTrade.get(lotKey(close.account, tradeId)) ?? [])
      : [];
    // Reported lots resolve against inventory before retained manual slices.
    const {
      candidates: compatible,
      exposures,
    }: ReturnType<typeof closeCandidates> = lots.length
      ? { candidates: [], exposures: new Map() }
      : closeCandidates(context, close, closeQuantity);
    const exposureCandidates = [...exposures.keys()];
    const equivalent =
      lots.length === 0 && exposureCandidates.length > 1
        ? equivalentOpeningLot(
            exposureCandidates,
            close,
            closeQuantity,
            executionByKey,
          )
        : undefined;
    const candidates = equivalent === undefined ? compatible : [equivalent];
    // Even when strategy ownership is certain, basis can identify which
    // option fill remains available for the next close.
    const singleOwner =
      exposureCandidates.length === 1 ? exposureCandidates[0] : undefined;
    const singleOwnerBasis =
      singleOwner !== undefined &&
      close.instrument.assetClass === "OPT" &&
      close.basis !== null &&
      signOf(close.basis) !== 0 &&
      singleOwner.openingLegs.length > 1;
    const needsBasisChoice =
      singleOwnerBasis ||
      exposureCandidates.length > 1 ||
      candidates.length !== 1;
    const basisAllocation =
      lots.length === 0 && equivalent === undefined && needsBasisChoice
        ? basisCloseAllocation(context, close, closeQuantity, exposures)
        : undefined;
    if (basisAllocation !== undefined && basisAllocation !== null) {
      const netCash = residualNetCash(close);
      const brokerPnl = residualBrokerPnl(close);
      const shares = splitAmount(
        netCash,
        basisAllocation.map((part) => ({
          strategyId: part.draft.id,
          quantity: part.quantity,
        })),
      );
      const pnlShares = basisPnlShares(close, basisAllocation, shares);
      for (const part of basisAllocation) {
        const cash = shares.find((share) => share.strategyId === part.draft.id);
        if (cash === undefined)
          throw new Error("Missing basis allocation cash");
        addLeg(
          part.draft,
          legOf(close, "close", {
            quantity: part.quantity,
            netCash: cash.amount,
            ...(part.lots === undefined ? {} : { basisLots: part.lots }),
            // Basis-reconciled amounts are intentionally reported in the
            // separate "basis-reconciled" tier, not the estimated-P&L warning
            // tier. Distinguish basis-supported attribution from the
            // proportional fallback; both preserve the broker's execution
            // total.
            brokerPnl:
              basisAllocation.length === 1
                ? brokerPnl
                : (pnlShares?.get(part.draft.id) ?? null),
            pnlEstimated: false,
            ...(pnlShares === null
              ? {}
              : { pnlAttribution: "basis-reconciled" as const }),
          }),
        );
      }
      recordConsumption(close, closeQuantity, netCash, brokerPnl);
      continue;
    }

    // One broker fill can belong to several owners after a manual split. Its
    // slices have no FIFO order. Preserve the only owner that covers the close.
    const singleOpening =
      candidates.length === 1 &&
      exposureCandidates.length > 1 &&
      new Set(
        exposureCandidates.flatMap((draft) =>
          draft.openingLegs
            .filter((leg) => sameInstrument(leg.instrument, close.instrument))
            .map((leg) => leg.executionKey),
        ),
      ).size === 1;
    if (
      lots.length === 0 &&
      candidates.length === 1 &&
      (basisAllocation !== null || singleOwnerBasis) &&
      (equivalent !== undefined ||
        exposureCandidates.length <= 1 ||
        singleOpening)
    ) {
      const target = candidates[0];
      if (target !== undefined) {
        const netCash = residualNetCash(close);
        const brokerPnl = residualBrokerPnl(close);
        const fills = singleOwnerBasis
          ? undefined
          : fifoCloseAllocation(
              context,
              close,
              closeQuantity,
              [target],
              exposures,
            )?.[0]?.lots;
        addLeg(
          target,
          legOf(close, "close", {
            quantity: closeQuantity,
            ...(fills ? { basisLots: fills } : {}),
            netCash,
            brokerPnl,
          }),
        );
        recordConsumption(close, closeQuantity, netCash, brokerPnl);
        continue;
      }
    }

    // Older partial holdings participate even if a newer holding could cover
    // the entire close.
    const netCash = residualNetCash(close);
    const brokerPnl = residualBrokerPnl(close);
    const fifo = lots.length
      ? undefined
      : fifoCloseAllocation(
          context,
          close,
          closeQuantity,
          exposureCandidates.length > 1 ? exposureCandidates : candidates,
          exposures,
        );
    const amounts = lots.length
      ? reportedLegAmounts(
          context,
          close,
          closeQuantity,
          lots,
          netCash,
          brokerPnl,
        )
      : fifo && fifoLegAmounts(context, close, fifo, netCash, brokerPnl);
    if (amounts !== undefined) {
      for (const part of amounts) {
        addLeg(
          part.draft,
          legOf(close, "close", {
            quantity: part.quantity,
            basisLots: part.lots,
            ...(lots.length ? { reportedLots: part.lots } : {}),
            netCash: part.netCash,
            brokerPnl: part.brokerPnl,
            ...(part.pnlEstimated
              ? { pnlEstimated: true, pnlAttribution: "estimated" as const }
              : {}),
          }),
          part.retained,
        );
      }
      recordConsumption(close, closeQuantity, netCash, brokerPnl);
      continue;
    }

    if (
      lots.length > 0 ||
      candidates.length > 1 ||
      (candidates.length === 1 && exposureCandidates.length > 1) ||
      basisAllocation === null
    ) {
      addIssue(
        makeIssue("AMBIGUOUS_CLOSE", close.sources, "warning", close.key),
      );
    } else {
      addIssue(
        makeIssue("MISSING_OPENING", close.sources, "warning", close.key),
      );
    }
    const id = resolveId(close.account, [close.key]);
    const draft = draftFor(id, close.account, close.currency, close.sources);
    addLeg(
      draft,
      legOf(close, "close", { quantity: closeQuantity, netCash, brokerPnl }),
    );
    recordConsumption(close, closeQuantity, netCash, brokerPnl);
    draft.unresolved = true;
    draft.complete = false;
  }
  return orderedCloseExecutions;
}
