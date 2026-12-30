import { fixtures } from "../test/fixtures/scenarios.js";
import {
  type APIRequestContext,
  expect,
  test,
} from "./fixtures.js";

async function importRoll(request: APIRequestContext, origin: string) {
  const headers = { Origin: origin };
  const response = await request.post("/api/imports/preview", {
    headers,
    multipart: {
      file: {
        name: "roll.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(fixtures.roll),
      },
    },
  });
  const { previews } = await response.json();
  expect(
    (
      await request.post(`/api/imports/${previews[0].id}/commit`, { headers })
    ).ok(),
  ).toBe(true);
  const { jobId } = await (
    await request.post("/api/builds", { headers, data: { mode: "full" } })
  ).json();
  await expect
    .poll(
      async () =>
        (await (await request.get(`/api/jobs/${jobId}`)).json()).job.status,
    )
    .toBe("complete");
}

test("mounts the income tab and the roll chain", async ({
  request,
  page,
  baseURL,
}) => {
  await importRoll(request, baseURL);

  await page.goto("/dashboard?preset=all&currency=USD");
  await page
    .getByRole("navigation", { name: "Dashboard views" })
    .getByRole("link", { name: "Income" })
    .click();
  await expect(page).toHaveURL(/\/dashboard\/income/);
  await expect(page.getByTestId("income-empty")).toContainText(
    "No Statement of Funds cash rows",
  );

  const journal = await (await request.get("/api/journal?pageSize=100")).json();
  const rolled: string[] = [];
  for (const { id } of journal.items) {
    const { chain } = await (
      await request.get(`/api/strategies/${encodeURIComponent(id)}/roll-chain`)
    ).json();
    if (chain) rolled.push(id);
  }
  expect(rolled.length).toBeGreaterThan(0);
  await page.goto(`/strategies/${encodeURIComponent(rolled[0] ?? "")}`);
  await expect(page.getByTestId("roll-chain")).toBeVisible();
});
