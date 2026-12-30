import { fixtures } from "../test/fixtures/scenarios.js";
import { expect, type Page, test } from "./fixtures.js";

// Nothing here contacts IBKR: the schedule is set to manual before a token is
// saved, "Fetch now" is never pressed, and the feature is switched off again.
const TOKEN = "e2e-flex-token-0123456789";

async function openPanel(page: Page) {
  await page.goto("/imports");
  await page.getByText("Fetch from IBKR (optional)", { exact: true }).click();
  const panel = page.getByTestId("flex-fetch-panel");
  await expect(panel).toBeVisible();
  return panel;
}

test("fetching from IBKR is optional, off by default and collapsed below the upload", async ({
  page,
  request,
}) => {
  await page.goto("/imports");
  await expect(page.getByLabel("CSV files", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm import", exact: true }),
  ).toBeDisabled();
  await expect(page.getByTestId("flex-fetch-disclosure")).not.toHaveAttribute(
    "open",
    "",
  );
  await expect(page.getByTestId("flex-fetch-panel")).toHaveCount(0);

  const panel = await openPanel(page);
  await expect(panel.getByTestId("flex-state")).toHaveText("Off");
  await expect(
    panel.getByRole("switch", { name: "Fetch statements from IBKR" }),
  ).not.toBeChecked();
  // Off means there is nothing to fetch with: no settings form, no button.
  await expect(panel.getByRole("button", { name: "Fetch now" })).toHaveCount(0);
  await expect(panel.getByLabel("Flex token")).toHaveCount(0);
  const { settings } = await (await request.get("/api/flex/settings")).json();
  expect(settings).toMatchObject({
    enabled: false,
    queryId: null,
    tokenConfigured: false,
    running: false,
  });
});

test("fetching needs a query ID and a token, and the saved token is never shown again", async ({
  page,
  request,
}) => {
  const panel = await openPanel(page);
  const fetchNow = panel.getByRole("button", { name: "Fetch now" });
  const status = panel.getByTestId("flex-fetch-status");

  // The switch is saved before it moves, so click it and wait for the result.
  const toggle = panel.getByRole("switch", {
    name: "Fetch statements from IBKR",
  });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(panel.getByTestId("flex-state")).toHaveText("Setup needed");
  await expect(fetchNow).toBeDisabled();
  await expect(status).toHaveText("Save a Flex query ID first.");

  // Manual only, so saving the token below can never start a scheduled fetch.
  await panel.getByLabel("Fetch automatically").selectOption("0");
  await expect(panel.getByTestId("flex-next-run")).toContainText(
    "No automatic fetch is scheduled.",
  );

  const queryId = panel.getByLabel("Flex query ID");
  await queryId.fill("not-a-number");
  await expect(
    panel.getByRole("button", { name: "Save query ID" }),
  ).toBeDisabled();
  await queryId.fill("1234567");
  await panel.getByRole("button", { name: "Save query ID" }).click();
  await expect(status).toHaveText("Save a Flex token first.");
  await expect(fetchNow).toBeDisabled();

  const token = panel.getByLabel("Flex token");
  await expect(token).toHaveAttribute("type", "password");
  await expect(panel.getByTestId("flex-token-state")).toContainText("Not set");
  await token.fill(TOKEN);
  await panel.getByRole("button", { name: "Save token" }).click();
  await expect(panel.getByTestId("flex-token-state")).toContainText(
    "Configured",
  );
  await expect(token).toHaveValue("");
  await expect(panel.getByTestId("flex-state")).toHaveText("On");
  await expect(fetchNow).toBeEnabled();
  await expect(status).toHaveText("");

  // After a reload neither the page nor the API carries the saved token.
  const reloaded = await openPanel(page);
  await expect(reloaded.getByTestId("flex-token-state")).toContainText(
    "Configured",
  );
  await expect(reloaded.getByLabel("Flex token")).toHaveValue("");
  await expect(reloaded.getByLabel("Flex query ID")).toHaveValue("1234567");
  expect(await page.content()).not.toContain(TOKEN);
  const response = await request.get("/api/flex/settings");
  expect(await response.text()).not.toContain(TOKEN);
  expect((await response.json()).settings).toMatchObject({
    enabled: true,
    queryId: "1234567",
    intervalHours: 0,
    tokenConfigured: true,
    nextRunAt: null,
  });
  await expect(reloaded.getByText("No statements have been fetched yet.")).toBeVisible();

  // Removing the token blocks fetching again; then switch the feature off.
  await reloaded.getByRole("button", { name: "Remove token" }).click();
  await expect(
    reloaded.getByRole("button", { name: "Fetch now" }),
  ).toBeDisabled();
  await reloaded
    .getByRole("switch", { name: "Fetch statements from IBKR" })
    .click();
  await expect(reloaded.getByTestId("flex-state")).toHaveText("Off");
  expect((await (await request.get("/api/flex/runs")).json()).runs).toEqual([]);
});

test("a fetched statement is reviewed in the import preview and committed without a file", async ({
  page,
  request,
  baseURL,
}) => {
  // Stage a real preview the way a fetch would, then serve the Flex routes
  // from the test so that no request leaves this machine.
  const csv = Buffer.from(fixtures.spread);
  const staged = await request.post("/api/imports/preview", {
    headers: { Origin: baseURL },
    multipart: {
      file: { name: "ignored.csv", mimeType: "text/csv", buffer: csv },
    },
  });
  const preview = (await staged.json()).previews[0];
  const run = {
    id: "run-1",
    jobId: null,
    trigger: "manual",
    startedAt: "2026-12-30T08:00:00.000Z",
    finishedAt: "2026-12-30T08:00:05.000Z",
    status: "staged",
    message: "Statement staged for review.",
    errorCode: null,
    progress: null,
    previewId: preview.id,
    previewState: "staged",
    importId: null,
  };
  await page.route("**/api/flex/settings", (route) =>
    route.fulfill({
      json: {
        settings: {
          enabled: true,
          queryId: "1234567",
          intervalHours: 0,
          timezone: null,
          tokenConfigured: true,
          tokenSource: "stored",
          lastRunAt: run.finishedAt,
          lastStatus: "staged",
          schedulePaused: false,
          nextRunAt: null,
          running: false,
          endpoint: "https://flex.invalid/",
        },
      },
    }),
  );
  await page.route("**/api/flex/runs?*", (route) =>
    route.fulfill({ json: { runs: [run] } }),
  );
  await page.route("**/api/flex/runs/run-1/preview", (route) =>
    route.fulfill({ json: { filename: "flex-2026-12-30.csv", preview } }),
  );

  const panel = await openPanel(page);
  await panel.getByRole("button", { name: "Review staged import" }).click();
  await expect(
    page.getByText("Fetched statement flex-2026-12-30.csv is ready to review.", {
      exact: false,
    }),
  ).toBeVisible();
  const shown = page.getByTestId("import-preview");
  await expect(
    shown.getByRole("heading", { name: "flex-2026-12-30.csv" }),
  ).toBeVisible();
  await expect(shown).toContainText("Validated");
  await expect(page.getByTestId("import-scope")).toContainText("Account SIM-A");
  await expect(page.getByRole("button", { name: "Preview files" })).toHaveCount(
    0,
  );
  expect((await (await request.get("/api/imports")).json()).total).toBe(0);

  await page
    .getByRole("button", { name: "Confirm import", exact: true })
    .click();
  await expect(page.getByTestId("import-result")).toContainText(
    "Import complete. New files: 1. Already imported: 0.",
  );
  await expect(shown).toContainText("Committed");
  expect((await (await request.get("/api/imports")).json()).total).toBe(1);
});
