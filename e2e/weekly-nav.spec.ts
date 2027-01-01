import { optionLeg } from "../test/helpers/insight-fixtures.js";
import { buildExecutionTable } from "../test/fixtures/scenarios.js";
import { type APIRequestContext, expect, test } from "./fixtures.js";

async function importStatement(
  request: APIRequestContext,
  origin: string,
  csv: Uint8Array,
) {
  const headers = { Origin: origin };
  const response = await request.post("/api/imports/preview", {
    headers,
    multipart: {
      file: {
        name: "statement.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv),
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

test("reviews weekly entries, freezes a playbook and reads a separate NAV statement", async ({
  page,
  request,
  baseURL,
}) => {
  const trades = buildExecutionTable([
    optionLeg("near"),
    optionLeg("far", {
      Expiry: "2027-01-15",
      Conid: "987654",
      Quantity: "1",
      NetCash: "-350",
    }),
  ]);
  await importStatement(
    request,
    baseURL,
    Buffer.from(
      Buffer.from(trades).toString().trimEnd() +
        "\nClientAccountID,FromDate,ToDate,BaseCurrency,StartingValue,EndingValue,DepositsWithdrawals,MarkToMarket,TWR\nSIM-S,20260901,20260930,EUR,1000,1150,100,50,5%\nSIM-S,20261001,20261031,EUR,1,000,1150,100,50,5%\n",
    ),
  );
  await page.goto("/dashboard/reports?preset=all&currency=USD");
  await page.getByText("Weekly exception review", { exact: true }).click();
  await page.getByLabel("Maximum entry DTE").fill("60");
  await page.getByRole("button", { name: "Preview week" }).click();
  const panel = page.getByRole("region", { name: "Weekly review" });
  await expect(panel).toContainText("2 entries");
  await expect(panel).toContainText("Fail");
  await page.getByRole("button", { name: "Save weekly snapshot" }).click();
  await expect(panel).toContainText("Weekly snapshot saved");
  await page.reload();
  await page.getByText(/Saved reviews \(1\)/).click();
  await expect(page.getByText("Frozen weekly review")).toBeVisible();
  await page.getByText("Frozen weekly review").click();
  await expect(page.getByText(/2 entries ·/)).toBeVisible();
  await page.getByText("Account statements", { exact: true }).click();
  await expect(page.getByRole("region", { name: "Account NAV" })).toContainText(
    "1,150.00",
  );
  const nav = page.getByRole("region", { name: "Account NAV" });
  await nav.getByText(/1 invalid statement row/).click();
  await expect(nav.getByRole("link", { name: "Source row 6" })).toHaveAttribute(
    "href",
    /\/imports\?import=.+&row=6/,
  );
  const target = page.getByRole("link", { name: /TEST.*long put calendar/i });
  await expect(target).toHaveAttribute("href", /review\?spread=/);
  await target.click();
  await expect(
    page.getByRole("link", { name: "All review items" }),
  ).toBeVisible();
  const region = page.getByRole("region", {
    name: "Spread suggestions",
    exact: true,
  });
  await expect(region).toContainText(/long put calendar/i);
  await region
    .getByRole("button", { name: /Combine into one trade: TEST/ })
    .click();
  await region.getByRole("button", { name: /Confirm combine: TEST/ }).click();
  await expect
    .poll(
      async () =>
        (await (await request.get("/api/journal")).json()).items[0]?.type,
    )
    .toBe("long_put_calendar");
});

test("a NAV-only update shows the statement scope in the import preview", async ({
  request,
  baseURL,
}) => {
  const response = await request.post("/api/imports/preview", {
    headers: { Origin: baseURL },
    multipart: {
      file: {
        name: "statement.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          "Account ID,From Date,To Date,Starting Value,Ending Value,TWR\nNAV-ONLY,20260901,20260930,1000,1050,5%\n",
        ),
      },
    },
  });
  expect((await response.json()).previews[0]).toMatchObject({
    accounts: ["NAV-ONLY"],
    activity: { from: "2026-09-01", to: "2026-09-30" },
    counts: { summaries: 1, executions: 0 },
  });
});

test("weekly notes survive same-week changes and stay separate across weeks", async ({
  page,
  request,
  baseURL,
}) => {
  await importStatement(
    request,
    baseURL,
    buildExecutionTable([optionLeg("draft")]),
  );
  await page.goto("/dashboard/reports?preset=all&currency=USD");
  await page.getByText("Weekly exception review", { exact: true }).click();
  const day = page.getByLabel("Day in week");
  const preview = page.getByRole("button", { name: "Preview week" });
  await day.fill("2026-08-31");
  await preview.click();
  const notes = page.getByLabel("Weekly notes");
  await notes.fill("Monday draft");
  await day.fill("2026-09-02");
  await preview.click();
  await expect(notes).toHaveValue("Monday draft");
  await day.fill("2026-09-07");
  await preview.click();
  await expect(notes).toHaveValue("");
  await notes.fill("Other draft");
  await day.fill("2026-09-03");
  await preview.click();
  await expect(notes).toHaveValue("Monday draft");
});
