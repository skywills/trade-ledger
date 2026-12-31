import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.js";

const usage = {
  rounds: 1,
  inputTokens: 10,
  outputTokens: 5,
  generatedTokens: 5,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};
const thread = {
  id: "sample",
  title: "Journal question",
  profileId: null,
  modelRef: "model",
  cloudConfirmed: false,
  status: "idle",
  pending: null,
  seed: null,
  usage,
  cost: "0",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

test("distinguishes a failed model lookup from a profile that needs setup", async ({
  page,
}) => {
  await page.route(
    "**/api/models",
    (route) =>
      route.fulfill({
        status: 503,
        json: {
          error: { code: "OFFLINE", message: "Model service unavailable" },
        },
      }),
    { times: 1 },
  );
  await page.goto("/chat");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.getByText("Set up a model to start.")).toBeHidden();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Set up a model to start.")).toBeVisible();
});

test("reaches conversations older than the first hundred", async ({ page }) => {
  await page.route("**/api/chat/threads?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const pageSize = Number(query.get("pageSize") || 100);
    const current = Number(query.get("page") || 1);
    const items = Array.from({ length: 101 }, (_, i) => ({
      ...thread,
      id: String(i + 1),
      title: "Thread " + (i + 1),
    })).slice((current - 1) * pageSize, current * pageSize);
    return route.fulfill({
      json: {
        items,
        page: current,
        pageSize,
        total: 101,
        buildId: null,
        stale: false,
      },
    });
  });
  await page.goto("/chat");
  await expect(page.locator(".thread-drawer summary")).toContainText("101");
  await page.route("**/api/chat/threads/80", (route) =>
    route.fulfill({
      json: { thread: { ...thread, id: "80" }, messages: [], runs: [] },
    }),
  );
  await page.getByRole("link", { name: /Thread 80/ }).click();
  await expect(
    page.getByRole("region", { name: "Conversation history" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /Thread 80/ })).toBeInViewport();
  await page.getByRole("button", { name: "Older conversations" }).click();
  await expect(page.getByRole("link", { name: /Thread 101/ })).toHaveAttribute(
    "href",
    "/chat/101",
  );
});

test("displays known and missing cost coverage after reopening a conversation", async ({
  page,
}) => {
  for (const [coverage, cost, expected] of [
    ["unpriced", "0", "Cost unavailable"],
    ["partial", "1.25", "Known cost $1.25"],
    ["priced", "0", "$0"],
  ]) {
    await page.route("**/api/chat/threads/sample", (route) =>
      route.fulfill({
        json: {
          thread: {
            ...thread,
            usage: { ...usage, costCoverage: coverage },
            cost,
          },
          messages: [],
          runs: [],
        },
      }),
    );
    await page.goto("/chat/sample");
    await page.locator(".model-info summary").click();
    if (coverage === "unpriced")
      await expect(page.locator(".thread-heading")).not.toContainText(
        expected!,
      );
    else await expect(page.locator(".thread-heading")).toContainText(expected!);
    await page.unroute("**/api/chat/threads/sample");
  }
});

test("recovers completed backups across navigation and reset and identifies unverified files", async ({
  page,
  serverScope,
  request,
  baseURL,
}, testInfo) => {
  await page.goto("/maintenance");
  await page.getByRole("button", { name: "Create backup" }).click();
  const archive = page.getByRole("link", { name: /Download archive/ }).first();
  await expect(archive).toBeVisible();
  const href = await archive.getAttribute("href");
  await page.goto("/journal");
  await page.goto("/maintenance");
  await expect(page.locator('a[href="' + href + '"]')).toBeVisible();
  const server = await serverScope.forFile(testInfo.file);
  await writeFile(
    join(server.dataDir, "backups", "deadbeef.tar"),
    "incomplete archive",
  );
  const response = await request.post("/api/maintenance/reset", {
    headers: { origin: baseURL },
    data: { confirmation: "RESET" },
  });
  expect(response.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('a[href="' + href + '"]')).toBeVisible();
  await expect(page.getByTestId("backup-download")).toHaveCount(1);
  await page.getByText("Archive files without a completion record").click();
  await expect(
    page.getByRole("link", { name: /Download unverified file/ }),
  ).toHaveAttribute("href", "/api/maintenance/backups/deadbeef/download");
});

test("keeps model rates and table actions reachable on a phone", async ({
  page,
  request,
  baseURL,
}) => {
  const pricing = { input: 2, output: 5, cacheRead: 0, cacheWrite: 0 };
  const payload = {
    name: "Priced model",
    endpoint: "http://127.0.0.1:11434/v1",
    modelId: "mytest-local",
    mode: "local",
    provider: "openai",
    protocol: "openai-completions",
    supportsTools: true,
    thinkingLevels: ["off"],
    credentialRef: null,
    timeoutSeconds: 10,
    contextWindow: 8192,
    maxTokens: 1024,
    pricing,
  };
  const response = await request.post("/api/models/configuration", {
    headers: { origin: baseURL! },
    data: { version: 1, profiles: [payload] },
  });
  expect(response.ok()).toBe(true);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/maintenance#model-profiles");
  const row = page.getByTestId("model-row-Priced model");
  await row.getByRole("button", { name: "Disable" }).click();
  await expect(row.getByRole("button", { name: "Enable" })).toBeVisible();
  await row.getByRole("button", { name: "Enable" }).click();
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Renamed priced model");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(
    page.getByTestId("model-row-Renamed priced model"),
  ).toBeVisible();
  const exported = await (
    await request.get("/api/models/configuration")
  ).json();
  expect(
    exported.profiles.find(
      (p: { name: string }) => p.name === "Renamed priced model",
    ).pricing,
  ).toEqual(pricing);
  const picker = page.getByLabel("Import model configuration");
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    expect(
      await picker.evaluate((input) => {
        const card = input.closest(".card")!;
        const style = getComputedStyle(card);
        return (
          input.getBoundingClientRect().width <=
          card.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight)
        );
      }),
    ).toBe(true);
  }
});

test("announces a timed approval while preserving a typed draft and focus", async ({
  page,
}) => {
  await page.route("**/api/chat/threads/sample", (route) =>
    route.fulfill({ json: { thread, messages: [], runs: [] } }),
  );
  await page.addInitScript(() => {
    class TestEvents extends EventTarget {
      constructor() {
        super();
        window.addEventListener("test-approval", () =>
          this.dispatchEvent(
            new MessageEvent("approval", {
              data: JSON.stringify({
                requestId: "ask",
                tool: "create_backup",
                summary: "Create an archive",
                expiresAt: new Date(Date.now() + 2000).toISOString(),
              }),
            }),
          ),
        );
      }
      close() {}
    }
    Object.defineProperty(window, "EventSource", { value: TestEvents });
  });
  await page.goto("/chat/sample");
  const composer = page.getByTestId("composer-input");
  await composer.fill("Draft response");
  await page.evaluate(() => window.dispatchEvent(new Event("test-approval")));
  await expect(composer).toBeFocused();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: /approval needed.*create_backup.*expires/i }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Go to pending request" }).click();
  await expect(page.getByTestId("approval-card")).toBeFocused();
  await expect(
    page.getByRole("status").filter({ hasText: /request expired/i }),
  ).toHaveCount(1);
  await expect(page.getByTestId("approval-allow")).toBeDisabled();
  await expect(composer).toHaveValue("Draft response");
});

test("opens at the latest reply, returns from history and recovers a failed prompt", async ({
  page,
}) => {
  const messages = Array.from({ length: 40 }, (_, seq) => ({
    id: String(seq),
    seq,
    role: seq % 2 ? "assistant" : "user",
    attachments: [],
    tools: [],
    status: seq === 39 ? "failed" : "complete",
    error: seq === 39 ? "fail-adapter-error" : null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, seq)).toISOString(),
    content: "Entry " + seq,
  }));
  await page.route("**/api/chat/threads/sample", (route) =>
    route.fulfill({ json: { thread, messages, runs: [] } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/chat/sample");
  await expect(page.getByText("Entry 39", { exact: true })).toBeInViewport();
  await expect(
    page.getByText("fail-adapter-error", { exact: true }),
  ).toBeHidden();
  const history = page.getByRole("region", { name: "Conversation history" });
  await history.evaluate((el) => (el.scrollTop = 0));
  await expect(page.getByText("Entry 0", { exact: true })).toBeInViewport();
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(jump).toBeVisible();
  expect((await jump.boundingBox())!.y).toBeGreaterThanOrEqual(
    await history.evaluate((el) => el.getBoundingClientRect().bottom - 1),
  );
  await jump.click();
  await page.getByRole("button", { name: "Edit prompt" }).click();
  await expect(page.getByTestId("composer-input")).toHaveValue("Entry 38");
  await expect(page.getByTestId("composer-input")).toBeFocused();
});

test("retry preserves unrelated drafts and sends just the failed prompt once", async ({
  page,
}) => {
  const messages = ["Check positions", "Partial"].map((content, seq) => ({
    content,
    seq,
    id: String(seq),
    role: seq ? "assistant" : "user",
    attachments: [],
    tools: [],
    status: seq ? "failed" : "complete",
    error: seq ? "fail-adapter-error" : null,
    createdAt: thread.createdAt,
  }));
  const sent: string[] = [];
  let release = () => {};
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/chat/threads/sample", (route) =>
    route.fulfill({ json: { thread, messages, runs: [] } }),
  );
  await page.route("**/api/chat/threads/sample/messages", async (route) => {
    sent.push(route.request().postDataJSON().text);
    await response;
    return route.fulfill({
      json: { userMessageId: "2", assistantMessageId: "3" },
    });
  });
  await page.goto("/chat/sample");
  const draft = page.getByTestId("composer-input");
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await draft.fill("Unsaved");
  await retry.click();
  await expect(draft).toHaveValue("Unsaved");
  await expect(page.getByRole("alert")).toContainText("draft");
  await draft.clear();
  await retry.click();
  try {
    await expect.poll(() => sent).toEqual(["Check positions"]);
    await expect(draft).not.toBeEditable({ timeout: 1000 });
  } finally {
    release();
  }
  await expect(draft).toBeEditable();
  await expect(draft).toHaveValue("");
});

test("keeps decided trades with their reply and exposes exact IDs on demand", async ({
  page,
}) => {
  const messages = ["Resolve this", "Proposed", "Next", "Done"].map(
    (content, seq) => ({
      content,
      seq,
      id: String(seq),
      role: seq % 2 ? "assistant" : "user",
      attachments: [],
      tools: [],
      status: "complete",
      error: null,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, seq)).toISOString(),
    }),
  );
  const createdAt = "2026-01-01T00:01:05Z";
  const executionKey = "txn:example:123456";
  const run = {
    id: "run",
    status: "accepted",
    createdAt,
    profileSnapshot: {
      id: "local",
      name: "Local",
      mode: "local",
      provider: "openai",
      modelId: "example",
      revision: 1,
    },
    evidence: {
      buildId: "build",
      ledgerId: "ledger",
      contentHash: "hash",
      watermark: 0,
      issueKeys: [],
      rows: [{ executionKey, symbol: "XYZ", date: "2026-01-01" }],
      rejected: [],
    },
    proposals: [
      {
        id: "decision",
        accepted: true,
        submittedAt: createdAt,
        proposal: {
          kind: "lifecycle_membership",
          payload: {
            assignments: [
              {
                allocation: { executionKey },
                quantity: "2",
                lifecycleId: "lc-example",
              },
            ],
          },
        },
      },
    ],
    acceptedDecisionIds: ["decision"],
    usage: null,
    cost: null,
    costSource: null,
    error: null,
    sessionId: null,
    finishedAt: createdAt,
  };
  await page.route("**/api/chat/threads/sample", (route) =>
    route.fulfill({ json: { thread, messages, runs: [run] } }),
  );
  await page.goto("/chat/sample");
  const first = page.getByTestId("message-assistant").first();
  await expect(first.getByText(/XYZ.*Qty 2/)).toBeVisible();
  await expect(first.getByText(/txn:example/)).toBeHidden();
  await first.getByText("View decision details").click();
  await expect(first.getByText(/txn:example/)).toBeVisible();
  await expect(page.getByTestId("proposal-list")).toHaveCount(1);
  for (const message of messages) message.createdAt = thread.createdAt;
  await page.reload();
  await expect(page.getByTestId("proposal-list")).toHaveCount(1);
  await expect(page.locator(".chat-assistant .proposal-list")).toHaveCount(0);
});

test("shows a profile badge only for the exact pinned provider and model", async ({
  page,
}) => {
  const profile = {
    id: "profile",
    name: "Current model",
    mode: "local",
    provider: "openai",
    protocol: "openai-completions",
    modelId: "model",
    endpoint: "http://localhost",
    enabled: true,
    revision: 1,
    pricing: null,
    maxTokens: 4096,
    contextWindow: 8192,
    timeoutSeconds: 60,
    supportsTools: true,
    thinkingLevels: ["off"],
    credentialRef: null,
    credential: { ref: null, kind: "none", label: "None", configured: false },
    compatibility: {
      status: "unchecked",
      reason: null,
      profileRevision: null,
      checkedAt: null,
      endpoint: null,
      modelId: null,
      durationMs: null,
    },
  };
  await page.route("**/api/models", (route) =>
    route.fulfill({
      json: { profiles: [profile], defaultProfileId: profile.id },
    }),
  );
  let modelRef = "openrouter/model";
  await page.route("**/api/chat/threads/sample", (route) =>
    route.fulfill({
      json: {
        thread: { ...thread, profileId: profile.id, modelRef },
        messages: [],
        runs: [],
      },
    }),
  );
  await page.goto("/chat/sample");
  await expect(page.locator(".profile-mode")).toHaveText("Local");
  for (modelRef of ["openrouter/org/model", "other/model"]) {
    await page.reload();
    await expect(page.locator(".model-name")).toHaveText(
      modelRef.slice(modelRef.indexOf("/") + 1),
    );
    await expect(page.locator(".profile-mode")).toHaveCount(0);
  }
});
