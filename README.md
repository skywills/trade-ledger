# TradeLedger

A single-user, local-first journal for IBKR Flex CSV exports. One production
container serves the compiled React frontend and the Fastify API on the same
origin and port (default `3000`), storing all state under a writable `/data`
volume. Inference is optional: the journal imports, rebuilds, reviews and
displays without any model server, and a model service is never required for
readiness.

For a step-by-step install, configuration and first-run walkthrough, see
[`docs/SETUP.md`](docs/SETUP.md). For how the project is tested and how the
acceptance checks map to tests, see [`docs/TEST-PLAN.md`](docs/TEST-PLAN.md).

## First visit and imports

Without a ready Agent model, the home page offers **Import IBKR Flex CSV**, a rebuild shortcut for saved files without a build, or **Open dashboard**. Configured Agent users can continue starting conversations from home.

In **Imports**, select one or more files. Choose **Preview files** to inspect counts and warnings before saving, or **Confirm import** to validate, commit and rebuild in one step. The receipt separates new and duplicate files. If the files are saved but the new build is unavailable or stale, choose **Go to rebuild** and run a full rebuild.

When both builds have lifecycle data, the receipt shows changed executions and all-date realized broker P&L differences by account and currency. Missing broker amounts make a difference unavailable. **Compare retained builds** opens the evidence, with source rows in a new tab so the comparison stays in place. If another build has become active, choose **Refresh comparison with current build** to compare against it. The updated figures may differ from the original receipt.

On phones, expand **Filters and export** to adjust the dashboard scope. Account warnings stay visible when the controls are closed. If **Open Positions** has no holdings in the selected currency, use the currency links to check the others. In **Transactions**, expand **Trade details** for quantity, price and broker P&L or choose **Show full table**.

## Dashboard and analytics

Open **Dashboard** for six views.

- **Overview** (`/dashboard`): realized P&L, win rate, closed/current-open counts, cumulative/monthly trends, strategy and underlying attribution, and recent trades.
- **Open Positions** (`/dashboard/open-positions`) lists current holdings and their supporting records.
  - **Portfolio exposure** summarizes the existing risk board by underlying and expiration week. Simulate put assignments, check call coverage, inspect qualifying spread losses and set optional warnings for concentration or assignment cash. See [scope and assumptions](docs/analytics.md#portfolio-exposure).
- **Analysis** (`/dashboard/analysis`) shows performance, comparisons and transactions. Use **Compare** to rank strategies or underlyings, compare two groups or benchmark one against all closes, then open the supporting trades. See [comparison metrics](docs/analytics.md#compare-performance).
  - **Option premiums** shows short option sales, buybacks, a daily calendar, retention by strategy, monthly and yearly results, and opening credits on remaining short contracts. See [premium reporting](docs/analytics.md#option-premiums).
- **Insights** (`/dashboard/insights`) shows expectancy, realized reward/risk, holding periods, a closing calendar, option cash flow, assignments, Wheel campaigns and saved review trends. See [metric definitions](docs/analytics.md#insights).
- **Income** (`/dashboard/income`): dividends, payments in lieu, withholding tax, interest, fees, and deposits and withdrawals from Statement of Funds rows. See [income](docs/analytics.md#income).
- **Reports** (`/dashboard/reports`): period reviews, data-quality notes, saved reviews and draft notes, and browser Print / Save as PDF.

Choose one currency and either broker-reported or reconstructed P&L. Closed-trade performance uses the strategy close date; transaction activity uses execution dates. Current-open counts describe the active build, even when viewing an older period. Missing amounts remain unavailable and coverage is shown. Fees/credits retain their signs and are not subtracted again from P&L. Cumulative P&L and realized drawdown are closed-trade measures, not account equity or unrealized valuation.

Filters are preserved in the URL. CSV exports cover the full selected scope rather than the visible page and retain exact decimal values and build/ledger provenance. If the active build changes during a drill-down/export, refresh analytics before continuing. Reports default to the current month unless an explicit period is supplied. Draft notes are included in print. Choose **Save review** to retain a copy in the journal. See [account selection and export columns](docs/analytics.md).

## Trade review tools

- **Spread suggestions** (Review): single-leg option trades entered as separate orders can be combined into one trade or dismissed. Filter by account, currency, underlying, strategy, opening date or expiry. Check individual cards across pages or choose **Select matching**. The selected count includes checks outside the current filters. **Clear selection** removes all checks. Before confirming a batch, expand **Review included legs and accounts** and check any notes and stop prices. A change to the build or a later decision can interrupt the batch. Check the receipt and revision history before retrying. Same-expiry matches take priority. Remaining legs may form a [calendar or diagonal](docs/analytics.md#calendars-and-diagonals). Review both expiry dates before combining. Synchronized orders may also qualify as ratios, butterflies and condors. Confirm each combination before it changes grouping.
- **Grouping preview** runs a projection rebuild on a temporary local database before you confirm one or more spreads. Compare strategy counts, broker and reconstructed P&L, missing amounts, seller coverage and changes by closing month for each affected account and currency. If imports or grouping changes are pending, rebuild in Maintenance before previewing. Notes and stop prices can be edited without a rebuild. Each merge and its carried note are saved together. The preview needs temporary disk space for a copy of the journal database.
- **Dismissed spreads** (Review) lists active dismissals. **Undo dismissal** retains the original decision in history, withdraws it and rebuilds. The detector suggests the legs again only if they still qualify. This action cannot undo a completed merge.
- **Open Positions** adds an expiry and risk board: days to expiry, opening cash and per-contract risk figures. On boards with more than ten contracts, the nearest two current or upcoming expiry weeks start expanded. If there are none, the last group starts expanded. Select a group heading to toggle it. **Show more contracts** reveals ten more rows at a time. Group totals cover the full week. Holdings defaults to ten rows per page. No live prices, margin or valuation.
- **Trade tags**: one setup, mistake categories and free tags per strategy, with journal and analytics filters and breakdowns. Analytics include label changes after a rebuild. When trades are combined, the surviving trade shows the labels of all of them. By default one stop survives and additional stops are recorded in the combined note. Choose **Keep separate notes and stop prices per leg** during spread confirmation to edit each leg from the combined strategy. These stops are journal entries only.
- **Option seller metrics** (Insights): single-leg results, closed credit verticals and covered calls with linked shares. Expand a trade count for links to the underlying trades. Performance summary CSV includes seller results. See [definitions and coverage](docs/analytics.md#seller-returns-and-coverage).
- **Roll chains**: same-order rolls and manual roll links, shown on strategy and lifecycle pages and summarised in Insights. Combined trades show the original roll steps with links to the surviving trade.
- **Import digest**: after an import, what changed, new review issues, possible spreads and upcoming expiries. No AI model is used.

## Updating historical contract IDs

Keep importing Trades on your usual schedule. Adding **Conid** to Trades helps identify contracts on future fills. To fill missing IDs on old executions, preview a re-export of the original period with only Conid added. Inspect the estimated new executions, missing IDs filled and conflicts before confirming. A new reporting period alone cannot identify every closed historical contract. Keep the original imports. No database reset or daily position snapshot is required.

See [historical enrichment and overlapping exports](docs/analytics.md#historical-enrichment-and-overlapping-exports) for exports without trade IDs and checks on changed records. Run a full rebuild in Maintenance after upgrading to use the new normalization rules.

## Comparing positions and results

- In **Dashboard → Open Positions**, expand [IBKR position reconciliation](docs/analytics.md#ibkr-position-reconciliation) to compare current journal quantities with an imported Flex Open Positions summary. Inspect differences by account, report date and currency without changing holdings. [Historical position values](docs/analytics.md#historical-position-values) show signed value, gross exposure and unrealized P&L from optional statement marks.
- In **Dashboard → Insights**, expand [Performance attribution](docs/analytics.md#performance-attribution) to see which underlyings, strategies, setups, entry and holding periods, assignments, rolls and closing months contributed to P&L. Select a close count to inspect the trades. [Execution quality](docs/analytics.md#execution-quality-and-holding-efficiency) covers trading costs, seller exits, holding efficiency and recurring mistakes.

## Weekly workflow and account statements

Under **Dashboard → Reports**, open [Weekly exception review](docs/analytics.md#weekly-exception-review) to compare outstanding issues, check entries against a playbook and save a dated snapshot. Expand **Saved reviews → Frozen weekly review** to inspect the original results.

[Account statements](docs/analytics.md#account-statements) shows net asset value (NAV) history from imported Change in NAV rows. The trade and cash sections alone cannot supply these figures.

After upgrading, rebuild the journal in **Maintenance** to apply the new calendar and diagonal classification to existing trades. A projection rebuild is sufficient if the ledger is current. No database migration is required for these features.

## Reviewing changes

- **Maintenance → Compare builds** shows a retained build alongside the active build. Totals cover all dates, grouped by account and currency. Open an execution to see the old and new allocation slices and source rows. The comparison leaves the active build unchanged. Decisions between the two watermarks are listed separately.
- **Review → Journal quality** lists build issues, quarantines, incomplete lifecycles, estimates, basis reconciliation, missing broker amounts and overlapping imports. The same execution can have multiple sources. Check the linked rows before treating overlap as duplication.
- **Dashboard → Reports** supports daily, Monday–Sunday weekly, monthly and custom periods. Save notes, a thesis, an exit rationale, a mistake category, a discipline rating and tags. Each distinct review creates a dated snapshot with the build, scope, closed count, P&L and missing count. **Saved reviews** shows history across scopes. Reopening a scope uses the current build. Saving identical content for the same scope and build returns the original snapshot. Drafts survive a trip to Agent and back. Reloading or navigating to another non-report screen discards them.
- **Draft question** buttons prepare editable Agent messages from comparisons, reports, reviews, quality findings and lifecycle details. Review the included evidence before sending. Long excerpts are marked when truncated. A verified default model is required to send. Existing cloud consent and action approvals still apply.

The first startup upgrades the journal to SQLite schema 12. Create a backup before upgrading if you may need to run an older application version. Saved reviews are included in the database backup and removed when you reset journal data. Schema 11 adds the IBKR Flex fetch settings and fetch history; see [Fetching from IBKR](#fetching-from-ibkr-optional). Schema 12 adds the cash ledger (dividends, interest, fees, withholding tax, deposits and withdrawals read from Statement of Funds rows); the active build is marked stale after the upgrade and a **full rebuild** backfills it from the imports you already have.

The estimated broker-P&L count links to the affected completed lifecycles or
strategy components. Lifecycle timelines show allocated broker amounts and their
source rows. Settlement review findings link to affected lifecycles; see
[SPXW Flex evidence fields](docs/SPXW-FLEX.md) for optional Statement of Funds
settlement support, required cash currency, and conservative matching rules.

Basis-reconciled broker P&L is disclosed separately from estimated P&L: matched
opening costs reconcile to the broker total, so those lifecycles are not counted
in the estimated warning tier.

## Lifecycle pages and P&L differences

**Lifecycles** shows 25 rows per page. Next and Previous keep the active build ID in the URL. If another build becomes active, choose **Retry** to return to the first page of current results. Review issues have independent 25-row pages. Pending connections, issues and campaigns can refer to cycles outside the visible trade page. Use **Show more connection groups** to reveal another ten groups without separating fills for a single underlying.

Open **Review → Journal quality → P&L differences** to inspect the exact reconstructed amount minus broker P&L. When a strategy and lifecycle have the same allocation evidence and amounts, one finding links to both. Expand **Allocated fills** to inspect the account, date, symbol, signed quantity, allocated cash and original import rows. A split fill represents part of a source execution. For whole option closes, the closing row check subtracts reported FIFO P&L from net cash plus signed cost basis. This isolates differences already present in a single row. Older warnings without retained evidence remain visible. These diagnostics do not change the journal or determine which amount is correct.

See [lifecycle API scope and performance](docs/large-benchmark.md#lifecycle-pages) for request parameters and measurement limits.

## Reviewing covered-call connections

**Review** and **Lifecycles** group related call fills into one connection review.
Open **Review connection** to see the share lifecycle, chronological trades,
contract quantities and coverage required. The preview checks the change in an
isolated journal before enabling **Confirm connection**. Matching Agent connection
proposals use the same review panel and still require your confirmation.

Choose **Keep trades separate** when the calls are independent. Confirmation
saves the decision and updates the journal; **Undo connection** is available in
the result panel while no later decisions have been saved. Undo retains the
original decision in history. Interrupted requests can be retried without saving
the decision twice. Use **Advanced adjustments** to split individual fills,
correct source quantities, or revise an earlier decision.

## Requirements

- Node.js `22.19.0` (the app pins `>=22.19.0`). Docker is optional but is how
  the production image is built and smoked.
- No GPU and no bundled model server or weights. The image ships only the app.
- Local storage for SQLite. Do not run the data directory on a network
  filesystem: SQLite WAL requires local persistent storage.

## Quick start with Docker

```bash
docker compose up --build
# open http://localhost:3000
```

Compose binds host `127.0.0.1:3000` (loopback only), mounts the named
`journal-data` volume at `/data`, and maps `host.docker.internal` to the host
gateway. It starts no model server and holds no cloud key.

Run the image directly:

```bash
docker build -t trade-ledger .
docker run --rm -p 127.0.0.1:3000:3000 \
  -v journal-data:/data \
  -e ALLOWED_ORIGIN=http://localhost:3000 \
  trade-ledger
```

The container runs as UID/GID `1000` (non-root). Static assets live inside the
image, never on `/data`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATA_DIR` | `/data` (image) | Writable root for SQLite, imports, transcripts, backups. |
| `HOST` | `127.0.0.1` (Node), `0.0.0.0` (image) | Listener bind address. The app has no authentication, so keep it on loopback outside a container. |
| `PORT` | `3000` | HTTP port. |
| `ALLOWED_ORIGIN` | required in production | Exact browser origin allowed for mutations (e.g. `http://localhost:3000`). |
| `ALLOWED_HOSTS` | unset | Extra comma-separated `host[:port]` values accepted in the `Host` header. The `ALLOWED_ORIGIN` host and `localhost`/`127.0.0.1`/`[::1]` are always accepted; any other Host gets `421 HOST_NOT_ALLOWED` (DNS-rebinding defence). |
| `UPLOAD_LIMIT_BYTES` | `20971520` (20 MiB) | Per-upload byte limit. |
| `STATIC_DIR` | `dist/web` in production | Optional override of the compiled frontend directory. |
| `JOURNAL_SECRETS_DIR` | unset | Optional allowlisted directory for mounted secret files (`file:` credential refs). |

Copy `.env.example` to `.env` for non-compose runs. Never place provider keys
in `.env` in the image; pass them at run time.

## Data, persistence and ownership

- SQLite uses WAL, a busy timeout, and serialized mutations; one application
  replica is required. Do not scale the service beyond one replica.
- All state lives under `/data`: the database, `originals/` imports,
  `transcripts/`, `backups/` and, if you save an IBKR Flex token, `secrets/`
  (never included in a backup).
- With a bind mount, the host directory must be owned by UID/GID `1000` so the
  non-root container can write it: `sudo chown -R 1000:1000 ./data`.
- A named volume is the simplest option (Docker sets ownership on first use).

## Fetching from IBKR (optional)

Off by default. When you turn it on, the journal requests your saved Flex query
from IBKR's Flex Web Service and stages the statement as an ordinary import
preview. Nothing is imported until you review and confirm it; a byte-identical
statement is reported as already imported.

- The Flex token and query ID are sent only to
  `https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService`
  ([IBKR documentation](https://www.interactivebrokers.com/docs/web-api/api-reference/send-request)).
  Redirects are refused and no other host is ever contacted.
- The Flex query's format must be CSV. An XML statement is rejected with
  instructions.
- The token is write-only. It is stored in `secrets/ibkr-flex-token` under the
  data directory with mode `0600`, never in SQLite, a log, an API response or a
  backup. Alternatively mount it read-only as
  `$JOURNAL_SECRETS_DIR/ibkr-flex-token`; a mounted token cannot be changed from
  the app. After a restore, enter the token again.
- Automatic fetching runs only while the journal process is running, at most
  one fetch at a time, and pauses after a failure that needs your attention
  (expired token, wrong query ID, XML format) until you save the token or query
  ID again. IBKR allows one request per second and ten per minute per token.
- Resetting journal data clears the fetch history and keeps the Flex settings
  and token.

## Credentials and secrets

Pass credentials through the environment or mounted secret files, never
through the image, a backup or a log. In a model profile:

- `env:NAME_API_KEY` reads the process environment variable `NAME_API_KEY`.
  Only uppercase names ending in `_API_KEY` (e.g. `OPENAI_API_KEY`) are
  allowed, so a profile can never read other process secrets.
- A `cloud` profile endpoint must use `https://` unless it is on loopback.
- `file:/secrets/key` reads an allowlisted file under `JOURNAL_SECRETS_DIR`.
  Mount that directory read-only, for example `./secrets:/secrets:ro`.

Responses expose only the credential's configured/missing status, never its
value. Unauthenticated local endpoints need no key; the app sends a documented
per-profile placeholder and never borrows an ambient cloud credential.

## Agent chat

The **Agent** page (`/chat`) is an optional conversational assistant over your
journal. It needs a verified default model profile (see Local inference) and
can read strategies, transactions, imports and review evidence through bounded
read-only tools. Performance tools use the dashboard's lifecycle/strategy units,
P&L basis, filters and exact decimal calculations. Connected trades and explicit
wheel campaigns have their own evidence tools.

- Analytics default to lifecycle results and broker P&L. Replies identify the
  selected currency; currencies and P&L bases are never combined or substituted.
- Current-position summaries use remaining strategy quantities, grouped by exact
  account, currency and instrument. Net and gross long/short quantities preserve
  offsetting holdings; contributors, lifecycle links and unresolved attribution
  have separate pages. Contributors report quantities once with lifecycle counts;
  linked IDs are retrieved through `section=lifecycle_links`. Unscoped unresolved counts disclose evidence that cannot satisfy the
  requested filters. These are journal quantities, not live values.
- Analytics exports return a clickable **Download CSV** link for all selected
  rows through the existing export route. Currency, basis and build are pinned;
  regenerate the link after a rebuild. Downloads start only on click. No export
  file is persisted and CSV bodies stay out of model context. Other model-authored
  links remain text.
- Drawdown describes cumulative completed-trade P&L, not account equity.
- Source rows include quarantined evidence. Raw field values are private,
  immutable data retrieved in Unicode-safe chunks; preview issues are paginated.
- Reads carry build provenance. A changed build rejects a pinned drill so the
  assistant can refresh its evidence. List pages have at most 50 rows and may
  shrink to fit the model; continuation points to the actual next row.
- Capability discovery lists registered tools, approval modes, proposal kinds
  and limits. Live prices, Greeks, FX conversion, account equity reconstruction
  and multiplier corrections are unavailable.

- The assistant can also read performance insights, journal quality, saved
  reviews and build comparisons, and draft a period review. Saving that review
  asks for your **Allow** and shows the full text first.
- Imports, rebuilds and backups ask for your explicit **Allow** before they run.
- Decisions are never written by the agent directly; they are only created from
  proposals you accept.
- Decision history supports exact strategy, lifecycle, campaign and import
  references, with effective/superseded status computed before pagination.
- `preview_proposal` runs a hypothetical correction in an isolated temporary
  database with a full rebuild. It never changes the live journal. It can take
  roughly as long as a rebuild and has a 30-second cooperative timeout. A changed
  build or decision watermark discards the result; refresh evidence and rebuild
  stale data before retrying.
- `submit_proposal` repeats this validation before saving a pending card, with at
  most 20 cards per turn. Invalid proposals create no run or card. Each card
  shows the proposed changes; **Accept** revalidates the current journal before
  writing a decision. Preview totals do not guarantee later acceptance results.
- Supported proposals include allocations, identity bindings, explicit grouping,
  lifecycle events, notes, stop losses, group merges, import inclusion/exclusion,
  lifecycle attachments/membership/attachment rejection, wheel campaigns and
  campaign membership. `supersedesId` can replace a retained decision. Group
  splits (which lack allocation mappings), manual valuations, generic rejection
  proposals and multiplier corrections remain unsupported. Existing saved cards
  continue to work without a database migration.
- CSV files can be attached to a message for an import preview.
- Replies stream as the model generates them. Expand **Thinking** to see live
  thinking text when the provider supplies it, plus tool activity. Thinking is
  saved with the conversation and the block collapses when the reply finishes.
- Open a conversation to **Rename conversation** or **Delete conversation** in its header. Stop an active reply first. Deleting a conversation removes its messages and chat transcripts; accepted journal decisions remain.
- Each thread is capped at $5 of estimated cost and 1M generated tokens.

## Local inference

Two network arrangements are documented; `localhost` inside the app container
means the app container, not the host:

- Host inference server via the gateway:
  `http://host.docker.internal:11434/v1` (compose adds
  `host.docker.internal:host-gateway`). The host server must bind an address
  reachable from the container.
- Another service on the compose network, for example `http://ollama:11434/v1`.

A profile must declare tool support to pass compatibility, since proposals are
validated tool calls. An unavailable inference endpoint must not fail
readiness: `/health/ready` depends only on the database and migrations.

Optional manual smoke against a real local server (never run in CI, sends only
the fixed synthetic probe and writes no journal decision):

```bash
npm run build
LOCAL_MODEL_ENDPOINT=http://host.docker.internal:11434/v1 \
LOCAL_MODEL_ID=llama3.1 npm run smoke:local-model
```

## Reverse proxy and origin

When exposing the journal beyond the host, terminate authentication at a
user-managed reverse proxy and set `ALLOWED_ORIGIN` to the public origin.
Built-in multi-user accounts are out of scope: every authenticated visitor has
the same single-user access. Forwarded identity headers do not grant
authorization. Cross-origin and unexpected-content-type mutations are
rejected; uploads and mutations must be same-origin.

## Import fields

Flex CSV headers are matched by name (a header record is detected by field
names, not offsets). Recognized fields:

`ClientAccountID, AssetClass, Symbol, UnderlyingSymbol, Conid,
CurrencyPrimary, TradeDate, DateTime, Quantity, TradePrice, Proceeds,
IBCommission, Taxes, NetCash, FifoPnlRealized, CostBasis, Notes/Codes,
IBOrderID, BrokerageOrderID, IBExecID, TradeID, Expiry, Strike, Put/Call,
Multiplier, LevelOfDetail, OpenDateTime, PositionActionID, TimeZone,
OrigOrderID, OrigTradeID, RelatedTradeID`.

Aliases `Price`, `Commission`, `Code`, `Date/Time`, `OrderID` and `ExecID` are
accepted. Unknown columns are preserved verbatim. Summaries and `ST` lots
never inflate trades or P/L.

## Duplicates and corrections

- Re-uploading an identical file is idempotent: the commit reports
  `duplicate: true` and adds no second import or execution.
- Duplicate-looking fills with distinct execution IDs remain distinct
  (Scenario C).
- Corrections and cancellations are retained as revisions: the old revision is
  preserved and only an explicit correction replaces or reverses an active
  effect. Conflicting payloads surface as review rather than silently
  replacing data.
- An import can be excluded (and re-included) through a retained, reversible
  decision; raw evidence is never deleted.

## Migrations

Versioned SQL migrations run before the server accepts traffic. The server
fails closed on an incompatible schema: if the persisted schema is newer than
the application supports, startup aborts with a non-zero exit and readiness
never reports ready. Ship a matching application version rather than opening
the store.

## Backup and restore

- Before upgrading, stop every journal server and maintenance command using the
  same data directory, including containers. If startup reports a legacy lock
  after you verify they have all stopped, remove the leftover `journal.lock`
  **file** and retry. Current versions recover their lock directory automatically
  after a crash. The service account needs write access to the persistent
  `.journal-owner.sqlite` file.

- Backups pause commits long enough to capture a consistent snapshot, then
  include original files, transcripts and retained decisions with checksums.
  Secrets are excluded.
- Create a backup from the Maintenance UI (or `npm run backup`), then download
  the archive if needed.
- Restore is offline only and refuses to run while an instance holds the
  data-directory lock. It validates checksums, schema compatibility and
  referenced-file completeness, and makes a pre-restore backup before swapping:

  ```bash
  npm run restore -- --archive backup.tar --data-dir /data
  ```

- Use **Verify backup** beside an archive or run `npm run verify -- --archive backup.tar`. Verification checks the database, original file digests and decision watermark in a temporary directory. It leaves the live journal untouched. Maintenance shows the last successful restore on this destination separately.
- After restore, reconfigure credentials: secrets are never stored in a backup.

## Reset journal data and reuse model settings

In **Maintenance → Reset journal data**, review the counts, type `RESET`, and
choose **Confirm reset**. This permanently clears imports, staged uploads,
accounts, derived trades/builds, saved reviews, review decisions, analysis runs, conversations,
original CSV files, transcripts and job history. Model profiles, their current
compatibility checks/default selection, and existing backup archives are kept.
Create and download a backup first if you may need the journal again. Reset
refuses while uploads, model checks, replies or background jobs are active;
a cancelled job must finish stopping before reset can proceed.

For a separate fresh database, use **Maintenance → Model profiles → Export model
configuration**, then **Import model configuration** in the new instance. The
versioned JSON includes profile settings, pricing and credential references
(`env:NAME` / `file:/path`), never resolved keys or verification results. Supply
the referenced environment variables or secret files on the new instance, run
**Test**, and choose **Make default**. Import adds profiles atomically; an invalid
entry or an existing/duplicate name rejects the entire file without overwriting
anything. Rename conflicting entries in the JSON before importing. Export/import
does not automatically select a default or authorize cloud use.

Reset changes the running app's data without requiring a container restart.
It keeps the existing database file and schema; it does not erase retained backups.
If file cleanup fails after records are cleared, the app reports this explicitly;
fix data-directory permissions and repeat reset to finish removing the files.

## Health

- `GET /health/live` reports process liveness.
- `GET /health/ready` reports database and migration readiness and is
  independent of any model service.

## Development and CI

```bash
npm ci
npm run check:all      # Biome + typecheck
npm test               # vitest (unit + integration)
npm run test:performance  # 5,000 synthetic executions in a disposable journal
npm run test:coverage  # whole-source V8 coverage reports in coverage/
npm run build          # server tsc + migrations + vite frontend
npm run test:build-smoke # build + compiled-server migration smoke
npm run test:e2e       # Playwright chromium (builds + isolated servers per spec)
npm run test:docker    # compose config + real Docker smoke
```

`.github/workflows/trade-ledger.yml` runs coverage, uploads its reports, and runs
the compiled-server smoke before browser acceptance on Node 22.19.0. Browser
specs use separate temporary journals and dynamic loopback ports; the journal
spec retains its explicit serial scenario within that file. CI reuses the smoke
build with `E2E_SKIP_BUILD=1`. For local browser tests, omit that variable to build
first. No release tooling is required.

Coverage includes all TypeScript source, including files not imported by unit or
integration tests. Open `coverage/index.html` for the report; Playwright execution
is not included. CI enforces 80% whole-source line coverage and runs the
[synthetic performance checks](docs/large-benchmark.md#regression-checks).
See the [release notes](docs/release-candidate.md) for upgrade and rollback steps.
