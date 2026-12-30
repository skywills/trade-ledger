import { afterEach, describe, expect, it } from "vitest";
import { createDefaultSecretResolver } from "../../src/server/ai/credentials.js";
import { BuildScheduler } from "../../src/server/builds/service.js";
import { ChatService } from "../../src/server/chat/service.js";
import { listMessages, readThread } from "../../src/server/chat/threads.js";
import { JobService } from "../../src/server/jobs/service.js";
import type { Store } from "../../src/server/storage/database.js";
import { verifiedProfile } from "../helpers/chat.js";
import {
  type InferenceServer,
  startInferenceServer,
} from "../helpers/inference-server.js";
import { importAndBuild, stockRow } from "../helpers/insight-fixtures.js";
import { createTestStore, type TestStore } from "../helpers/store.js";

const stores: TestStore[] = [];
const servers: InferenceServer[] = [];
const services: ChatService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.close()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await Promise.all(stores.splice(0).map((s) => s.dispose()));
});

async function waitIdle(store: Store, threadId: string) {
  await expect
    .poll(() => readThread(store, threadId)?.status, { timeout: 30_000 })
    .toMatch(/^(idle|limit_reached)$/);
}

// Longer than nax-agent's 1 KB approval summary, so the card must be restored in full.
const notes = `Stayed patient through chop. ${"Kept size small and waited. ".repeat(80)}LAST-WORDS`;

async function harness() {
  const t = await createTestStore();
  stores.push(t);
  const buildId = await importAndBuild(t.store, [stockRow("one")]);
  const inference = await startInferenceServer({
    mode: "tool-call",
    planGateTool: "get_pnl_summary",
    plan: [
      {
        kind: "tool-call",
        toolName: "save_period_review",
        arguments: {
          expectedBuildId: buildId,
          filters: { currency: "USD", from: "2026-09-01", to: "2026-09-30" },
          notes,
          mistake: "Added to a loser",
          discipline: "followed",
          tags: ["patience"],
        },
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
  return { store: t.store, chat, thread };
}

const savedReviews = (store: Store) =>
  store.db.prepare("SELECT review_json FROM report_reviews").pluck().all();

describe("save_period_review needs the user's approval", () => {
  for (const decision of ["allow", "deny"] as const) {
    it(`${decision === "allow" ? "saves the review shown on the card" : "writes nothing"} on ${decision}`, async () => {
      const { store, chat, thread } = await harness();
      const cards: string[] = [];
      const pendingTexts: (string | undefined)[] = [];
      chat.bus.subscribe(thread.id, (frame) => {
        if (frame.event !== "approval") return;
        cards.push(frame.data.summary);
        // Nothing is stored while the card waits for an answer.
        expect(savedReviews(store)).toHaveLength(0);
        void expect
          .poll(() => readThread(store, thread.id)?.pending?.text)
          .toBeDefined()
          .then(() => {
            pendingTexts.push(readThread(store, thread.id)?.pending?.text);
            chat.answer(thread.id, frame.data.requestId, { decision });
          });
      });
      await chat.sendMessage(thread.id, {
        clientMessageId: "c",
        text: "save my September review",
      });
      await waitIdle(store, thread.id);
      expect(cards).toHaveLength(1);
      const card = cards[0] ?? "";
      expect(Buffer.byteLength(card)).toBeGreaterThan(1024);
      expect(card.startsWith("Save this period review to the journal?")).toBe(
        true,
      );
      for (const shown of [
        notes,
        "Added to a loser",
        "Followed plan",
        "patience",
        "2026-09-01 to 2026-09-30",
      ])
        expect(card).toContain(shown);
      expect(pendingTexts).toEqual([card]);
      const assistant = listMessages(store, thread.id).find(
        (m) => m.role === "assistant",
      );
      expect(assistant?.tools[0]).toMatchObject({
        name: "save_period_review",
        approval: decision === "allow" ? "allowed" : "denied",
      });
      const rows = savedReviews(store) as string[];
      expect(rows).toHaveLength(decision === "allow" ? 1 : 0);
      if (decision === "allow")
        expect(JSON.parse(rows[0] ?? "{}").review).toMatchObject({
          notes,
          mistake: "Added to a loser",
          discipline: "followed",
          tags: ["patience"],
        });
    }, 40_000);
  }
});
