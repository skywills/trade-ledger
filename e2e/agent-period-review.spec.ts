import {
  type InferenceServer,
  startInferenceServer,
} from "../test/helpers/inference-server.js";
import { type APIRequestContext, expect, type Page, test } from "./fixtures.js";

let inference: InferenceServer | undefined;

test.afterEach(async () => {
  await inference?.close();
  inference = undefined;
});

const notes = `Stayed patient through chop. ${"Kept size small and waited. ".repeat(60)}LAST-WORDS`;

async function activeBuild(
  request: APIRequestContext,
  baseURL: string,
): Promise<string> {
  const headers = { origin: baseURL };
  const { jobId } = await (
    await request.post("/api/builds", { headers, data: { mode: "full" } })
  ).json();
  await expect
    .poll(
      async () =>
        (await (await request.get(`/api/jobs/${jobId}`)).json()).job.status,
    )
    .toBe("complete");
  const quality = await (await request.get("/api/insights/quality")).json();
  expect(quality.buildId).toEqual(expect.any(String));
  return quality.buildId as string;
}

async function configureModel(
  request: APIRequestContext,
  baseURL: string,
  url: string,
): Promise<void> {
  const headers = { origin: baseURL };
  const created = await request.post("/api/models", {
    headers,
    data: {
      name: `e2e-review-${Date.now()}`,
      endpoint: url,
      mode: "local",
      provider: "openai",
      protocol: "openai-completions",
      modelId: "test-local-a",
      contextWindow: 8192,
      maxTokens: 1024,
      timeoutSeconds: 10,
      supportsTools: true,
      thinkingLevels: ["off"],
      credentialRef: null,
    },
  });
  expect(created.ok()).toBe(true);
  const id = ((await created.json()) as { profile: { id: string } }).profile.id;
  expect((await request.post(`/api/models/${id}/test`, { headers })).ok()).toBe(
    true,
  );
  expect(
    (
      await request.post("/api/models/default", { headers, data: { id } })
    ).ok(),
  ).toBe(true);
}

async function askToSave(
  page: Page,
  request: APIRequestContext,
  baseURL: string,
): Promise<void> {
  const buildId = await activeBuild(request, baseURL);
  inference = await startInferenceServer({
    mode: "tool-call",
    planGateTool: "get_pnl_summary",
    plan: [
      {
        kind: "tool-call",
        toolName: "save_period_review",
        arguments: {
          expectedBuildId: buildId,
          filters: { from: "2026-09-01", to: "2026-09-30" },
          notes,
          mistake: "Added to a loser",
          discipline: "followed",
          tags: ["patience"],
        },
      },
      { kind: "text", text: "Done." },
    ],
  });
  await configureModel(request, baseURL, inference.url);
  await page.goto("/chat");
  await page.getByTestId("new-thread").click();
  await page.getByTestId("composer-input").fill("Save my September review");
  await page.getByTestId("composer-send").click();
}

const savedTotal = async (request: APIRequestContext) =>
  (await (await request.get("/api/insights/reviews")).json()).total;

test("the approval card shows the whole drafted review and Deny saves nothing", async ({
  page,
  request,
  baseURL,
}) => {
  await askToSave(page, request, baseURL ?? "");
  const card = page.getByTestId("approval-card");
  await expect(card).toContainText("Save this period review to the journal?");
  await expect(card).toContainText("save_period_review");
  const preview = card.getByLabel("Full text that will be saved");
  await expect(preview).toContainText("2026-09-01 to 2026-09-30");
  await expect(preview).toContainText("Followed plan");
  await expect(preview).toContainText("Added to a loser");
  await expect(preview).toContainText("LAST-WORDS");
  await expect(card).toContainText("Nothing is saved unless you choose Allow");
  expect(await savedTotal(request)).toBe(0);
  await page.getByTestId("approval-deny").click();
  await expect(page.getByTestId("message-assistant").last()).toContainText(
    "Done.",
  );
  expect(await savedTotal(request)).toBe(0);
});

test("Allow saves the drafted review to the notebook once", async ({
  page,
  request,
  baseURL,
}) => {
  await askToSave(page, request, baseURL ?? "");
  await expect(
    page.getByLabel("Full text that will be saved"),
  ).toContainText("LAST-WORDS");
  await page.getByTestId("approval-allow").click();
  await expect(page.getByTestId("message-assistant").last()).toContainText(
    "Done.",
  );
  const reviews = await (await request.get("/api/insights/reviews")).json();
  expect(reviews.total).toBe(1);
  expect(reviews.items[0].review).toMatchObject({
    notes,
    mistake: "Added to a loser",
    discipline: "followed",
    tags: ["patience"],
  });
});
