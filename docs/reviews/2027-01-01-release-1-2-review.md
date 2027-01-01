# Release 1 and 2 review

Reviewed the working tree against `3b87160`. The findings below describe the original Release 1 and 2 behavior.

## Release 2.1 follow-up

All five findings have fixes and regression coverage. A carried note and its merge now share one transaction. Pending grouping changes block preview until a rebuild. Lifecycle roll history uses the original allocations, and seller analytics check paired partial fills and the timing of successive covered calls.

The full unit and integration suite passed (1,920 tests), along with 17 targeted Chromium tests. Replaying the three annual exports in temporary journals confirmed preview parity for all 435 suggestions. A pending merge blocked a second preview. A refused merge left the decision count unchanged, and replaying a successful request saved no duplicates.

## Reproduced with the annual exports

1. **High — a refused merge can still change a journal note.** [Merge planning](../../src/web/review/spread-merge-plan.ts#L165) sends a carried note before the merge. [The save loop](../../src/web/review/spread-api.ts#L288) counts completed groups and rebuilds only if at least one completes. I submitted a note and merge for one spread, inserting an unrelated decision between the two requests. The merge returned `STALE_INPUT`, the receipt reported zero applied, and the survivor's metadata contained the carried note. No rebuild ran. Save each suggestion's note and merge in one transaction with one revision check. Test rollback on rejection and retry after a lost response. Keep previously completed suggestions intact.

2. **High — the preview can include another pending merge.** [Metadata](../../src/server/http/routes-review.ts#L140) uses the latest decision sequence. [Preview](../../src/server/review/spread-preview.ts#L95) checks that sequence but compares the active projection with a rebuilt copy that incorporates all pending decisions. With a clean build, one two-leg merge took the preview from 1,866 to 1,865 strategies. After saving a different two-leg merge without rebuilding, the same selection took it from 1,866 to 1,864. Require a current projection before previewing or rebuild the baseline separately and disclose pending changes. Test both a pending merge and a metadata-only edit.

## Static review findings

3. **Medium — roll history can appear on an unrelated lifecycle.** [Lifecycle projection](../../src/server/lifecycles/project.ts#L1024) assigns the surviving strategy ID to each affected lifecycle. [Roll lookup](../../src/server/analytics/roll-chains.ts#L404) checks that ID alone. Merge one step of a roll with an independent leg and check the independent leg's lifecycle. Match the original step allocations to lifecycle members by execution and role. Keep the combined history on the strategy page.

4. **Medium — paired partial fills can lose the return-on-risk estimate.** [Vertical protection](../../src/server/analytics/option-seller.ts#L329) compares every long opening with every short opening. Two protected one-lot pairs filled a minute apart fail because the second long follows the first short. Track running quantities across reliably ordered fills, grouping simultaneous paired fills. Test a protected sequence and a sequence with temporary uncovered exposure.

5. **Medium — sequential covered calls can be excluded as overlapping.** [Covered-call eligibility](../../src/server/analytics/option-seller.ts#L430) compares dates only. With sufficient linked shares already held, buying back one call at 10 a.m. and selling the next at 11 a.m. on the same date can exclude both. Use reliable timestamps to resolve same-day boundaries and retain conservative handling when order is unknown.

## Verification and Flex coverage

I imported the three annual CSVs into disposable journals using America/New_York. Previewing all 435 suggestions left the active build ID and decision count unchanged. After applying them in the test journal, the rebuild matched the preview for strategy count (1,866 to 1,255), closed counts, missing results and P&L on both bases, eligible singles (500) and credit verticals (257). This tests consistency. It does not establish that every proposed grouping reflects the trader's intent.

| Sample | Funds rows | Trade rows | Corporate Actions | Open Positions |
| --- | ---: | ---: | --- | --- |
| 2023.csv | 34 | 31 | Header only | Absent |
| 2024.csv | 1,653 | 1,727 | Header only | Absent |
| 2025.csv | 2,038 | 2,130 | Header only | Absent |
| trade-with-settlment.csv | 201 | 209 | Absent | Absent |

`code-definition.csv` is a reference file. The separate settlement sample is excluded from annual totals. All 3,888 annual trade rows include ClosePrice, MtmPnl and FifoPnlRealized. The annual Trades headers omit Conid. The Corporate Actions headers contain Conid but have no data rows.

The current files support local import, reconstruction, spread review and a future report coverage check. No credentials are needed. A holding carried through a period without a trade can have no trade row in that period. To compare reconstructed holdings with IBKR independently, use a complete [Open Positions](https://ibkrguides.com/reportingreference/reportguide/open%20positionsfq.htm) summary for the same account and cutoff. Include report date, currency, instrument identity and quantity. Conid on both sections helps match contracts. Mark price, position value and FIFO unrealized P&L are useful for dated valuations. A redacted example will suffice for parser development. Live Flex retrieval is a separate integration test.
