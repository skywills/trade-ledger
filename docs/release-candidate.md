# TradeLedger release candidate

This candidate covers the journal changes since `f376122`. The package remains private at version 0.1.0. Identify the candidate by the Git revision in the source archive name. No new API credentials or model connections are required.

## Changes

- Backups verify source evidence. Offline recovery checks the data directory lock and uses staged restoration. CLI backups publish only after completion.
- Analytics retain account and currency filters. Dashboard → Insights adds historical outcomes, holding periods, a daily closing calendar, option cash, assignments, Wheel campaigns and review trends.
- Compare retained builds from Maintenance. Save scoped reports in Dashboard → Reports. An identical retry returns the saved snapshot. Unsaved drafts persist during a trip to Agent but disappear on reload.
- Lifecycles and review issues have separate paging. Connection review keeps related fills together and shows ten groups at a time. Earlier clients can still retrieve the unpaged lifecycle projection.
- Review → Journal quality groups P&L differences by allocation evidence and links each owner. For unsplit option closing trades, the closing-row calculation displays net cash plus signed basis minus reported FIFO P&L. This is an arithmetic comparison, not a correction to the ledger.
- Agent retries preserve pending messages and model checks use the active revision.

## Upgrade and rollback

1. Before upgrading, record the active build ID, import count and decision watermark. Create, download and verify a backup using the current release. Retain the corresponding application image or source.
2. Stop the prior process before opening the data directory. Follow the [setup instructions](../README.md) with Node 22.19 or later or the supplied Dockerfile. Startup applies schema 10 for saved reviews and schema 11 for the optional, off-by-default IBKR Flex fetch, and schema 12 for the Statement of Funds cash ledger (run a full rebuild afterwards to backfill it).
3. Check `/health/ready`, the active build, imports and decision history. Inspect the dashboard and open the second lifecycle page if available. Confirm that previously saved reports and source links open. A changed algorithm can mark a build stale. Rebuild and compare retained results before relying on updated totals.
4. For rollback, stop the new process. Preserve its data separately. Restore the pre-upgrade backup with the corresponding older release into a separate directory. Check readiness, the active build and the watermark before switching back. Post-backup changes will be absent. Reconfigure credentials separately. See [backup and restore](../README.md#backup-and-restore).

## Known limitations

In masked annual exports the two raw P&L warnings correspond to one option trade across two annual periods. Each execution's cash agrees with proceeds plus commission and taxes and with the matching statement entry by account, currency and order ID. The signed opening and closing cost bases offset to within one cent. The closing row's net cash plus signed basis differs from its reported FIFO result by more than one cent. The exports establish the discrepancy but do not identify a broker adjustment that explains it. Neither amount was replaced. The original warnings and both owner links remain available.

Large connection queues still transfer pending plans and read the lifecycle projection. Uncertain timestamps use conservative ordering. Reported performance tests use synthetic journals and omit browser rendering and network transfer. See [benchmark conditions](large-benchmark.md) and [migration and sample evidence](reviews/2026-12-29-stabilization-pr.md).

## Local verification

- All 1,364 Vitest tests passed in 140 files. Whole-source coverage reached 82.98% of lines and 69.52% of branches. CI enforces the 80% line threshold.
- All 145 Chromium tests passed. TypeScript and Biome completed with three existing CSS warnings and 30 informational diagnostics.
- The compiled application passed migration, health and shutdown checks. Docker passed non-root startup, persistence, backup verification, restore and rebuilt totals.
- The 5,000-execution benchmark passed and returned 14,845 bytes for the first lifecycle page. The separate 10,000-issue test passed the payload and database query checks. These checks ran locally. Remote CI results are not included.
