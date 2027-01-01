# Dashboard scope and CSV exports

The dashboard lists accounts from the active build, including accounts without activity during the selected period. Choosing an account resets the currency to its first available currency in alphabetical order. Dates stay unchanged. All accounts still reports a single currency at a time.

A URL or API request with an explicit currency keeps that currency. If the build includes the currency but the chosen account has no activity in it, the dashboard explains the empty result. A currency absent from the entire build produces a validation error. Missing account IDs are included in All accounts and appear as empty transaction account cells.

## Weekly exception review

Open **Dashboard → Reports → Weekly exception review**. Choose any day in a Monday–Sunday week. The default uses the selected report week or the latest activity date. The panel uses the report account, currency and P&L basis. It evaluates strategies across all symbols, including when the main report uses lifecycles or narrower trade filters.

1. Choose **Preview week** to inspect the current build. Use **Status** and **Exception type** to narrow the queue. The filters affect display only.
2. Check missing trade notes, incomplete strategies, assignment links, upcoming and past expiries, pending connections and suggested spreads. A prior week with executions and no matching full-week review appears under **Missing review**. Open its link to review that week. A narrow symbol review does not clear a whole week.
3. Set optional rules or choose **Load previous playbook** to reuse the latest saved rules for this account selection and currency up to the chosen week. Preview again after editing.
4. Add weekly notes and choose **Save weekly snapshot**. History retains the assessed entries, results, rule version, queue and build. Reopening the report scope uses the current build. Expanding **Frozen weekly review** loads the original evidence. If another save or journal update invalidates the preview, preview again. Saving the same review again leaves one snapshot. Editing the notes creates a revision. Unsaved weekly notes stay separate by week, account, currency and basis while Reports remains mounted. Save before refreshing or leaving Reports.

**Queue timing.** The queue uses current records. Choosing an older week changes the entry cohort and missing-review cutoff. It does not rewind holdings. Expiry reminders cover seven days from each account’s latest trade in the selected currency. A trade date is only an activity reference. It cannot establish statement completeness. Check freshness before acting. Only review issues attributable to this scope appear here. The full Review page also contains issues with no identifiable trade.

**Comparison.** Stable item keys distinguish new and outstanding items from those that left the queue since the latest saved snapshot for the scope. This includes revisions saved in the same week. Spread and connection links open the specific suggestion from that build. Resolved means absent from the current queue. A regrouping or import exclusion can also remove an item. Suggested groupings remain optional and saving a snapshot never accepts them.

**Playbooks.** Entries are strategies opened in the selected week. Results show the latest known P&L for closed entries on the selected basis. Open or missing outcomes stay unavailable. A rule version identifies a normalized set of settings. Repeated failures compare rule names under the same version against the latest reviewed week before the selected week. Multiple saves in one week cannot establish recurrence.

| Rule | Evidence and result |
| --- | --- |
| Entry days to expiry | Check each option opening fill against its own expiry. Any leg outside the inclusive limits fails. Missing dates or no option legs yield unknown unless another leg already fails. |
| Allowed setups | Match the recorded setup against the comma-separated list, ignoring case and extra spaces. An absent setup is unknown. |
| Pre-entry thesis note | The journal checks the earliest effective nonempty note across the strategy and its merged legs. A missing note fails. Only a note dated before the opening day passes. Same-day and retrospective notes are unknown. The comparison uses the UTC note date and recorded trade day. It cannot verify the note's content or intent. |

## Calendars and diagonals

A two-leg option spread with distinct valid expiries, one underlying, the same right and multiplier and equal opposite quantities is a calendar when strikes match and a diagonal when they differ. Long or short describes the later-expiring leg. The strategy description shows both dates and the expiry field reads **Mixed**. Same-order groups and confirmed merges use the same classification.

For separate orders, the detector first matches same-expiry combinations. It then looks for pairs among remaining legs opened on the same date in the same account and currency. If execution timestamps prove one leg fully closed before the other opened, the detector skips that calendar or diagonal. A partial exit or tied timestamp alone cannot rule out overlap. An individual strategy appears at most once. Confirm the proposed grouping in **Review**. Each contract keeps its own expiry and closing evidence. Mixed expiries do not qualify for the credit vertical cohort or a single-expiry spread loss estimate.

## Account statements

**Dashboard → Reports → Account statements** lists [IBKR Change in NAV](https://www.ibkrguides.com/reportingreference/reportguide/changeinnav_fq.htm) periods newest first. It uses the selected account across all statement dates and currencies. Statement rows can share a CSV with trades. They appear as summary rows in the import preview and never create executions.

A synthetic CSV example follows. The example uses percentage points for the broker TWR field.

```csv
ClientAccountID,FromDate,ToDate,BaseCurrency,StartingValue,EndingValue,DepositsWithdrawals,MarkToMarket,Commissions,TWR
DEMO,20260901,20260930,EUR,1000,1150,100,55,-5,5%
```

Include the account, period start and end dates, and both NAV values. Provide the base currency when available. A missing statement currency stays unknown. The report never converts transaction currency or calculates a return from realized P&L. The optional TWR is the reported percentage with or without a trailing percent sign.

Unexplained change equals closing NAV minus opening NAV, net deposits and withdrawals, and the signed components shown under **Statement components**. The example has zero unexplained change. Missing net flows, unreadable components or a mix of mark-to-market and realized/unrealized modes leave the residual unavailable. Omitted or unrecognized columns can contribute to a residual. Inspect the source row before interpreting a difference.

Identical parsed rows are shown once. Intersecting dates for an account and model are flagged and never added together. Rows with mismatched column counts, invalid accounts, dates or balances are excluded from calculations. Expand the invalid row count to inspect the source records. Rebuild after changing imports or exclusions. No live access or broker credentials are needed.

## Historical enrichment and overlapping exports

The journal reconstructs positions and P&L from transactions. Continue using your usual Trades export. Add Conid to that section for future fills. No recurring Open Positions export is required.

For existing trades with missing Conids, use the following one-time procedure when the broker still offers the original period.

1. Keep the original files and journal. For each period, export Trades again with the same filters, order and fields plus Conid. A Trades-only file is sufficient. Avoid repeating cash and lot sections in partial exports.
2. In Imports, choose **Preview files**. Check one historical file at a time. For a pure metadata update, expect zero new executions and zero identity conflicts. The count of filled IDs includes other executions of the same unambiguous contract. A batch estimates each file against the already committed journal.
3. If the preview finds unexpected new trades or conflicts, check the account, dates, trade IDs and financial fields. An overlapping file with conflicting broker evidence can fail the rebuild. A missing ID never resolves a disagreement between two reported IDs.
4. Confirm the import. The full rebuild reads retained source records and decisions. Check quantities, cash, P&L and trade links in the import receipt and dashboard. The original CSVs stay intact.

The resolver matches by account and TradeID or an unambiguous IBExecID. For fills missing both identifiers, enrichment requires an exact ordered replay of the entire execution section with a unique original lacking Conids and broker-identified rows anchoring each account. Exact repeated cash and lot sections in that replay contribute once. Detected unanchored overlaps with differing contract IDs require review. Identical file uploads remain idempotent. A full rebuild after an import exclusion recalculates the available evidence.

If past exports are unavailable, leave missing IDs unknown. Existing trade history still works. An optional position statement can supply supporting contract evidence for current holdings. It cannot reconstruct a past portfolio.

### Backfill from a masked account

When a new export masks the last digits of an existing account with Xs, use **Imports → Preview files**. Verify the masked source, the destination account and the number of holdings. **Confirm positions only** imports the dated Open Positions summaries. Even a direct upload pauses for this check. The CSV and its original row numbers remain available for audit.

The destination must have the same length and visible prefix. One account must match by broker execution or trade ID, and the entire ordered trade section must match a retained export from that account. The comparison ignores only the account and external execution ID (`ExtExecID`) columns. Partial periods, multiple candidate accounts, missing broker evidence and invalid summaries block the backfill. The server checks again on commit.

This mapping is specific to one file. It never changes ledger accounts, adds trades or cash, or supplies contract IDs to the ledger. Repeating the identical file adds nothing. To withdraw a backfill, exclude that import and rebuild. No daily uploads are needed.

## IBKR position reconciliation

This optional check is useful if the journal and broker appear to disagree. Compare the same account and cutoff. For example, a journal showing two short contracts and a statement showing one might indicate a missing buyback. A buyback after the statement date would also explain that difference. Report dates matter even when two files are downloaded together.

In **Imports**, preview a Flex CSV. The preview shows whether it detected any Open Positions or Change in NAV rows. A section header on its own supplies no balances. For a comparison, include a complete account-level [Open Positions summary](https://ibkrguides.com/reportingreference/reportguide/open%20positionsfq.htm) for the same cutoff as the journal. For example, a synthetic statement could contain these rows.

```csv
ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity,LevelOfDetail
SIM-S,20260930,USD,STK,ABC,123,100,SUMMARY
SIM-S,20260930,USD,OPT,TEST 100P,771001,-1,SUMMARY
```

Use signed quantities. The importer also accepts `Position` for `Quantity`. Include Conid on trades and holdings whenever possible. If either side lacks it, stocks require an exact symbol match. Options require matching symbol, underlying symbol, expiry, strike, put/call and multiplier. A seven-column statement with a Conid can also identify an exact OCC symbol when the ledger supplies one complete, consistent contract. Statement-based ID inference requires a unique ID, agreement on quantity and unambiguous openings since the last flat trading day. Earlier closed round trips keep their own evidence. The inference is recalculated at rebuild and can expire after later trades. Statement quantities never become journal fills. Conflicting Conids stay separate. For other asset classes both sides need Conid. Model-level rows, lots, malformed amounts and ambiguous contract identities require review.

After committing, run a full rebuild. Open **Dashboard → Open Positions → IBKR position reconciliation**. Choose a statement by date, account, currency and import. Only the dashboard account filter carries over. Each comparison covers one currency present in that statement. A missing section or currency cannot establish zero positions. The comparison uses current net quantities. Later journal trades in the account block comparison with older statements. A last trade date alone cannot establish complete history.

- **Matched** and **Quantity mismatch** compare one journal contract with one statement row. Difference equals journal quantity minus IBKR quantity.
- **Journal only** and **Statement only** identify one-sided evidence. A dash means no comparable value. Check missing exports, exclusions and contract identifiers first.
- **Ambiguous** includes repeated rows and multiple possible matches. No quantities are added across snapshots.
- Use **Show differences only**, then follow the source row and trade links. Check excluded rows and unresolved quantities before drawing conclusions. The comparison makes no changes to holdings.

### Historical position values

Expand **Historical position values** inside reconciliation. The history covers the selected account and currency, with a separate row for each report date and import. Older valuations remain available after later trades. Select a statement to inspect each holding and its original CSV row.

The optional Flex fields `MarkPrice`, `PositionValue` and `FifoPnlUnrealized` supply broker marks, signed market value and FIFO unrealized P&L. Net value adds signed amounts. Gross exposure adds absolute values. Both exclude cash and only cover the exported holdings. Duplicate contracts or damaged summaries prevent totals for affected statements. A missing value prevents its corresponding total. No daily update is required. The journal never carries marks forward or invents prices between exports.

## Performance attribution

Open **Dashboard → Insights → Performance attribution**. Choose a dimension and select a close count to see the underlying strategies or lifecycles. The selected unit, close-date range, account, currency, P&L basis and trade filters carry through. Each closed unit appears once per dimension except in the overlapping recurring mistake groups. Sum the known results within one view to reconcile with the dashboard. Missing P&L stays outside the average and win rate.

| View | How to read it |
| --- | --- |
| Underlying and strategy type | A multi-underlying unit stays together. Lifecycles use their opening strategy type. |
| Entry DTE | Each opening option fill uses its own expiry. Multiple bands, unknown dates and units without option entries stay separate. |
| Holding period | Days between opening and close. Both day-based views use same day, 1–7, 8–30, 31–90 and 91+ calendar days. |
| Setup | Compare net totals for setups with at least two known outcomes. The ranking requires two qualifying setups. A lifecycle with several setups counts once in Multiple setups. |
| Assignment and roll | Groups use assigned fills and participation on either side of a recorded roll. The results describe the whole closed unit. They cannot establish how a different decision would have performed. |
| Roll participation | Compare outcomes for units with and without recorded rolls. A linked component qualifies its lifecycle. |
| Recurring mistakes | Each mistake tag must occur on two or more closed units. Several tags can describe one trade, so these totals can overlap. |
| Closing month | The full outcome falls in the month the unit closed. |

The premium summary reuses the [seller premium calculations](#seller-returns-and-coverage). It covers eligible completed components, which can have different dates and counts from closed lifecycles. Adding it to net P&L would double count cash flows.

### Execution quality and holding efficiency

In Performance attribution, expand **Execution quality and holding efficiency**. Commissions and taxes retain their signs and show the number of contributing fills. A trade closed in the period includes charges on its earlier opening fills. Shared charges are prorated by absolute allocated quantity. Net cost negates the combined signed amounts only when both fields cover every fill. Charges are never deducted again.

P&L per holding day divides known overnight results by the sum of their calendar days held. Same-day trades have a separate count. The seller table compares retained cash divided by opening credit for early buybacks, expiry-day buybacks, actual expirations and other outcomes. A final buyback uses its last closing date. Credit verticals stay separate. These comparisons describe observed trades and cannot measure the result of a hypothetical alternative exit.

## Portfolio exposure

Go to **Dashboard → Open Positions**. The expiry and risk board shows per-contract breakevens, outstanding opening cash and weekly totals. The portfolio panel reuses those quantities and opening amounts. It covers every holding in the selected account and currency, even when a symbol, asset class or underlying filter narrows the contracts table. The API returns one exposure summary per option currency in `GET /api/positions/board`.

The board groups quantities by account, currency and contract before measuring exposure. It keeps past-expiry positions until a closing event is imported. Check the coverage warnings before interpreting estimates. Missing imports, unidentified contract adjustments and unresolved holdings can change the result. Live market values, broker margin and available cash are outside this report.

- **Concentration** divides each underlying's or week's gross short-put obligation by the total for that currency. Weeks begin Monday. The contract count sums absolute net quantities. Short premium is opening net cash attributable to remaining shorts. Missing strikes or multipliers can leave obligations and percentages unavailable.
- **Assignment simulator** uses the same open `OPT` contracts as the portfolio totals. It starts with every short put selected, including spread legs. Clear an underlying to exclude its puts. Each selected contract adds its multiplier in shares and requires strike times multiplier in cash, before any offsetting exercise. Entry per new share subtracts the corresponding opening premium from the cash requirement. The largest position is measured by share count across the selected accounts. Verify physical settlement, deliverables and adjustments with the broker. Cash-settled contracts do not deliver shares. See [OIC on assignment](https://www.optionseducation.org/referencelibrary/faq/options-assignment).
- **Call coverage** compares shares held with short calls across all expirations in the same account, currency and underlying. Calls in qualifying matched spreads are excluded. The total strike value requires full share coverage. If a short option has no known put or call designation, assignment cash and call coverage for that account, currency and underlying are unavailable. Unrecognized hedges may produce a warning and reserved shares may be unavailable. See the OIC guides to [covered calls](https://www.optionseducation.org/strategies/all-strategies/covered-call-buy-write) and [uncovered calls](https://www.optionseducation.org/strategies/all-strategies/naked-call-uncovered-call-short-call).
- **Defined risk** uses the remaining legs within each strategy. For matching [bull puts](https://www.optionseducation.org/strategies/all-strategies/bull-put-spread-credit-put-spread), [bear calls](https://www.optionseducation.org/strategies/all-strategies/bear-call-spread-credit-call-spread) and [iron condors](https://www.optionseducation.org/strategies/all-strategies/short-condor), the estimate is strike width times contracts times multiplier less opening net credit. Condors use the wider wing. Standalone long options and matched [bull call](https://www.optionseducation.org/strategies/all-strategies/bull-call-spread-debit-call-spread) and [bear put](https://www.optionseducation.org/strategies/all-strategies/bear-put-spread) debit spreads use remaining opening debit. Opposing contributions to one contract, incomplete legs or inconsistent terms can prevent an estimate. Estimates assume intact legs through expiration. A spread's short put can also contribute to the gross assignment figure. Adding those two numbers would double count exposure.
- **Warnings** are optional. Underlying and expiry limits accept percentages from 0 to 100. The cash budget uses the selected currency. Warnings trigger above the limit. The full book drives warnings even when the simulator models a subset. Limits are stored in browser session storage per account selection and currency. Clearing a field disables that warning. Simulation choices never write to the journal.

## Compare performance

Open **Dashboard → Analysis → Compare**. Choose strategy type or underlying. In lifecycle mode the strategy type comes from the opening strategy. In strategy mode each closed component is counted separately. Both columns share the dashboard's account, currency, period, P&L basis and trade filters. Select a column heading or group name to inspect its closes.

The initial comparison uses the highest net P&L group and all closes. **Minimum known results** hides groups with fewer priced closes than the threshold. **All closes** still includes every group in the dashboard scope, including the group being compared. Ranking uses unrounded numeric results, highest first. Groups without a numeric value appear last.

- P&L per close and win rate include breakevens and exclude missing results. Coverage shows the number of known results out of all closes.
- Profit factor divides gross gains by absolute gross losses. A group with wins and no losses shows **No losses**. With neither wins nor losses it shows **Unavailable**.
- Maximum drawdown is the largest decline from a peak in each group's cumulative daily closed P&L, starting from zero. Closes on the same day are combined before measuring the decline.
- Differences subtract the right column from the left. Win rate differences use percentage points. A dash means at least one value is unavailable or nonnumeric.

The comparison URL preserves the group choices, ranking and minimum. The summary CSV includes the metrics for every strategy type and underlying in the dashboard scope, including groups hidden by the minimum.

## Option premiums

Open **Dashboard → Analysis → Option premiums**. The report uses the current dashboard filters. The API accepts the same filters at `GET /api/analytics/premiums` with the matching analytics response's `expectedBuildId`.

For example, sell an option for 119 net in January and buy it back for 41 in February. January shows +119 in cash flow. February shows −41 in cash flow and 78 retained on 119 of opening credit. A roll adds the new sale on its execution date. The new position contributes to retention when it closes.

- **Cash flow** adds signed net cash from sales to open and purchases to close. Commissions are shown with coverage and already included in net cash. Long legs, settlement cash and mixed or unknown trade actions are excluded from these flows.
- **Calendar** starts on the latest activity month. A and E mark assignment and expiration fills. Expand daily amounts for exact figures or select a day for all option transactions, including any long legs. The calendar can include days with a close or assignment and zero short trade cash.
- **Retention** uses the final close date of eligible short puts, short calls and credit verticals. It divides pooled opening and closing net cash by pooled opening credit. Credit verticals include the cost of protection and both closing legs. Calls with confirmed share coverage are counted once as covered calls. In strategy mode every contract must have confirmed coverage across the linked lifecycles. Other short calls lack confirmed coverage under the [seller rules](#seller-returns-and-coverage). Assigned options exclude subsequent stock results.
- **Closed P&L** uses the chosen broker or reconstructed basis for the same eligible components. The known count identifies partial totals. Only months with fully priced closes count toward profitable, losing and breakeven months. A positive cash month can still have a realized loss.
- **History** uses the dashboard month range, including partial months. Months without recorded activity count as zero cash. Trailing 3-, 6- and 12-month averages appear when that many calendar months are in scope. Year totals cover only the selected part of each year. Gaps in imports can affect these figures.
- **Open premiums** shows the current build across all dates. Each remaining short contract carries its proportional share of average opening net cash. Groups use the Monday of the expiration week, underlying and strategy type. These figures exclude long protection and do not estimate market value or profit.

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
- Currencies are never added together or converted. Income offers both trading and cash accounts. Its currency list includes currencies that appear only in Statement of Funds rows for the selected account. The URL preserves the selection on reload. Switching to a trading tab clears cash-only selections. Request the income API without `currency` to see every currency separately.
- Ambiguous repeats, unreadable rows and base-currency restatements are left out of totals and counted under **Coverage**.

## Seller returns and coverage

**Dashboard → Insights → Selling options** keeps single-leg statistics separate from two additional groups. Select a count in an outcome, weekday or days-to-expiry table to open the contributing strategies. Links carry the build ID. Performance summary CSV includes seller measures in the `seller` section.

- **Credit verticals** require two option contracts on the same underlying, expiry, right and multiplier, equal and opposite opening quantities, a positive net credit and both legs fully closed. A bull put has the higher strike sold. A bear call has the lower strike sold. The last closing fill determines the period. In lifecycle mode, all slices must be in scope to count a complete spread.
- **Return on risk** divides eligible realized results by the sum of strike widths × multipliers × contracts less opening net credits. The width conventions follow the Options Industry Council guides for [bull puts](https://www.optionseducation.org/strategies/all-strategies/bull-put-spread-credit-put-spread) and [bear calls](https://www.optionseducation.org/strategies/all-strategies/bear-call-spread-credit-call-spread). A spread can have a known result but no risk estimate. When the opening credit equals or exceeds the strike width times multiplier and contracts, the result still contributes to closed trades and retention. It is excluded from return on risk. The calculation requires evidence of protection throughout, including ordered fills or matching order IDs for simultaneous fills. Successive paired partial fills qualify when protection covers the outstanding short quantity at every step. Assignments and exercises are excluded from risk estimates. Contract adjustments that the import does not identify cannot be screened out.
- **Covered calls** require a linked lifecycle and sufficient shares purchased before the call opened. A pending connection does not establish coverage. Same-day purchases, intervening sales, additional purchases while the call is open and overlapping short calls are excluded conservatively. Two calls can use the same shares on the same day when timestamps establish that the first closed before the next opened. Capital is the proportion of opening stock cash corresponding to the shares required by the call. The numerator uses option results only. These calls may also appear in single-leg totals. Repeat calls can reuse shares, so the denominator measures capital per trade.
- **Coverage** counts results on the selected basis. The return uses only entries with both a known result and a capital estimate. Opening credit and total known P&L cover the whole group. Cash uses the source signs and fees are never deducted twice. The figures describe historical journal activity and do not estimate live margin.

## Grouping preview and roll history

After rebuilding, check **Review → Spread suggestions**. Separate orders can qualify as ratios, split-strike backspreads, regular or broken-wing butterflies, condors and jade lizards. These additional shapes require synchronized opening fills with a comparable clock. Ordinary spreads and iron combinations retain same-day matching. A fully exited leg cannot pair with a later opening. The card shows common opening and closing timestamps when supported. Check the contracts before combining. Coincident timestamps alone cannot prove intent. Large groups may skip combinations beyond the search limit.

The spread preview applies the proposed grouping to a private copy of the active ledger and runs the same projection rebuild as confirmation. It compares all dates in strategy mode separately for each affected account and currency. It lists changed closing months because combining legs can change the closing date and the number of recognized trades. A result can move out of closed performance while one leg remains open. Review missing amounts alongside each total.

The preview leaves the active build and decision history intact. Saving checks the build ID and decision sequence. If a batch is interrupted, check revision history and rebuild before retrying. An already saved correction can survive an interruption.

Roll timelines recover original steps from the build's ledger, retained identities and decision sequence before presentation merges. The roll graph keeps the original IDs for pricing. Navigation uses the current combined owner. A strategy can display multiple chains. The summary counts each chain once and excludes its displayed owner from unrolled trades. Reconstructing the original steps can make roll views slower on large merged journals.
