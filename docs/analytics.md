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
