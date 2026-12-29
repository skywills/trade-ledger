# TradeLedger enhancement roadmap

Reviewed main at `f376122` on 2026-12-29. The findings and baseline measurements below describe that revision. The five phases have since been implemented in the working tree. See the [user guide](../../README.md#reviewing-changes), [analytics measurements](../analytics.md) and [recovery instructions](../SETUP.md).

## Decision

Prioritize recoverability and trustworthy exports before adding new metrics. The highest-value new feature is a comparison between retained builds. A journal user should be able to answer “Which fills changed last month's result after I imported the next statement?” without rolling back the active journal.

Keep the local React/Fastify deployment and SQLite. The application already has most of the data needed for that workflow. Moving to a service per subsystem would complicate consistent snapshots, offline restore and local operation.

## What works and where to intervene

| Boundary | Existing strength | Where to intervene |
| --- | --- | --- |
| [Import commit](../../src/server/imports/service.ts#L455) | Checks retained bytes against the preview digest and detects duplicate files | Carry the same digest through backup and restore |
| [Build activation](../../src/server/builds/service.ts#L285) | Computes a candidate against a decision watermark and checks currency of inputs before activation | Keep that check and compare retained results read-only |
| [Analytics snapshot](../../src/server/analytics/snapshot.ts#L15) | Loads the active projection and its own ledger in one SQLite transaction | Resolve account and currency together and reuse indexes within this snapshot |
| [Analytics details](../../src/server/analytics/details.ts#L19) | Rejects stale build IDs and compares numeric fields with decimal arithmetic | Apply equivalent ordering in journal routes and verify CSV parity |
| [Optional inference](../../src/server/ai/profiles.ts#L566) | Profiles are revisioned and model availability is independent of readiness | Apply revision and request identity consistently across retries |

The [November tracker](2026-11-25-whole-repo-code-review.md) marks R01–R12 resolved and R13–R24 open. Use its closure tests. The October implementation status covers an earlier revision. The measurements below distinguish fresh observations from that earlier backlog.

## 1. Make recovery independently verifiable

**Reproduced R17.** In a temporary test store, preview and commit `fixtures.spread`, replace the retained original with the seven bytes `altered`, then run `createBackup` and `restoreBackup` into a fresh directory. The archive digest differed from the committed digest. Restore succeeded and returned those seven bytes. [Original collection](../../src/server/maintenance/backup.ts#L131) checks existence. [Manifest creation](../../src/server/maintenance/backup.ts#L260) hashes the staged file. This proves the archive preserved the altered bytes, while the original evidence is lost from that backup.

- Compare each staged original to the snapshot's committed path and SHA-256 before publishing. Reject missing or mismatched originals and leave the last good archive intact. Use the existing staging pass to avoid another read of the live source.
- During restore, cross-check the staged database's import records against verified archive entries before swapping directories. Test an older archive with a valid manifest and mismatched import record. Report the offending import ID and preserve the destination.
- Add a read-only “Verify backup” action using that same validator. Show archive date, import count, decision watermark and any mismatches. Keep a separate timestamp for the last successful restore drill.

**Reproduced R20.** Run the offline backup command against an empty temporary directory containing only `.restore-in-progress`. It reported success, created `journal.sqlite` and wrote an archive. [Server startup](../../src/server/app.ts#L167) already checks this marker. Call the same guard in [runBackup](../../src/server/maintenance/cli.ts#L49) under the lock before opening the store. Assert a nonzero exit, no journal or archive creation, and an untouched marker.

**Packaging and interrupted operations.** [Dockerfile](../../Dockerfile#L23) prunes development packages and ships compiled output. The [npm maintenance scripts](../../package.json) invoke development-only tsx and TypeScript sources. Use the compiled CLI in the runtime package and retain a source workflow for developers. Extend [Docker smoke](../../scripts/docker-smoke.mjs) to run the documented commands on separate temporary volumes, then compare imports, decisions and rebuilt totals. Also invalidate previews missing staged bytes after restore and drain accepted backup jobs on shutdown (R18–R19, prior review). Test a terminated process separately from graceful shutdown.

## 2. Keep account identity and reporting scope intact

**Fresh synthetic probe.** Use the repository's [analytics fixture](../../test/fixtures/analytics.ts) with three executions, A/USD, B/USD and C/EUR. Use strategy mode and the transaction dataset. Run parsed queries through [resolveScope](../../src/server/analytics/scope.ts#L125) and [serializeAnalyticsCsv](../../src/server/analytics/csv.ts#L227), then parse CSV by header.

| Query | Observed | Acceptance test |
| --- | --- | --- |
| USD, all accounts | Keys A and B, both account cells blank (R14) | Exactly two rows with accounts A and B respectively |
| Account A, currency omitted | EUR selected, zero rows | Resolve USD for A and return A |
| Account A, USD | One row with account A | Preserve this control |

The second case is separate from R14. The resolver sorts currencies globally before applying the account filter. The result is reproducible at the service layer. An explicit currency bypasses the default. The empty response alone does not indicate missing ledger data.

- Keep row account separate from the optional filter. Set row account after spreading metadata. Check both reporting units and compare parsed output to details by execution key, including a missing-account fixture.
- Build account options from the snapshot and expose a selector in [DashboardFilters](../../src/web/dashboard/DashboardFilters.tsx). Derive available currencies from the chosen account before defaulting. Keep the date range independent so a quiet month stays visible. Preserve explicit currency requests and explain empty combinations. Never combine currencies.
- Include normalized symbol, underlying, asset class, strategy type and drill scope in export metadata. Today the [metadata](../../src/server/analytics/csv.ts#L59) omits these, so two filtered summary files can be hard to distinguish. Preserve existing column names and document additive columns.
- Fix R15 at the [journal route](../../src/server/http/routes-journal.ts#L32) using an exact decimal comparator before pagination and a stable key for ties. Test negatives, fractions, 2 versus 10, equal values with different spellings and large integers in both directions at page size one.

## 3. Remove repeated scans from filtered analytics

[Lifecycle execution slicing](../../src/server/analytics/lifecycles.ts#L49) scans every member for each execution. [Scope resolution](../../src/server/analytics/scope.ts#L218) reaches this path for lifecycle-specific filters such as campaign or symbol. Unfiltered requests can bypass it.

| Executions and members | Median of three timed calls after one warm-up |
| ---: | ---: |
| 1,000 | 26 ms |
| 5,000 | 584 ms |
| 10,000 | 1,385 ms |

Node 22.21.0, synthetic in-memory fixture, one member per execution with matching string IDs, all IDs selected. Timings cover only `lifecycleExecutions`. They exclude SQLite, HTTP, UI and partial allocations. Treat them as directional local measurements. The nested scan performs 100 million key comparisons at 10,000 × 10,000 even in this simple case.

1. Group members once by execution key within the snapshot. Preserve member order, split weights, null handling and the fast return for fully selected rows. Benchmark both fully selected and split cases.
2. Group closed rows by date for [dailySeries](../../src/server/analytics/performance.ts#L30). [Aggregate analytics](../../src/server/analytics/aggregate.ts#L61) also rescans by month and underlying and computes drawdown in groups that discard it. Measure these separately before expanding the refactor.
3. [CSV generation](../../src/server/analytics/csv.ts#L57) computes a complete summary before requesting details. Share scope resolution and avoid ranking and time series work for detail exports. Preserve validation and expected-build checks.

Require deep equality on rows, exact decimal totals, missing-value counts, ordering and source links. Measure repeated runs at fixed sizes on one runner. A proposed target is at least 5× faster slicing at 10,000 rows. Keep timing checks outside ordinary unit tests.

## 4. Add a read-only build comparison

Start in [Maintenance](../../src/web/maintenance/MaintenancePage.tsx#L45) with “Compare with active” next to retained builds. After import, link to the previous build when available.

- Load both retained projections with their own ledgers in one read transaction. Return build IDs, ledger IDs, parser and algorithm versions, decision watermarks and the exact reporting scope. If a build has been removed, ask the user to refresh. Never substitute the latest ledger.
- Show before, after and change by account and currency for execution count, open positions, unresolved items, estimated allocations and realized broker P&L by execution date. Show closed-lifecycle performance separately by close date. Keep unknown amounts and coverage explicit.
- Drill into added, removed and revised executions using account-scoped broker identity and source evidence. For ambiguous splits or regenerated IDs show unmatched rows. Avoid inferring a correction from symbol and date alone. Flag changes in allocation or decision history separately from changed source bytes.
- Test an overlapping export with one correction, a duplicate file, two accounts sharing trade IDs, a decision-only rebuild and a missing P&L amount. Totals must reconcile to each build independently. Comparison must leave the active build, import history and decision watermark untouched.

Start with execution-level differences. Add lifecycle attribution only after identity matching is reliable. This feature also creates a useful regression fixture for changes to the 1,323-line [lifecycle projector](../../src/server/lifecycles/project.ts). Extract matching, allocation and replay in separate changes with invariant tests for account isolation, quantity conservation, residual rounding and deterministic replay.

## 5. Finish optional agent reliability work

These items follow the November review. I inspected the ID creation and revision lookup paths but did not rerun the browser or provider reproductions.

- [AgentHome](../../src/web/chat/AgentHome.tsx#L102) and [useThread](../../src/web/chat/useThread.ts#L98) generate IDs at send time. Retain one key per pending draft and attachment set across uncertain acknowledgements. Drop a successful HTTP 202 response in Playwright and require one provider call on retry. An edited message gets a new key (R24).
- Filter profile checks by revision before ordering by completion time (R21). Validate probe arguments against the required schema (R22). Persist thread exhaustion independently of which limit is displayed (R23).
- Decide whether explicit-offset CSV timestamps are supported (R13). Document and test the chosen behavior, including timestamps that cross a trading date.

## Suggested delivery order

| Change | Relative effort | Release evidence |
| --- | --- | --- |
| Offline guard and packaged commands | Small | Marker refusal and runtime-image round trip |
| Verify originals and restore staging | Medium | Altered-source and old-archive tests, destination preserved |
| Account export and decimal sorting | Small | HTTP details, CSV and paged ordering agree |
| Account-aware dashboard and scope metadata | Medium | Multi-account and multi-currency browser tests |
| Index lifecycle members | Small | Same results and repeatable benchmark |
| Recovery interruptions and agent retries | Medium, independent changes | Shutdown, lost response and late verification tests |
| Retained-build comparison | Larger, staged | Read-only reconciliation against two retained builds |

## Verification boundary

On this checkout, `npm run check:all` passed with four Biome warnings and 26 informational diagnostics. `npm test -- --maxWorkers=4` passed 1,265 tests in 124 files with local loopback available. The initial sandboxed run blocked local listeners. Synthetic probes used disposable data. No personal journal or live model was needed. Browser acceptance, Docker, production build smoke and coverage were not rerun. This review is focused on data flow, recovery, analytics and selected agent behavior. It does not certify every accounting path.
