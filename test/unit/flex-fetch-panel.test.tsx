import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  FlexFetchPanel,
  FlexFetchPanelView,
  type FlexFetchViewProps,
} from "../../src/web/imports/FlexFetchPanel.js";
import {
  type FlexRun,
  FlexRunSchema,
  type FlexSettings,
  FlexSettingsSchema,
  FlexStagedPreviewSchema,
  flexFetchBlocker,
  flexRunLabel,
  flexStateLabel,
} from "../../src/web/imports/flex-api.js";

const settings = (patch: Partial<FlexSettings> = {}): FlexSettings => ({
  enabled: true,
  queryId: "1099104",
  intervalHours: 24,
  timezone: null,
  tokenConfigured: true,
  tokenSource: "stored",
  lastRunAt: null,
  lastStatus: null,
  schedulePaused: false,
  nextRunAt: "2026-12-31T10:00:00.000Z",
  running: false,
  endpoint:
    "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService",
  ...patch,
});

const run = (patch: Partial<FlexRun> = {}): FlexRun => ({
  id: "run-1",
  jobId: "job-1",
  trigger: "manual",
  startedAt: "2026-12-30T10:00:00.000Z",
  finishedAt: "2026-12-30T10:00:05.000Z",
  status: "staged",
  message: "Statement fetched and staged.",
  errorCode: null,
  progress: null,
  previewId: "preview-1",
  previewState: "staged",
  importId: null,
  ...patch,
});

const noop = () => undefined;
function render(patch: Partial<FlexFetchViewProps> = {}): string {
  return renderToStaticMarkup(
    <FlexFetchPanelView
      settings={settings()}
      runs={[]}
      busy={null}
      error={null}
      canReview
      importHref={(id) => `/imports?import=${id}`}
      onToggle={noop}
      onSaveQueryId={noop}
      onInterval={noop}
      onSaveToken={noop}
      onRemoveToken={noop}
      onFetch={noop}
      onReview={noop}
      {...patch}
    />,
  );
}

describe("FlexFetchPanelView", () => {
  it("is off by default: explains where data goes and hides the setup fields", () => {
    const html = render({
      settings: settings({
        enabled: false,
        queryId: null,
        tokenConfigured: false,
        tokenSource: "none",
        nextRunAt: null,
      }),
    });
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).not.toContain('checked=""');
    expect(html).toContain("ndcdyn.interactivebrokers.com");
    expect(html).toMatch(/sent only to/);
    expect(html).toMatch(/nothing is imported until\s+you confirm/);
    expect(html).toContain(">Off<");
    expect(html).not.toContain("flex-token");
    expect(html).not.toContain("Fetch now");
    expect(html).toContain("No statements have been fetched yet.");
  });

  it("shows the token only as configured, with replace and remove", () => {
    const html = render();
    expect(html).toContain(">Configured<");
    expect(html).toContain("Replace token");
    expect(html).toContain("Remove token");
    expect(html).toMatch(/<input[^>]*id="flex-token"[^>]*type="password"/);
    expect(html).toMatch(/<input[^>]*id="flex-token"[^>]*value=""/);
    expect(html).toContain('value="1099104"');
    expect(html).toMatch(/<option value="24" selected="">Once a day/);
    expect(html).toMatch(/Next automatic fetch around\s*<time/);
    expect(html).toMatch(/<button[^>]*class="primary"[^>]*>Fetch now/);
  });

  it("offers Save token when none is set and locks a mounted token", () => {
    const unset = render({
      settings: settings({ tokenConfigured: false, tokenSource: "none" }),
    });
    expect(unset).toContain(">Not set<");
    expect(unset).toContain("Save token");
    expect(unset).not.toContain("Remove token");
    expect(unset).toContain("Save a Flex token first.");
    expect(unset).toMatch(/<button[^>]*disabled=""[^>]*>Fetch now/);

    const mounted = render({ settings: settings({ tokenSource: "mounted" }) });
    expect(mounted).toContain("mounted secret file");
    expect(mounted).not.toContain('id="flex-token"');
  });

  it("shows progress while a fetch is running", () => {
    const html = render({
      settings: settings({ running: true }),
      runs: [
        run({
          status: "running",
          finishedAt: null,
          message: null,
          progress: "waiting for IBKR",
          previewId: null,
          previewState: null,
        }),
      ],
    });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Fetching…/);
    expect(html).toMatch(/role="status"[^>]*>waiting for IBKR…/);
    expect(html).toContain(">Fetching<");
  });

  it("lists runs with formatted timestamps and the right follow-up", () => {
    const html = render({
      runs: [
        run(),
        run({
          id: "run-2",
          trigger: "scheduled",
          status: "duplicate",
          message: "Already imported: this statement is byte-identical.",
          previewId: null,
          previewState: null,
          importId: "import-9",
        }),
        run({
          id: "run-3",
          status: "failed",
          message: "IBKR Flex error 1012: Token has expired.",
          previewId: null,
          previewState: null,
        }),
        run({ id: "run-4", previewState: "committed", importId: "import-4" }),
        run({ id: "run-5", previewState: "gone", previewId: null }),
      ],
    });
    expect(html).toContain('<time dateTime="2026-12-30T10:00:00.000Z"');
    expect(html).not.toContain(">2026-12-30T10:00:00.000Z<");
    expect(html).toContain("Review staged import");
    expect(html).toContain(">Already imported<");
    expect(html).toContain('href="/imports?import=import-9"');
    expect(html).toContain("Token has expired");
    expect(html).toContain(">Imported<");
    expect(html).toContain('href="/imports?import=import-4"');
    expect(html).toContain(">Preview expired<");
    expect(html).toContain(">Scheduled<");
    expect(html.match(/Review staged import/g)).toHaveLength(1);
  });

  it("falls back to a note when the host page cannot open previews", () => {
    const html = render({ runs: [run()], canReview: false });
    expect(html).not.toContain("Review staged import");
    expect(html).toContain("Waiting for review");
  });

  it("surfaces an error and a paused schedule", () => {
    const html = render({
      error: "IBKR limits how often a token may be used.",
      settings: settings({ schedulePaused: true, nextRunAt: null }),
    });
    expect(html).toMatch(/role="alert"/);
    expect(html).toContain("IBKR limits how often");
    expect(html).toContain(">Schedule paused<");
    expect(html).toContain("Automatic fetching is paused");
  });
});

describe("FlexFetchPanel", () => {
  it("renders a loading state before any request resolves", () => {
    const html = renderToStaticMarkup(<FlexFetchPanel />);
    expect(html).toContain("Loading IBKR fetch settings");
  });
});

describe("flex-api helpers", () => {
  it("labels runs and states", () => {
    expect(flexRunLabel(run()).label).toBe("Staged for review");
    expect(flexRunLabel(run({ status: "cancelled" })).label).toBe("Cancelled");
    expect(flexStateLabel(settings()).label).toBe("On");
    expect(flexStateLabel(settings({ queryId: null })).label).toBe(
      "Setup needed",
    );
    expect(flexFetchBlocker(settings())).toBeNull();
    expect(flexFetchBlocker(settings({ enabled: false }))).toMatch(/Turn on/);
    expect(flexFetchBlocker(settings({ queryId: null }))).toMatch(/query ID/);
  });

  it("has no schema field that could carry the token", () => {
    const parsed = FlexSettingsSchema.parse({ ...settings(), token: "secret" });
    expect(parsed).not.toHaveProperty("token");
    expect(FlexRunSchema.parse(run())).toEqual(run());
  });

  it("passes unknown preview fields through for the Imports page", () => {
    const staged = FlexStagedPreviewSchema.parse({
      filename: "flex-1-x.csv",
      preview: { id: "p", committable: true, accounts: ["SIM-A"], extra: 1 },
    });
    expect(staged.preview).toMatchObject({ accounts: ["SIM-A"], extra: 1 });
  });
});
