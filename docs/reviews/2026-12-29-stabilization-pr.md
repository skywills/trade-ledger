# Harden recovery and journal reviews and add performance insights

Proposed merge of `feature/journal-stabilization-insights` into `main`, based on `f376122`.

## What changes

- Verify archived source evidence and restore staging, publish CLI backups atomically and improve shutdown handling.
- Preserve account filters and decimal ordering across analytics, drill-downs and exports. Index lifecycle queries and accelerate grouping when execution timestamps share a comparable clock. Keep the conservative ordering path for ambiguous evidence.
- Separate projection reads, decision checks and lifecycle calculations. Improve model checks and Agent retry behavior.
- Compare retained builds, surface journal quality issues and save scoped reviews. An identical save for the same build returns the existing review. Edited reviews create new snapshots.
- Add [Insights](../analytics.md#insights) for historical outcomes, a closing calendar, holding periods, options, Wheel campaigns and review trends.

## Upgrade and recovery

Create and verify a backup before upgrading. Schema 10 adds `report_reviews`. The integration fixture reconstructs schema 9 in a disposable database, restores a backup into a second directory and migrates both twice. It checks the active build, decision watermark, import count, foreign keys and the empty reviews table. This fixture does not cover every historical database. To roll back, restore the pre-upgrade backup with the matching release into a separate directory and verify its active build before switching over. Reviews created after the backup would need to be retained separately.

## Independent review

The review found four issues. A trip to Agent could lose a report draft, editing a saved review could leave a stale success indicator, rollback could select the wrong import comparison baseline and interrupted backup creation could expose a partial archive. The fixes have regression coverage. Unsaved drafts remain in memory and a browser reload clears them.

## Local sample reconciliation

Identifiers were masked before importing into disposable journals. The checks used source references and decimal arithmetic. No sample files, account identifiers or monetary totals are included here.

| Input | Executions | Quarantines | Identity conflicts | Projection diagnostics |
| --- | ---: | ---: | ---: | ---: |
| Three annual exports together | 3,888 | 0 | 0 | 71 |
| Settlement export separately | 209 | 0 | 0 | 165 |

Quantity, commission and broker P&L matched the source rows. Ten annual net cash differences reconciled to separate settlement adjustments. All other net cash values matched directly. In each journal the known broker P&L agreed with the execution ledger by currency, and completed, open and unresolved totals summed to that amount.

The annual projection still reports 59 pending call attachments, five unresolved exposures, five missing openings and two broker versus reconstructed P&L warnings. The separate sample includes missing opening and multiplier evidence and unresolved event cash. Diagnostic counts can include multiple issues per execution. Ledger agreement alone cannot establish that each strategy and lifecycle is correct.

## Verification

| Check | Local result |
| --- | --- |
| TypeScript and Biome | Passed with three pre-existing CSS warnings and 30 informational diagnostics |
| Vitest with V8 coverage | 1,328 passed in 134 files, 75.88% lines and 63.24% branches |
| Compiled application | SQLite migration, health and graceful shutdown passed |
| Chromium | 143 passed, including phone layout, report persistence and comparison after rollback |
| Docker | Non-root startup, restart persistence, packaged backup, verification, restore and rebuilt totals passed |

Vitest measured line coverage of 95.23% for the Insights calculations, 96.55% for options and 93.25% for the backup module. Chromium exercises the full Insights page separately. Its coverage is excluded from the V8 totals.

See the [large-journal benchmark](../large-benchmark.md) for the synthetic inputs, runtime and memory use. The measurements include database reads and response serialization. Network transfer and browser rendering are outside the measurement.

## Performance follow-up

A 10,000-execution CPU profile showed repeated work in closing exposure and connected lot ownership. When there are no user-selected call targets, the latter now returns immediately. A regression test fails if it reads the allocation list in that case.

A repeat of the 50,000-execution single-fill case on `b0d408a` took 46.738 seconds to rebuild. Strategy and lifecycle Insights took 1.614 and 1.740 seconds respectively. The earlier same-size build took 54.626 seconds after the ordering and index changes, and exceeded five minutes before them. Other workloads ran concurrently, so these observations do not isolate the effect of one optimization.

Prioritize a paginated lifecycle list with on-demand details. The 100,000-execution single-fill case returned 69,262,572 bytes in one lifecycle response. Its 442.140-second rebuild predates the final connected-lot optimization. Profile the remaining per-symbol exposure checks and journals with ambiguous timestamps before setting latency targets.

## Phase 8 follow-up

The browser now pages lifecycle rows, pins subsequent requests to the build and keeps pending connections and issue links available across pages. The original unpaged endpoint remains available for existing callers. The grouped close matcher computes exposure once per close and reuses it for compatible candidates, basis matching and FIFO. The result is discarded before processing the next close.

Rerunning the two masked journals after these changes preserved the ledger checks and diagnostic counts above. The two annual P&L warnings represent one set of option fills attributed to a strategy and its lifecycle. Neither fill was split or sourced from overlapping imports. The allocated net cash agrees with the reconstructed result. The difference from the broker remains unexplained. Review → Journal quality → P&L differences now shows the signed difference, the owner links and the allocated fills together. The two original warnings remain available.

See [lifecycle paging and benchmark notes](../large-benchmark.md#lifecycle-pages) for scope and remaining performance limitations.

Phase 8 verification supersedes the earlier test counts. Vitest passed 1,361 tests in 138 files. Line coverage reached 82.93% and branch coverage reached 69.48%. The added component tests exercise form actions and rendered output with mocked hooks. Chromium passed 144 tests separately, including navigation after the active build changes. The compiled application and Docker smoke tests passed. TypeScript and Biome passed with the same three CSS warnings and 30 informational diagnostics.
