# Dashboard scope and CSV exports

The dashboard lists accounts from the active build, including accounts without activity during the selected period. Choosing an account resets the currency to its first available currency in alphabetical order. Dates stay unchanged. All accounts still reports a single currency at a time.

A URL or API request with an explicit currency keeps that currency. If the build includes the currency but the chosen account has no activity in it, the dashboard explains the empty result. A currency absent from the entire build produces a validation error. Missing account IDs are included in All accounts and appear as empty transaction account cells.

## CSV columns

Read fields by header. Existing column names remain available. In transaction exports, `account` identifies the execution, even when no account filter was applied. Summary exports use `account` for the selected account. The following additional columns identify the report filters on each row. An empty filter cell means the filter was omitted.

| Column | Meaning |
| --- | --- |
| `filterAccount` | Selected account, independent of the row account |
| `filterSymbol`, `filterUnderlying` | Normalized symbol and underlying bucket key, including aliases such as BRK.B |
| `filterAssetClass`, `filterStrategyType` | Selected asset class and strategy type |
| `filterTag`, `filterSetup`, `filterMistake` | Selected tag, setup and mistake category |
| `scope` | Drill selection, with `closed` as the default |
| `outcome` | Selected result, such as win or loss |
| `groupBy`, `group` | Drill dimension and group key |
| `filterDate` | Single drill date within the report period |

## Repeating the analytics benchmark

Run `node --import tsx scripts/benchmark-analytics.ts` from the repository root with development dependencies installed. Compare runs on the same machine. The figures below are local median milliseconds from three calls after one warm-up on Node 22.21.0. Each cell shows the prior and revised timings.

| Executions | Full slices | Split slices | Daily series | Aggregate | Transaction CSV |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 23.93 → 0.42 | 73.96 → 22.10 | 32.04 → 5.83 | 89.48 → 26.58 | 100.89 → 14.70 |
| 5,000 | 379.99 → 0.88 | 627.46 → 50.74 | 369.97 → 11.72 | 1,403.31 → 98.61 | 1,420.97 → 68.86 |
| 10,000 | 1,407.81 → 3.80 | 1,947.96 → 106.37 | 1,039.54 → 24.95 | 3,427.92 → 219.62 | 4,237.73 → 134.38 |

Full slices select the only member per execution. Split slices select one of two equal members. The other measurements use strategy mode with one close per day and 500 underlying symbols. All fixtures are synthetic and in memory. The benchmark excludes SQLite, HTTP and rendering, and has no pass or fail threshold.

## Insights

Open **Dashboard → Insights** or request `GET /api/analytics/insights` with the dashboard filters and `expectedBuildId` from the matching analytics response. Refresh the dashboard if the build changes.

- **Expectancy** divides closed P&L by the number of closes with known P&L, including breakevens. **Reward / risk** divides the average win by the absolute average loss using unrounded totals. It requires both wins and losses and describes historical results.
- **Holding periods** count calendar days from opening to closing. Missing, invalid or reversed dates are excluded from durations. A dated close with missing P&L still contributes to duration and closed count.
- **Closing calendar** groups closes by date. Select a day to inspect its rows in Analysis. The signs show the known result, darker cells reach half the month's maximum absolute result, an asterisk marks incomplete coverage and a question mark indicates no known result.
- **Option premium income** groups signed short opening and buyback net cash by account, underlying and option side on execution dates. Open positions can contribute. Mixed and unknown trade actions are excluded. Do not add these flows to realized P&L. Assignment rows link to source evidence when available.
- **Wheel performance** requires lifecycle mode. Named campaigns take precedence. Automatic detection requires a short put assignment, linked shares and a later covered call within one lifecycle. Incomplete linkage can leave a sequence undetected. Open counts use current positions, while closed results use the selected period.
- **Saved review trends** count snapshots across builds with exactly matching currency, account, P&L basis, reporting unit and trade filters. An all-account view counts all-account reviews only. The end date of the report determines period membership and month, falling back to the UTC save date. Changed snapshots for one period count separately. Recurring categories appear after two matching reviews, ignoring case and repeated whitespace.

## Income

Open **Dashboard → Income** or request `GET /api/analytics/income` with optional `account`, `currency`, `from` and `to`. Other dashboard filters do not apply.

- Rows come from the Statement of Funds section of an Activity Flex report. Imports made before schema 12 need a **full rebuild**. Trade (BUY/SELL) rows and matched option settlements are already in your trades and are not repeated here.
- **Net income** is dividends, payments in lieu, withholding tax, interest and fees, with signs as reported. Deposits, withdrawals and unclassified rows are listed but never counted as income.
- Currencies are never added together or converted. The tab follows the dashboard currency, whose choices come from trading activity, so a currency that appears only in cash rows cannot be selected there; request the API without `currency` to see every currency.
- Ambiguous repeats, unreadable rows and base-currency restatements are left out of totals and counted under **Coverage**.
