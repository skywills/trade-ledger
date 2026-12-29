// test/integration/chat.test.ts
import { afterEach, describe, expect, it } from "vitest";
import { testProfile } from "../../src/server/ai/compatibility.js";
import { createDefaultSecretResolver } from "../../src/server/ai/credentials.js";
import {
  saveProfile,
  selectDefaultProfile,
} from "../../src/server/ai/profiles.js";
import { acceptProposal } from "../../src/server/ai/proposals.js";
import { listRunsForThread, readRun } from "../../src/server/ai/runs.js";
import { modelRefFor } from "../../src/server/ai/session-host.js";
import {
  activeLedgerSnapshot,
  activeProjection,
  BuildScheduler,
} from "../../src/server/builds/service.js";
import type { ChatFrame } from "../../src/server/chat/frames.js";
import { type ChatLimits, ChatService } from "../../src/server/chat/service.js";
import {
  createThread,
  listMessages,
  readThread,
} from "../../src/server/chat/threads.js";
import {
  commitImport,
  listImports,
  previewImport,
} from "../../src/server/imports/service.js";
import { JobService } from "../../src/server/jobs/service.js";
import type { Store } from "../../src/server/storage/database.js";
import { fixtures } from "../fixtures/scenarios.js";
import { profileInput, seedLedger, verifiedProfile } from "../helpers/chat.js";
import {
  type InferencePlanStep,
  type InferenceServer,
  startInferenceServer,
} from "../helpers/inference-server.js";
import { proposalFixture } from "../helpers/proposal-fixture.js";
import { createTestStore, type TestStore } from "../helpers/store.js";

const stores: TestStore[] = [];
const servers: InferenceServer[] = [];
const services: ChatService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.close()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await Promise.all(stores.splice(0).map((s) => s.dispose()));
});

async function harness(
  plan: InferencePlanStep[],
  limits: Partial<ChatLimits> = {},
  server: { delayMs?: number; planDelayMs?: number; empty?: boolean } = {},
  profileMaxTokens?: number,
) {
  const t = await createTestStore();
  stores.push(t);
  if (!server.empty) await seedLedger(t.store);
  const { empty: _empty, ...inferenceOptions } = server;
  const inference = await startInferenceServer({
    mode: "tool-call",
    plan,
    planGateTool: "get_pnl_summary",
    ...inferenceOptions,
  });
  servers.push(inference);
  const profile =
    profileMaxTokens === undefined
      ? await verifiedProfile(t.store, inference)
      : await saveProfile(
          t.store,
          {
            ...profileInput("chat-local", inference.url),
            contextWindow: 65536,
            maxTokens: profileMaxTokens,
          },
          null,
        );
  if (profileMaxTokens !== undefined) {
    const check = await testProfile(
      t.store,
      profile.id,
      new AbortController().signal,
    );
    expect(check.status).toBe("verified");
  }
  const jobs = new JobService(t.store);
  const chat = new ChatService({
    store: t.store,
    secrets: createDefaultSecretResolver(),
    jobs,
    scheduler: new BuildScheduler(t.store, {}, jobs),
    limits,
  });
  services.push(chat);
  return { store: t.store, chat, profile, inference };
}

async function waitIdle(store: Store, threadId: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const thread = readThread(store, threadId);
    if (
      thread !== null &&
      thread.status !== "running" &&
      thread.status !== "waiting"
    )
      return thread;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("thread did not become idle");
}

describe("ChatService read-only turns", () => {
  it("retains partial cost coverage when a previously unpriced conversation starts using explicit rates", async () => {
    const h = await harness(
      [
        { kind: "text", text: "Hello." },
        { kind: "text", text: "Hello again." },
      ],
      {},
      { empty: true },
    );
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "unpriced",
      text: "Hello",
    });
    const complete = await waitIdle(h.store, thread.id);
    expect(complete.usage.costCoverage).toBe("unpriced");
    await saveProfile(
      h.store,
      {
        ...h.profile,
        pricing: { input: 2, output: 5, cacheRead: 0, cacheWrite: 0 },
      },
      h.profile.revision,
    );
    const check = await testProfile(
      h.store,
      h.profile.id,
      new AbortController().signal,
    );
    expect(check.status).toBe("verified");
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "priced",
      text: "Hello again",
    });
    const mixed = await waitIdle(h.store, thread.id);
    expect(mixed.usage.costCoverage).toBe("partial");
  });

  it.each(["normal", "empty", "stale"])(
    "offers and executes analytics and lifecycle tools on a %s build",
    async (state) => {
      const h = await harness(
        [
          {
            kind: "tool-call",
            toolName: "get_analytics_summary",
            arguments: {},
          },
          { kind: "tool-call", toolName: "list_lifecycles", arguments: {} },
          {
            kind: "text",
            text: "The completed lifecycle result is available.",
          },
        ],
        {},
        { empty: state === "empty" },
      );
      if (state === "stale") {
        const preview = await previewImport(h.store, {
          filename: "later.csv",
          bytes: fixtures.partialFills,
          timezone: "UTC",
        });
        await commitImport(h.store, preview.id);
      }
      const thread = await h.chat.createThread({ profileId: h.profile.id });
      const { assistantMessageId } = await h.chat.sendMessage(thread.id, {
        clientMessageId: "analytics",
        text: "Explain my performance and lifecycles",
      });
      await waitIdle(h.store, thread.id);
      const assistant = listMessages(h.store, thread.id).find(
        (m) => m.id === assistantMessageId,
      );
      expect(assistant?.status).toBe("complete");
      expect(assistant?.tools.map((t) => t.name)).toEqual([
        "get_analytics_summary",
        "list_lifecycles",
      ]);
      expect(assistant?.tools.every((t) => !t.isError)).toBe(true);
      const toolContents = h.inference
        .receivedRequests()
        .flatMap(
          (r) =>
            (
              r.json as {
                messages?: { role?: string; content?: unknown }[];
              } | null
            )?.messages ?? [],
        )
        .filter((m) => m.role === "tool")
        .map((m) => m.content)
        .join("\n");
      expect(toolContents).toContain(`"stale":${state === "stale"}`);
      if (state === "empty") expect(toolContents).toContain('"buildId":null');
    },
  );

  it("offers position and export tools and returns a build-pinned download link", async () => {
    const plan: InferencePlanStep[] = [];
    const h = await harness(plan);
    const buildId = activeProjection(h.store).buildId;
    const href = `/api/analytics/export?dataset=summary&unit=strategy&currency=USD&basis=broker&scope=closed&expectedBuildId=${buildId}`;
    plan.push(
      {
        kind: "tool-call",
        toolName: "get_open_positions_summary",
        arguments: { expectedBuildId: buildId },
      },
      {
        kind: "tool-call",
        toolName: "export_analytics",
        arguments: {
          dataset: "summary",
          unit: "strategy",
          currency: "USD",
          expectedBuildId: buildId,
        },
      },
      { kind: "text", text: `[Download CSV](${href})` },
    );
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    const { assistantMessageId } = await h.chat.sendMessage(thread.id, {
      clientMessageId: "export",
      text: "Show current quantities and export analytics",
    });
    await waitIdle(h.store, thread.id);
    const assistant = listMessages(h.store, thread.id).find(
      (m) => m.id === assistantMessageId,
    );
    expect(assistant?.tools.map((t) => t.name)).toEqual([
      "get_open_positions_summary",
      "export_analytics",
    ]);
    expect(assistant?.tools.every((t) => !t.isError)).toBe(true);
    expect(assistant?.content).toBe(`[Download CSV](${href})`);
    const contents = h.inference
      .receivedRequests()
      .flatMap(
        (r) =>
          (
            r.json as {
              messages?: { role?: string; content?: unknown }[];
            } | null
          )?.messages ?? [],
      )
      .filter((m) => m.role === "tool")
      .map((m) => m.content)
      .join("\n");
    expect(contents).toContain('"downloadUrl":"/api/analytics/export?');
    expect(contents).toContain(`expectedBuildId=${buildId}`);
    expect(contents).not.toContain('"csv":');
  });

  it("runs a tool-using turn and persists the final answer", async () => {
    const h = await harness([
      { kind: "tool-call", toolName: "get_pnl_summary", arguments: {} },
      { kind: "text", text: "Your USD P&L is shown above." },
    ]);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    const frames: ChatFrame[] = [];
    h.chat.bus.subscribe(thread.id, (f) => frames.push(f));
    const { assistantMessageId } = await h.chat.sendMessage(thread.id, {
      clientMessageId: "c1",
      text: "What is my P&L?",
    });
    const done = await waitIdle(h.store, thread.id);
    expect(done.status).toBe("idle");
    const assistant = listMessages(h.store, thread.id).find(
      (m) => m.id === assistantMessageId,
    );
    expect(assistant).toMatchObject({
      status: "complete",
      content: "Your USD P&L is shown above.",
    });
    expect(assistant?.tools.map((t) => t.name)).toEqual(["get_pnl_summary"]);
    expect(frames.map((f) => f.event)).toEqual(
      expect.arrayContaining(["tool", "message", "thread"]),
    );
  });

  it("refuses a second send while a turn runs and dedupes clientMessageId", async () => {
    const h = await harness(
      [{ kind: "text", text: "slow" }],
      {},
      { delayMs: 300 },
    );
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    const first = await h.chat.sendMessage(thread.id, {
      clientMessageId: "same",
      text: "hi",
    });
    const again = await h.chat.sendMessage(thread.id, {
      clientMessageId: "same",
      text: "hi",
    });
    expect(again).toEqual(first);
    await expect(
      h.chat.sendMessage(thread.id, { clientMessageId: "other", text: "hi" }),
    ).rejects.toMatchObject({ code: "THREAD_BUSY" });
    await waitIdle(h.store, thread.id);
    expect(
      listMessages(h.store, thread.id).filter((m) => m.role === "user"),
    ).toHaveLength(1);
  });

  it("continues the same conversation after an idle close (resume)", async () => {
    const h = await harness([
      { kind: "text", text: "one" },
      { kind: "text", text: "two" },
    ]);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "a",
      text: "first",
    });
    await waitIdle(h.store, thread.id);
    await h.chat.sweepIdle(0);
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "b",
      text: "second",
    });
    await waitIdle(h.store, thread.id);
    const last = h.inference.receivedRequests().at(-1)?.body ?? "";
    expect(last).toContain("first");
  });

  it("finishes the admitted turn and resumes its transcript on the newly verified endpoint", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = await harness([
      { kind: "text", text: "First endpoint reply", beforeReply: () => gate },
    ]);
    const next = await startInferenceServer({
      mode: "tool-call",
      planGateTool: "get_pnl_summary",
      plan: [{ kind: "text", text: "Replacement endpoint reply" }],
    });
    servers.push(next);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    const followUp = { clientMessageId: "b", text: "Follow-up after edit" };
    try {
      await h.chat.sendMessage(thread.id, {
        clientMessageId: "a",
        text: "First conversation prompt",
      });
      await expect
        .poll(() => h.inference.receivedRequests().at(-1)?.body)
        .toContain("First conversation prompt");
      await saveProfile(
        h.store,
        { ...h.profile, endpoint: next.url },
        h.profile.revision,
      );
      await h.chat.sweepIdle(0);
      await expect(
        h.chat.sendMessage(thread.id, followUp),
      ).rejects.toMatchObject({
        code: "THREAD_BUSY",
      });
    } finally {
      release();
    }
    await waitIdle(h.store, thread.id);
    expect(listMessages(h.store, thread.id).at(-1)).toMatchObject({
      status: "complete",
      content: "First endpoint reply",
    });
    await expect(h.chat.sendMessage(thread.id, followUp)).rejects.toMatchObject(
      {
        code: "PROFILE_NOT_VERIFIED",
      },
    );
    const check = await testProfile(
      h.store,
      h.profile.id,
      new AbortController().signal,
    );
    expect(check.status).toBe("verified");
    await h.chat.sendMessage(thread.id, followUp);
    await waitIdle(h.store, thread.id);
    expect(
      h.inference
        .receivedRequests()
        .some((r) => r.body.includes(followUp.text)),
    ).toBe(false);
    const resumed = next.receivedRequests().at(-1)?.body;
    expect(resumed).toContain(followUp.text);
    expect(resumed).toContain("First endpoint reply");
    expect(listMessages(h.store, thread.id).at(-1)).toMatchObject({
      status: "complete",
      content: "Replacement endpoint reply",
    });
  });

  it("refreshes a stored thread with a null profile ID when two defaults share a revision", async () => {
    const h = await harness([{ kind: "text", text: "Original reply" }]);
    await selectDefaultProfile(h.store, h.profile.id);
    const thread = await createThread(h.store, {
      profileId: null,
      modelRef: modelRefFor(h.profile),
      sessionId: "chat-default-test",
      title: "Conversation",
      cloudConfirmed: false,
      seed: null,
      now: new Date(),
    });
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "a",
      text: "Original prompt",
    });
    await waitIdle(h.store, thread.id);
    const next = await startInferenceServer({
      mode: "tool-call",
      planGateTool: "get_pnl_summary",
      plan: [{ kind: "text", text: "New default reply" }],
    });
    servers.push(next);
    const replacement = await verifiedProfile(h.store, next, "second-default");
    expect(replacement.revision).toBe(h.profile.revision);
    await selectDefaultProfile(h.store, replacement.id);
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "b",
      text: "New default prompt",
    });
    await waitIdle(h.store, thread.id);
    expect(listMessages(h.store, thread.id).at(-1)?.content).toBe(
      "New default reply",
    );
    expect(
      h.inference
        .receivedRequests()
        .some((r) => r.body.includes("New default prompt")),
    ).toBe(false);
  });

  it("refuses sends once the thread token cap is reached", async () => {
    const h = await harness([{ kind: "text", text: "x" }], {
      maxThreadGeneratedTokens: 1,
    });
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    await h.chat.sendMessage(thread.id, { clientMessageId: "a", text: "hi" });
    expect((await waitIdle(h.store, thread.id)).status).toBe("limit_reached");
    await expect(
      h.chat.sendMessage(thread.id, { clientMessageId: "b", text: "hi" }),
    ).rejects.toMatchObject({ code: "THREAD_LIMIT_REACHED" });
  });

  it("refuses a send when the profile's model changed after creation", async () => {
    const h = await harness([{ kind: "text", text: "x" }]);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    const edited = await saveProfile(
      h.store,
      {
        ...profileInput("chat-local", h.inference.url),
        id: h.profile.id,
        modelId: "other-model",
      },
      h.profile.revision,
    );
    await testProfile(h.store, edited.id, new AbortController().signal);
    await expect(
      h.chat.sendMessage(thread.id, { clientMessageId: "a", text: "hi" }),
    ).rejects.toMatchObject({ code: "THREAD_MODEL_CHANGED" });
  });

  it("never offers forbidden built-in tools", async () => {
    const h = await harness([{ kind: "text", text: "x" }]);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    await h.chat.sendMessage(thread.id, { clientMessageId: "a", text: "hi" });
    await waitIdle(h.store, thread.id);
    const { FORBIDDEN_TOOL_NAMES } = await import(
      "../../src/server/ai/tools.js"
    );
    const offered = new Set<string>();
    for (const r of h.inference.receivedRequests()) {
      for (const t of (
        r.json as { tools?: { function?: { name?: string } }[] } | null
      )?.tools ?? []) {
        if (t.function?.name !== undefined) offered.add(t.function.name);
      }
    }
    expect(offered.has("get_pnl_summary")).toBe(true);
    for (const name of FORBIDDEN_TOOL_NAMES)
      expect(offered.has(name)).toBe(false);
  });

  it("admits exactly one of two concurrent sends", async () => {
    const h = await harness(
      [{ kind: "text", text: "slow" }],
      {},
      { delayMs: 300 },
    );
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    const results = await Promise.allSettled([
      h.chat.sendMessage(thread.id, { clientMessageId: "x1", text: "hi" }),
      h.chat.sendMessage(thread.id, { clientMessageId: "x2", text: "hi" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: "THREAD_BUSY" });
    await waitIdle(h.store, thread.id);
    expect(
      listMessages(h.store, thread.id).filter((m) => m.role === "user"),
    ).toHaveLength(1);
  });

  it("cancels a send requested before the session opens", async () => {
    const h = await harness([{ kind: "text", text: "never" }]);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    const { assistantMessageId } = await h.chat.sendMessage(thread.id, {
      clientMessageId: "c",
      text: "hi",
    });
    h.chat.cancel(thread.id);
    expect((await waitIdle(h.store, thread.id)).status).toBe("idle");
    const assistant = listMessages(h.store, thread.id).find(
      (m) => m.id === assistantMessageId,
    );
    expect(assistant?.status).toBe("cancelled");
  });
});

describe("shutdown", () => {
  it("stops a turn that is still opening or in its first round", async () => {
    const h = await harness(
      [{ kind: "text", text: "slow" }],
      {},
      { planDelayMs: 20_000 },
    );
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    await h.chat.sendMessage(thread.id, { clientMessageId: "s", text: "hi" });
    const started = Date.now();
    await h.chat.close();
    expect(Date.now() - started).toBeLessThan(10_000);
    const after = readThread(h.store, thread.id);
    expect(after?.status).not.toBe("running");
    expect(after?.status).not.toBe("waiting");
  }, 30_000);
});

describe("write tools need the user's approval", () => {
  for (const decision of ["allow", "deny"] as const) {
    it(`commit_import ${decision === "allow" ? "commits and rebuilds" : "changes nothing"} on ${decision}`, async () => {
      const t = await createTestStore();
      stores.push(t);
      const preview = await previewImport(t.store, {
        filename: "chat.csv",
        bytes: fixtures.spread,
        timezone: "UTC",
      });
      const inference = await startInferenceServer({
        mode: "tool-call",
        planGateTool: "get_pnl_summary",
        plan: [
          {
            kind: "tool-call",
            toolName: "commit_import",
            arguments: { previewId: preview.id },
          },
          { kind: "text", text: "finished" },
        ],
      });
      servers.push(inference);
      const profile = await verifiedProfile(t.store, inference);
      const jobs = new JobService(t.store);
      const chat = new ChatService({
        store: t.store,
        secrets: createDefaultSecretResolver(),
        jobs,
        scheduler: new BuildScheduler(t.store, {}, jobs),
      });
      services.push(chat);
      const thread = await chat.createThread({ profileId: profile.id });
      chat.bus.subscribe(thread.id, (frame) => {
        if (frame.event === "approval")
          chat.answer(thread.id, frame.data.requestId, { decision });
      });
      await chat.sendMessage(thread.id, {
        clientMessageId: "c",
        text: "import it",
        attachments: [{ previewId: preview.id, filename: "chat.csv" }],
      });
      await waitIdle(t.store, thread.id);
      const assistant = listMessages(t.store, thread.id).find(
        (m) => m.role === "assistant",
      );
      expect(assistant?.tools[0]).toMatchObject({
        name: "commit_import",
        approval: decision === "allow" ? "allowed" : "denied",
      });
      expect(listImports(t.store)).toHaveLength(decision === "allow" ? 1 : 0);
      const buildJobs = t.store.db
        .prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'rebuild'")
        .get() as { n: number };
      expect(buildJobs.n > 0).toBe(decision === "allow");
    });
  }

  it("persists a pending approval on the thread while waiting", async () => {
    const t = await createTestStore();
    stores.push(t);
    const inference = await startInferenceServer({
      mode: "tool-call",
      planGateTool: "get_pnl_summary",
      plan: [
        { kind: "tool-call", toolName: "create_backup", arguments: {} },
        { kind: "text", text: "ok" },
      ],
    });
    servers.push(inference);
    const profile = await verifiedProfile(t.store, inference);
    const jobs = new JobService(t.store);
    const chat = new ChatService({
      store: t.store,
      secrets: createDefaultSecretResolver(),
      jobs,
      scheduler: new BuildScheduler(t.store, {}, jobs),
    });
    services.push(chat);
    const thread = await chat.createThread({ profileId: profile.id });
    const seen = new Promise<string>((resolve) =>
      chat.bus.subscribe(thread.id, (f) => {
        if (f.event === "approval") resolve(f.data.requestId);
      }),
    );
    await chat.sendMessage(thread.id, { clientMessageId: "c", text: "backup" });
    const requestId = await seen;
    await expect
      .poll(() => readThread(t.store, thread.id))
      .toMatchObject({
        status: "waiting",
        pending: { kind: "approval", requestId, text: "Create a backup" },
      });
    chat.answer(thread.id, requestId, { decision: "deny" });
    await waitIdle(t.store, thread.id);
  });
});

describe("proposals from chat", () => {
  it("records the profile that produced a proposal when the profile changes mid-turn", async () => {
    const plan: InferencePlanStep[] = [];
    const h = await harness(plan);
    const execution = activeLedgerSnapshot(h.store)?.executions[0];
    if (!execution) throw new Error("missing seeded execution");
    const next = await startInferenceServer({ mode: "tool-call" });
    servers.push(next);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    plan.push(
      {
        kind: "tool-call",
        toolName: "submit_proposal",
        arguments: {
          kind: "manual_allocation",
          payload: {
            strategyId: "strategy-test",
            source: execution.sources[0],
            allocations: [
              {
                executionKey: execution.key,
                quantity: execution.quantity,
                netCash: execution.netCash,
                brokerPnl: null,
              },
            ],
          },
        },
        beforeReply: () => gate,
      },
      { kind: "text", text: "Proposal submitted" },
    );
    const prompt = "Propose an allocation on the original endpoint";
    try {
      await h.chat.sendMessage(thread.id, {
        clientMessageId: "proposal",
        text: prompt,
      });
      await expect
        .poll(() => h.inference.receivedRequests().at(-1)?.body)
        .toContain(prompt);
      await saveProfile(
        h.store,
        { ...h.profile, endpoint: next.url },
        h.profile.revision,
      );
      const check = await testProfile(
        h.store,
        h.profile.id,
        new AbortController().signal,
      );
      expect(check.status).toBe("verified");
    } finally {
      release();
    }
    await waitIdle(h.store, thread.id);
    const runs = listRunsForThread(h.store, thread.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.profileSnapshot).toMatchObject({
      id: h.profile.id,
      revision: h.profile.revision,
      endpoint: h.inference.url,
    });
  });

  it("previews then submits a lifecycle attachment without writing a decision", async () => {
    const fixture = await proposalFixture();
    stores.push(fixture);
    const proposal = {
      kind: "lifecycle_attachment",
      payload: {
        opening: fixture.suggestion.callOpening,
        targets: [{ lifecycleId: fixture.target.id, quantity: "-1" }],
      },
    };
    const inference = await startInferenceServer({
      mode: "tool-call",
      planGateTool: "get_pnl_summary",
      plan: [
        {
          kind: "tool-call",
          toolName: "preview_proposal",
          arguments: {
            proposal,
            expectedBuildId: fixture.expected.buildId,
            expectedWatermark: 0,
          },
        },
        { kind: "tool-call", toolName: "submit_proposal", arguments: proposal },
        { kind: "text", text: "The attachment is pending your acceptance." },
      ],
    });
    servers.push(inference);
    const profile = await verifiedProfile(fixture.store, inference);
    const jobs = new JobService(fixture.store);
    const chat = new ChatService({
      store: fixture.store,
      secrets: createDefaultSecretResolver(),
      jobs,
      scheduler: new BuildScheduler(fixture.store, {}, jobs),
    });
    services.push(chat);
    const thread = await chat.createThread({ profileId: profile.id });
    const sent = await chat.sendMessage(thread.id, {
      clientMessageId: "lifecycle",
      text: "Preview and propose the covered call attachment",
    });
    await waitIdle(fixture.store, thread.id);
    const message = listMessages(fixture.store, thread.id).find(
      (m) => m.id === sent.assistantMessageId,
    );
    expect(message?.tools.map((t) => t.name)).toEqual([
      "preview_proposal",
      "submit_proposal",
    ]);
    expect(message?.tools.every((t) => !t.isError)).toBe(true);
    expect(
      listRunsForThread(fixture.store, thread.id)[0]?.proposals[0],
    ).toMatchObject({
      accepted: false,
      proposal: { kind: "lifecycle_attachment" },
    });
    expect(
      fixture.store.db.prepare("SELECT count(*) AS n FROM decisions").get(),
    ).toEqual({ n: 0 });
  });

  it("records proposals on a thread run and keeps a mid-turn acceptance", async () => {
    const t = await createTestStore();
    stores.push(t);
    const { ledger } = await seedLedger(t.store);
    const execution = ledger.executions[0];
    if (execution === undefined) throw new Error("no execution");
    const proposal = {
      kind: "manual_allocation",
      strategyIds: ["strategy-test"],
      sources: execution.sources,
      rationale: "r",
      payload: {
        strategyId: "strategy-test",
        source: execution.sources[0],
        allocations: [
          {
            executionKey: execution.key,
            quantity: execution.quantity,
            netCash: execution.netCash,
            brokerPnl: null,
          },
        ],
      },
    };
    const inference = await startInferenceServer({
      mode: "tool-call",
      planGateTool: "get_pnl_summary",
      plan: [
        { kind: "tool-call", toolName: "submit_proposal", arguments: proposal },
        { kind: "tool-call", toolName: "create_backup", arguments: {} }, // blocks on approval so we can accept mid-turn
        { kind: "text", text: "proposed" },
      ],
    });
    servers.push(inference);
    const profile = await verifiedProfile(t.store, inference);
    const jobs = new JobService(t.store);
    const chat = new ChatService({
      store: t.store,
      secrets: createDefaultSecretResolver(),
      jobs,
      scheduler: new BuildScheduler(t.store, {}, jobs),
    });
    services.push(chat);
    const thread = await chat.createThread({ profileId: profile.id });
    let proposalFrame: { runId: string; proposalId: string } | null = null;
    const approval = new Promise<string>((resolve) =>
      chat.bus.subscribe(thread.id, (f) => {
        if (f.event === "proposal") proposalFrame = f.data;
        if (f.event === "approval") resolve(f.data.requestId);
      }),
    );
    await chat.sendMessage(thread.id, {
      clientMessageId: "c",
      text: "reconcile",
    });
    const requestId = await approval;
    expect(proposalFrame).not.toBeNull();
    const { runId, proposalId } = proposalFrame as unknown as {
      runId: string;
      proposalId: string;
    };
    await acceptProposal(t.store, runId, proposalId, 0); // accept while the turn is still running
    chat.answer(thread.id, requestId, { decision: "deny" });
    await waitIdle(t.store, thread.id);
    const run = readRun(t.store, runId);
    expect(run?.threadId).toBe(thread.id);
    expect(run?.proposals[0]?.accepted).toBe(true);
    expect(run?.status).toBe("accepted");
    expect(listRunsForThread(t.store, thread.id)).toHaveLength(1);
  });
});

describe("chat model output limits", () => {
  it.each([
    { profileMaxTokens: 32000, override: {}, status: "complete", error: null },
    {
      profileMaxTokens: 2048,
      override: {},
      status: "failed",
      error: "limit:max_output_tokens",
    },
    {
      profileMaxTokens: 32000,
      override: { maxOutputTokens: 1000 },
      status: "failed",
      error: "limit:max_output_tokens",
    },
  ])(
    "uses the profile limit $profileMaxTokens with override $override",
    async ({ profileMaxTokens, override, status, error }) => {
      const h = await harness(
        [
          {
            kind: "tool-call",
            toolName: "list_transactions",
            arguments: {},
            outputTokens: 4202,
            reasoningTokens: 4095,
          },
          { kind: "text", text: "Finished checking transactions." },
        ],
        override,
        {},
        profileMaxTokens,
      );
      const thread = await h.chat.createThread({ profileId: h.profile.id });
      const { assistantMessageId } = await h.chat.sendMessage(thread.id, {
        clientMessageId: "output-limit",
        text: "Check transactions",
      });
      await waitIdle(h.store, thread.id);
      expect(
        listMessages(h.store, thread.id).find(
          (m) => m.id === assistantMessageId,
        ),
      ).toMatchObject({ status, error });
    },
  );
});

describe("chat cancellation reaches inference", () => {
  it.each([
    { action: "stop", phase: "streaming" },
    { action: "timeout", phase: "streaming" },
    { action: "stop", phase: "headers" },
    { action: "timeout", phase: "headers" },
  ] as const)(
    "$action while awaiting $phase aborts upstream inference and prevents further rounds",
    async ({ action, phase }) => {
      const h = await harness(
        [
          { kind: "tool-call", toolName: "get_pnl_summary", arguments: {} },
          { kind: "text", text: "must not run" },
        ],
        { turnTimeoutSeconds: action === "timeout" ? 1 : 10 },
        phase === "headers" ? { delayMs: 2500 } : { planDelayMs: 2500 },
      );
      const baseline = h.inference.receivedRequests().length;
      const thread = await h.chat.createThread({ profileId: h.profile.id });
      const { assistantMessageId } = await h.chat.sendMessage(thread.id, {
        clientMessageId: action,
        text: "What is my P&L?",
      });
      await expect
        .poll(() => h.inference.receivedRequests().length)
        .toBe(baseline + 1);
      if (action === "stop") h.chat.cancel(thread.id);
      await waitIdle(h.store, thread.id);
      expect(
        listMessages(h.store, thread.id).find(
          (m) => m.id === assistantMessageId,
        ),
      ).toMatchObject({ status: action === "stop" ? "cancelled" : "failed" });
      await expect
        .poll(() => h.inference.interruptedRequests(), { timeout: 1000 })
        .toBe(1);
      // The delayed handler must finish, even after disconnect, before checking
      // that its tool call cannot start another round.
      await h.inference.waitForIdle();
      expect(h.inference.receivedRequests()).toHaveLength(baseline + 1);
    },
    15_000,
  );
});

describe("chat admission recovery", () => {
  it.each(["assistant", "running"])(
    "rolls back failed %s persistence and admits exactly one retry",
    async (stage) => {
      const h = await harness([{ kind: "text", text: "recovered" }]);
      const thread = await h.chat.createThread({ profileId: h.profile.id });
      h.store.db.exec(
        stage === "assistant"
          ? "CREATE TRIGGER reject_accept BEFORE INSERT ON chat_messages WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'disk failure /private/journal'); END"
          : "CREATE TRIGGER reject_accept BEFORE UPDATE OF status ON chat_threads WHEN NEW.status = 'running' BEGIN SELECT RAISE(ABORT, 'disk failure /private/journal'); END",
      );
      const input = { clientMessageId: "retry", text: "hello" };
      await expect(h.chat.sendMessage(thread.id, input)).rejects.toThrow(
        "disk failure",
      );
      expect(listMessages(h.store, thread.id)).toEqual([]);
      expect(readThread(h.store, thread.id)).toMatchObject({
        status: "idle",
        nextSeq: 0,
      });
      h.store.db.exec("DROP TRIGGER reject_accept");
      const attempts = await Promise.allSettled([
        h.chat.sendMessage(thread.id, input),
        h.chat.sendMessage(thread.id, input),
      ]);
      const accepted = attempts.find((r) => r.status === "fulfilled");
      expect(accepted?.status).toBe("fulfilled");
      await waitIdle(h.store, thread.id);
      expect(listMessages(h.store, thread.id).map((m) => m.role)).toEqual([
        "user",
        "assistant",
      ]);
      if (accepted?.status === "fulfilled")
        expect(await h.chat.sendMessage(thread.id, input)).toEqual(
          accepted.value,
        );
    },
  );

  it("clears replay and closes subscribers when a thread is deleted", async () => {
    const h = await harness([]);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    h.chat.bus.emit(thread.id, {
      event: "delta",
      data: { messageId: "m", text: "private" },
    });
    await h.chat.deleteThread(thread.id);
    const replay: ChatFrame[] = [];
    h.chat.bus.subscribe(thread.id, (frame) => replay.push(frame));
    expect(replay).toEqual([]);
  });
});

describe("public chat failures", () => {
  it("hides internal filesystem paths when opening a session fails", async () => {
    const h = await harness([]);
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    await mkdir(join(h.store.dataDir, "transcripts"), { recursive: true });
    await writeFile(join(h.store.dataDir, "transcripts", "chat"), "blocked");
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    const frames: ChatFrame[] = [];
    h.chat.bus.subscribe(thread.id, (f) => frames.push(f));
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "fail",
      text: "hi",
    });
    await waitIdle(h.store, thread.id);
    expect(frames.filter((f) => f.event === "error")).toEqual([
      {
        event: "error",
        data: {
          code: "SESSION_FAILED",
          message: "The chat session could not be opened. Please try again.",
        },
      },
    ]);
    expect(JSON.stringify(frames)).not.toContain(h.store.dataDir);
  });

  it("hides storage error text in failed turns and persisted message errors", async () => {
    const h = await harness([
      { kind: "tool-call", toolName: "create_backup", arguments: {} },
    ]);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    h.store.db.exec(
      "CREATE TRIGGER reject_wait BEFORE UPDATE OF status ON chat_threads WHEN NEW.status = 'waiting' BEGIN SELECT RAISE(ABORT, 'storage /private/journal.sqlite unavailable'); END",
    );
    const frames: ChatFrame[] = [];
    h.chat.bus.subscribe(thread.id, (f) => frames.push(f));
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "fail",
      text: "hi",
    });
    await waitIdle(h.store, thread.id);
    expect(frames.filter((f) => f.event === "error")).toEqual([
      {
        event: "error",
        data: {
          code: "TURN_FAILED",
          message: "The reply could not be completed. Please try again.",
        },
      },
    ]);
    expect(JSON.stringify(listMessages(h.store, thread.id))).not.toContain(
      "/private",
    );
  });
});

describe("public chat tool failures", () => {
  it("hides unexpected tool errors from inference, SSE, and persisted tools", async () => {
    const h = await harness([
      { kind: "tool-call", toolName: "create_backup", arguments: {} },
      { kind: "text", text: "Could not create backup." },
    ]);
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    h.store.db.exec(
      "CREATE TRIGGER reject_backup BEFORE INSERT ON jobs WHEN NEW.kind = 'backup' BEGIN SELECT RAISE(ABORT, 'storage /private/journal.sqlite unavailable'); END",
    );
    const frames: ChatFrame[] = [];
    h.chat.bus.subscribe(thread.id, (frame) => {
      frames.push(frame);
      if (frame.event === "approval")
        h.chat.answer(thread.id, frame.data.requestId, { decision: "allow" });
    });
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "tool-fail",
      text: "Create a backup",
    });
    await waitIdle(h.store, thread.id);
    const toolError = frames.find((f) => f.event === "tool" && f.data.isError);
    expect(toolError).toMatchObject({
      data: {
        error: "TOOL_FAILED: The tool could not complete. Please try again.",
      },
    });
    const requests = JSON.stringify(h.inference.receivedRequests());
    expect(requests).toContain(
      "TOOL_FAILED: The tool could not complete. Please try again.",
    );
    expect(requests).not.toContain("/private");
    expect(JSON.stringify(frames)).not.toContain("/private");
    expect(JSON.stringify(listMessages(h.store, thread.id))).not.toContain(
      "/private",
    );
  });
});

it.each([
  ["turn only", 100, "idle"],
  ["simultaneous limits", 1, "limit_reached"],
] as const)(
  "handles %s when the turn token limit trips",
  async (_, maxThreadGeneratedTokens, status) => {
    const h = await harness(
      [
        {
          kind: "tool-call",
          toolName: "list_transactions",
          arguments: {},
          outputTokens: 3,
        },
        { kind: "text", text: "done" },
      ],
      { maxTotalGeneratedTokens: 2, maxThreadGeneratedTokens },
    );
    const thread = await h.chat.createThread({ profileId: h.profile.id });
    await h.chat.sendMessage(thread.id, {
      clientMessageId: "one",
      text: "first",
    });
    expect((await waitIdle(h.store, thread.id)).status).toBe(status);
    expect(listMessages(h.store, thread.id).at(-1)?.error).toBe(
      "limit:max_generated_tokens",
    );
    const retry = h.chat.sendMessage(thread.id, {
      clientMessageId: "two",
      text: "second",
    });
    if (status === "limit_reached")
      await expect(retry).rejects.toMatchObject({
        code: "THREAD_LIMIT_REACHED",
        statusCode: 409,
      });
    else {
      await retry;
      await waitIdle(h.store, thread.id);
    }
  },
);
