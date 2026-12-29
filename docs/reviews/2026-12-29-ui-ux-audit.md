# TradeLedger UI/UX audit · 29 December 2026

**Start with the first session and the daily dashboard.** A trader can use the journal without a model, but a fresh visit to `/` directs them to model setup. After import, a phone user sees export and filter controls before they can read their result. Both problems can be addressed with components and routes already in the app.

## Evidence and scope

I built revision `4e97e8e` and ran two exploratory Playwright passes against temporary local stores in Chromium. I used the synthetic spread from [scenarios](../../test/fixtures/scenarios.ts), imported it twice, and inspected all eight primary destinations and all five Dashboard views at 1440 × 900 and 375 × 812. I also opened a strategy, activated a focused source link with Enter and tried Agent help on an empty queue. [Screenshots](screenshots/2026-12-29/) show the current UI. Build IDs differ between runs.

The sample has four executions, one closed lifecycle, no open positions and no review issues. This covers a short journal and the unconfigured Agent. Large portfolios, live models, physical touch devices, assistive technology and other browsers remain unverified. Priorities reflect task impact. They are not estimates of user frequency or a compliance assessment.

**Keep** the [desktop overview](screenshots/2026-12-29/dashboard1440.png) with its aligned figures, explicit currency, negative sign and coverage count. At phone width the tested pages contained horizontal scrolling within tables. The visible keyboard focus on source links and successful jump to the original CSV row are worth preserving. The [November review](2026-11-21-page-ux-audit.md) documents earlier navigation and journal improvements.

## Recommended first release

### 1. Give a new user a direct route to their first trade · High

[Fresh home](screenshots/2026-12-29/home375.png) shows New conversation, an empty conversation list and “Set up a model to start.” Imports is inside Menu. A first-time user has little reason to know setup is optional.

- On [the root route](../../src/web/App.tsx#L44), check the existing journal state. With no imports, lead with **Import IBKR Flex CSV** and link to the setup guide. Label Agent setup as optional. When data exists, offer **Open dashboard**. Keep explicit chat links and the configured chat experience intact.
- Distinguish a missing build with committed files from a new store. Offer rebuild recovery in that case. Show retry on a failed state lookup.
- **Acceptance** — At 375px a fresh visitor reaches the file chooser without opening Menu or configuring a model. A direct thread URL still opens that thread.

### 2. Put the result above the controls on phones · High

[Overview](screenshots/2026-12-29/dashboard375.png) starts its first metric card around y = 751px. The completed P&L amount is below the 812px viewport. Reports wraps to a second navigation line. Export is more prominent than the result. In contrast, [Open Positions](screenshots/2026-12-29/dashboard_open-positions375.png) already folds controls away.

- Reuse the [existing disclosure](../../src/web/dashboard/DashboardPage.tsx#L42) for narrow Overview, Analysis, Insights and Reports. Keep period, account, currency, counting unit and P&L basis visible in a compact scope summary. Expand on validation errors and focus the invalid field. Keep build and coverage information beside the figures.
- **Acceptance** — At 375 × 812 with this fixture, the full **−451.66 USD** result, its completed-lifecycle label and win rate are visible without scrolling. Changing period, switching tabs, returning via Back and exporting all use the same scope. At enlarged text sizes allow wrapping and vertical scrolling.

### 3. Make Review actions match the queue · High, small change

[Review after clicking Agent help](screenshots/2026-12-29/ask375.png) says “Nothing needs attention” and “No model profile is selected” simultaneously. [ReviewQueue](../../src/web/review/ReviewPage.tsx#L243) renders the action whenever review data exists.

- Render issue-specific help only when the current page has actionable issue keys. Keep past analyses and manual decisions accessible. With issues and no ready profile, offer optional setup alongside manual resolution.
- **Acceptance** — Zero issues and an empty paginated result expose no issue prompt. With issues and a ready profile, the thread receives only the current page’s distinct keys.

## Next release

| Priority | Observed friction | Proposed change and verification |
| --- | --- | --- |
| High | [Transactions](screenshots/2026-12-29/transactions375.png) measures 788px inside 341px. [Focusing View source](screenshots/2026-12-29/sourcefocus375.png) hides the symbol, date and action. The four links have identical names. | Add a compact [transaction row](../../src/web/transactions/TransactionsPage.tsx#L35) with date, instrument, action, signed cash and source together. Expand for all fields and retain the full table option. Include source row number and instrument in the accessible link name. Verify two same-day fills can be distinguished and Enter opens the correct row. |
| Medium | [Duplicate receipt](screenshots/2026-12-29/done1375.png) combines “Already imported” with “Import complete” and leaves Confirm import enabled. [One click](../../src/web/imports/ImportsPage.tsx#L199) previews, commits valid files and rebuilds. A mixed batch gets the same duplicate prefix. | Show separate new and duplicate file counts plus build status. After success replace Confirm with **Choose more files**. Offer a review step for warnings before commit. Preserve retry after a failed rebuild and the previous-build comparison. Test new, duplicate-only, mixed and partially failed batches. |
| Medium | Every sampled browser tab is titled [TradeLedger](../../index.html#L11). Users comparing a transaction and its source cannot identify either tab by title. | Update the title on route changes, e.g. “Transactions · TradeLedger” and “Import row 2 · TradeLedger”. Omit account IDs and file paths. Verify direct loads, client navigation and Back. |
| Medium | [Maintenance](screenshots/2026-12-29/maintenance375.png) places two touching rebuild buttons above comparison, rollback and backup. The page measured 3,328px on mobile. | Group tasks under Compare, Rebuild, Recovery and Models with jump links. Explain when to use each [rebuild mode](../../src/web/maintenance/MaintenancePage.tsx#L142) and separate wrapped actions by 8px. Verify the existing Models deep link and confirmation flows. |
| Low | [Empty holdings](screenshots/2026-12-29/dashboard_open-positions375.png) displays table headers and disabled pagination. [Lifecycles](screenshots/2026-12-29/lifecycles375.png) shows “1 lifecycles” and splits “Account” across lines. | In [DetailTable](../../src/web/dashboard/DetailTable.tsx#L270), hide pagination for one page, distinguish zero holdings from filtered results and offer reset when relevant. Use singular counts and minimum widths for short headers. Check zero, one and multiple pages. |

## New enhancement proposal — What changed since my last import?

The [existing comparison](../../README.md#reviewing-changes) already shows all-date totals by account and currency, allocation changes and source rows. The receipt links to it. Bring a short summary into the receipt itself. A trader should be able to explain a changed result from the receipt without navigating through Maintenance.

1. **Receipt** — Show new and duplicate file counts, build outcome and **Review changes**. For a first build, offer **Open dashboard** instead.
2. **Change summary** — Start with the pre-import baseline and current build. Show the number of affected executions and all-date differences grouped by account and currency. Label the metric and scope. Keep different currencies separate and mark unavailable values explicitly.
3. **Evidence** — Reuse the existing execution details. Preserve the selected execution and comparison page when returning from a source row. If the active build changed, offer refresh. If the baseline expired, explain that comparison is unavailable.
4. **Release check** — Import two overlapping synthetic statements. A tester can identify the changed record, verify the source and return without rollback. Repeat with duplicate-only input and a missing baseline. Confirm the comparison itself never changes the active build.

Start with the receipt and navigation. Use the comparison totals for the summary and load execution details on demand. Avoid deriving totals from a single page. Keep these checks in the existing Playwright import-comparison, dashboard, journal and review suites when implementing the changes.

## Implementation follow-up

The sections above record the original audit. The [first-run and import guide](../../README.md#first-visit-and-imports) describes the implemented workflow. These screenshots show the updated application in Chromium at 375px.

| Workflow | Before | After |
| --- | --- | --- |
| Start without a model | [Agent setup](screenshots/2026-12-29/home375.png) | [Import or open the journal](screenshots/2026-12-29/after-home.png) |
| Check results | [Expanded controls](screenshots/2026-12-29/dashboard375.png) | [Scope and four metrics](screenshots/2026-12-29/after-dashboard.png) |
| Trace an execution | [Wide transaction table](screenshots/2026-12-29/transactions375.png) | [Contract, cash and source together](screenshots/2026-12-29/after-transactions.png) |
| Check an import | [Duplicate receipt](screenshots/2026-12-29/done1375.png) | [Mixed batch with separate account totals](screenshots/2026-12-29/after-receipt.png) |

The new receipt example adds a second synthetic account. It illustrates the difference between unavailable broker amounts and a known zero. The summary covers the two builds, including any intervening decisions. It does not attribute every change to the files just selected.
