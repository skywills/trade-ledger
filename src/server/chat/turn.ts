// src/server/chat/turn.ts

import type { AgentSession } from "@nathapp/nax-agent";
import { Decimal } from "decimal.js";
import type { CostCoverage } from "../../shared/chat-api.js";
import { UsageMeter } from "../ai/session-host.js";
import type { Store } from "../storage/database.js";
import type { TurnAccumulator } from "./accumulator.js";
import { publicChatError } from "./errors.js";
import type { ThreadEventBus } from "./frames.js";
import type { ChatLimits } from "./service.js";
import {
  type ChatThread,
  readThread,
  type ThreadStatus,
  updateMessage,
  updateThread,
} from "./threads.js";

export interface TurnInput {
  readonly store: Store;
  readonly bus: ThreadEventBus;
  readonly session: AgentSession;
  readonly thread: ChatThread;
  readonly assistantMessageId: string;
  readonly prompt: string;
  readonly limits: ChatLimits;
  readonly hasProfilePricing: boolean;
  readonly accumulator: TurnAccumulator;
  readonly now: () => Date;
}

function threadBreach(
  thread: ChatThread,
  meter: UsageMeter,
  limits: ChatLimits,
): string | null {
  if (
    new Decimal(thread.cost)
      .plus(meter.costUsd)
      .greaterThan(limits.maxThreadCostUsd)
  )
    return "limit:thread_cost";
  if (
    thread.usage.generatedTokens + meter.usage.generatedTokens >
    limits.maxThreadGeneratedTokens
  )
    return "limit:thread_tokens";
  return null;
}

/** Drives one `send()` to completion and persists the outcome. Never throws. */
export async function runTurn(input: TurnInput): Promise<void> {
  const { store, bus, session, thread, accumulator: acc } = input;
  const meter = new UsageMeter(input.limits, input.hasProfilePricing);
  let cancelReason: string | null = null;
  let failure: ReturnType<typeof publicChatError> | null = null;
  const emit = (frames: ReturnType<TurnAccumulator["apply"]>) => {
    for (const f of frames) bus.emit(thread.id, f);
  };
  try {
    for await (const event of session.send(input.prompt)) {
      const pendingBefore = acc.pending;
      emit(acc.apply(event));
      if (acc.pending !== pendingBefore) {
        await updateThread(store, thread.id, {
          pending: acc.pending,
          status: acc.pending === null ? "running" : "waiting",
          now: input.now(),
        });
      }
      const breach =
        meter.observe(event) ?? threadBreach(thread, meter, input.limits);
      if (breach !== null && cancelReason === null) {
        cancelReason = breach;
        session.cancel(breach);
      }
    }
  } catch (error) {
    failure = publicChatError(error, "TURN_FAILED");
  }
  await finishTurn(input, meter, cancelReason, failure);
}

function outcomeOf(
  acc: TurnAccumulator,
  cancelReason: string | null,
  failure: string | null,
): { status: "complete" | "cancelled" | "failed"; error: string | null } {
  const end = acc.end;
  const status =
    end?.status === "completed" && failure === null
      ? "complete"
      : end?.status === "cancelled" && cancelReason === null
        ? "cancelled"
        : "failed";
  const error =
    status === "complete"
      ? null
      : (cancelReason ??
        failure ??
        end?.errorCode ??
        end?.status ??
        "TURN_FAILED");
  return { status, error };
}

function combinedCoverage(thread: ChatThread, turn: CostCoverage | undefined) {
  // Older journals retained the sum but did not record which turns were priced.
  const previous =
    thread.usage.costCoverage ??
    (new Decimal(thread.cost).greaterThan(0)
      ? "partial"
      : thread.usage.rounds > 0 ||
          thread.usage.inputTokens > 0 ||
          thread.usage.generatedTokens > 0
        ? "unpriced"
        : undefined);
  if (!previous) return turn;
  if (!turn || previous === turn) return previous;
  return "partial";
}

function addUsage(current: ChatThread["usage"], turn: UsageMeter["usage"]) {
  return {
    rounds: current.rounds + turn.rounds,
    inputTokens: current.inputTokens + turn.inputTokens,
    outputTokens: current.outputTokens + turn.outputTokens,
    generatedTokens: current.generatedTokens + turn.generatedTokens,
    cacheReadTokens: current.cacheReadTokens + turn.cacheReadTokens,
    cacheWriteTokens: current.cacheWriteTokens + turn.cacheWriteTokens,
  };
}

async function finishTurn(
  input: TurnInput,
  meter: UsageMeter,
  cancelReason: string | null,
  failure: ReturnType<typeof publicChatError> | null,
): Promise<void> {
  const { store, bus, thread, accumulator: acc } = input;
  const { status, error } = outcomeOf(acc, cancelReason, failure?.code ?? null);
  const turnCost = new Decimal(meter.costUsd).toFixed();
  await updateMessage(store, input.assistantMessageId, {
    content: acc.finalContent(),
    thinking: acc.thinking,
    tools: acc.tools,
    status,
    error,
    usage: meter.usage,
    cost: turnCost,
  }).catch(() => undefined);
  const current = readThread(store, thread.id) ?? thread;
  const coverage = combinedCoverage(current, meter.costCoverage);
  const usage = {
    ...addUsage(current.usage, meter.usage),
    ...(coverage && { costCoverage: coverage }),
  };
  const cost = new Decimal(current.cost).plus(turnCost).toFixed();
  const threadStatus: ThreadStatus =
    threadBreach(current, meter, input.limits) !== null
      ? "limit_reached"
      : "idle";
  const saved = await updateThread(store, thread.id, {
    status: threadStatus,
    pending: null,
    usage,
    cost,
    now: input.now(),
  }).catch(() => null);
  if (failure !== null)
    bus.emit(thread.id, {
      event: "error",
      data: failure,
    });
  bus.emit(thread.id, {
    event: "message",
    data: { messageId: input.assistantMessageId },
  });
  bus.emit(thread.id, {
    event: "thread",
    data: { status: saved?.status ?? threadStatus, usage, cost },
  });
}
