# TradeLedger feature research and roadmap

1 January 2027 · main at `3b87160` · single-user, local-first IBKR journal

## Decision

Give users control over **which trades get grouped and how grouping changes their results**. Follow with a way to compare journal holdings against an independent IBKR statement. Keep both workflows usable offline, with source evidence and explicit approval for corrections.

I prioritized observed frequency, consequences of a wrong interpretation, and whether existing imports can support a trustworthy result. This assumes options-heavy use like the supplied exports. If the primary job is month-end accounting, bring position reconciliation forward. No user interviews, usage telemetry or measured suggestion accuracy were available.

## What the sample showed

I ran the [benchmark's Fastify harness](../../scripts/benchmark-large.ts) against a fresh temporary SQLite journal, replacing synthetic data with the three annual CSVs in chronological order. I used America/New_York for preview, committed each file, ran one full build and made no manual decisions. I excluded the settlement example and code dictionary. The following counts are aggregate results and contain no account identifiers or monetary values.

| Observation | Evidence and interpretation |
| --- | --- |
| 3,888 transactions, 1,866 strategies, 1,782 lifecycles | Transactions, journal and lifecycle API totals. A change in grouping can change the reporting unit even when underlying fills stay identical. |
| 3,760 of 3,888 trade-section rows were options (96.7%) | Raw asset-class counts across annual files. The remainder comprised 120 stock and 8 futures rows. This supports an options-first priority for this sample. |
| 435 spread candidates, 59 pending call attachments, 1 P&L reconciliation | All five pages of the unfiltered review endpoint. These are records before UI grouping. [Review already separates suggestions](../../src/web/review/ReviewPage.tsx). The 435 are optional and their correctness is unknown. |
| 1,046 distinct strategy IDs in spread suggestions | 56% of strategies appear in a proposed combination. The [detector](../../src/server/strategies/spread-suggestions.ts#L247) prioritizes timing, leg count and width and selects disjoint combinations. Proximity cannot establish intent. |
| 1,026 of 1,037 seller candidates included, 11 multi-leg exclusions | All dates, USD, broker basis, both strategy and lifecycle modes. This is coverage **before** any proposed combinations. It cannot predict the loss of coverage after merging. |
| 53 assignment records and zero Wheel rows | Lifecycle Insights, same scope. [Wheel detection](../analytics.md#insights) requires specific linkage. There is no evidence all assignments should form Wheels. |
| 60 position board rows | Queried with asOf set to 2025-12-31. This changes expiry timing against the active build. It does not reconstruct historical holdings. |
| Zero corporate-action data rows | All three annual exports contain a header. A populated, redacted fixture is still needed. |

Reproduce by reading totals from GET /api/transactions, /api/journal and /api/lifecycles?page=1. Page /api/review?pageSize=100 until total is reached, count by code and union candidateMetadata.strategyIds. Call /api/analytics/insights with currency=USD, basis=broker, unit=strategy then lifecycle and expectedBuildId from transactions. Inspect options.seller.coverage, options.assignments and options.wheels. Query /api/positions/board?asOf=2025-12-31. Use a fresh journal to avoid retained decisions.

## Research that changes the roadmap

- [TraderSync's options journal](https://tradersync.com/trading-journal/options/) documents leg-level tracking and linked rolls. [OptionStrat's saved trade revisions](https://optionstrat.com/blog/saved-trade-improvements) show a way to follow adjustments over time. TradeLedger can add value by explaining how a revision affects historical analytics, with every result traceable to an import.
- [TradeZella's progress rules](https://help.tradezella.com/en/articles/10371695-understanding-and-using-progress-tracker-rules) combine automatic and manual checks across trading stages. A local journal can evaluate observable rules from executions and ask for context only where needed.
- [IBKR Open Positions Flex](https://ibkrguides.com/reportingreference/reportguide/open%20positionsfq.htm) supplies report date, contract ID, quantity, multiplier, mark and FIFO unrealized P&L. This makes end-of-statement comparison feasible without a streaming feed. The annual samples lack this section and their trade headers lack Conid.
- [IBKR Change in NAV Flex](https://www.ibkrguides.com/reportingreference/reportguide/changeinnav_fq.htm) includes starting and ending values, flows and TWR. Use broker period figures directly for account performance. Keep [closed-trade analytics](../analytics.md) separate.

These are documented capabilities. I did not benchmark competing products or verify live IBKR responses.

## Ranked delivery plan

Effort is relative. Small changes stay within an existing workflow, medium changes cross UI and API boundaries, and large changes require new persisted evidence or reconstruction logic.

### 1. Selective spread review with an impact preview · medium, then large

**User question** — Which of these proposed spreads do I recognize, and what will change if I accept them?

[Today](../../src/web/review/SpreadSuggestions.tsx#L195) the UI offers individual and all-suggestion actions. [The client](../../src/web/review/spread-api.ts#L194) loads pages of 100 and displays ten suggestions per page, or 44 pages here. [Metadata checks](../../src/web/review/spread-merge-plan.ts) read decision history by leg. Checking all 1,046 legs individually can be expensive.

1. Add account, currency, underlying, date and shape filters with server-side totals. Allow explicit selection across pages, keep a visible selected count and separate hidden selections. Show opening time span, missing timestamps and links to fills. Avoid uncalibrated confidence scores.
2. Batch-load notes, tags, stops and roll links for selected IDs. Flag conflicting stops and disappearing links. Show the exact survivor and retained metadata. Support withdrawal of a dismissal through a superseding decision ([#55](https://github.com/skywills/trade-ledger/issues/55)). Keep dismissal undo distinct from reversing a merge.
3. Preview selected decisions in isolation using the existing proposal preview pattern. Show before/after strategy counts, seller coverage, missing P&L, and changes to period attribution with fixed account, currency, period and basis. Block confirmation if the build or decision watermark changed. Preserve partial-success receipts and retry only outstanding decisions.
4. Test a mixed batch with two accounts, one conflicting stop, one linked roll and a rebuild between pages. Only approved IDs should change. Opening the preview must leave the active build untouched. Each previewed change must match the resulting build under identical inputs.

**Measure** time and requests to review 20 chosen candidates, abandoned batches and reversals. Establish a baseline with the sample before optimizing. Do not optimize for acceptance rate.

### 2. Position reconciliation and statement coverage · large, highest new capability

**User question** — Do my recorded holdings agree with IBKR at this statement date?

Start with a Flex configuration check in Imports. Identify available sections, missing identity fields and supported features. Distinguish absent sections, header-only sections and populated sections. Explain how to include Conid on both Trades and Open Positions. Add a redacted fixture with one summary row and supporting lots before implementing the parser.

- Extend [headers](../../src/server/imports/headers.ts) and [classification](../../src/server/imports/classification.ts) with dedicated position evidence before generic execution and summary rules. Retain statement scope, source rows, detail level, report date and import identity. Never sum lots and summaries together.
- Initially compare only a complete statement with a matching build cutoff. Reject later executions, uncertain coverage or incompatible dates for that comparison. [Position board asOf](../../src/server/analytics/position-board.ts#L249) alone cannot do this. Add historical replay later.
- Match account, currency and contract ID. Require unambiguous instrument mappings where IDs are missing. Show matched, quantity difference, broker only, journal only and insufficient evidence. Missing broker rows imply absence only within a confirmed complete scope.
- Open each difference alongside its source rows, relevant fills and possible missing imports. Keep marks and unrealized amounts dated, with their reported currency. Never auto-create balancing fills.
- Test duplicate reports, revised reports, partial exports, currency collisions, same symbol in two accounts, adjusted contracts, and an expired option lacking a close. Verify backup, restore and rebuild preserve evidence.

**Measure** comparable holdings divided by eligible holdings, unexplained differences and time to locate the supporting row. Keep unknowns visible.

### 3. Adjustment history and spread-aware results · large

**User question** — Across a roll, assignment and eventual exit, what happened to the original position?

Preserve leg identities and roll events when strategies merge ([#56](https://github.com/skywills/trade-ledger/issues/56), [#60](https://github.com/skywills/trade-ledger/issues/60)). Render a chronological view of original fills, subsequent decisions, partial exits, share transfers and outstanding quantity. Show why an assignment lacks a linked share lot or covered call, with a link to existing connection review. Keep Wheel membership explicit.

Extend [seller analytics](../../src/server/analytics/option-seller.ts#L146) in separate cohorts ([#57](https://github.com/skywills/trade-ledger/issues/57)). Start with fully closed, equal-quantity, same-expiry credit verticals with known multipliers. Show opening credit, realized outcome and coverage. Defer risk-normalized results for adjusted, unmatched or temporarily uncovered legs. Separate option-only covered-call income from whole-position results. Never add premium cash to P&L a second time.

**Acceptance** — Replay a partial close, roll, merge and assignment. Each allocation contributes once. All-date broker totals reconcile at identical coverage. Explain any period movement. Compare seller eligibility before and after a reviewed batch using the same sample.

### 4. Weekly exception review and playbooks · medium

**User question** — Which decisions departed from my plan, and which exceptions keep recurring?

Turn the existing [import digest](../../src/server/analytics/digest.ts) into a persistent weekly view of new, unresolved and resolved items. Link each item to its source. Offer saved filters for approaching expiries, expired holdings awaiting evidence, unmatched assignments and missing reviews. Scope reminders to the statement freshness date and flag stale data.

Reuse setup tags and saved reviews for versioned checklists. Begin with entry days-to-expiry, allowed setup and required thesis. Record pass, fail or unknown with evidence. A retrospective note cannot prove a pre-entry plan. Freeze the rule version and assessed population in each review. Show sample sizes, missing outcomes and repeat exceptions. Avoid claims about causation. An optional Agent can draft the narrative from those records.

**Acceptance** — Reopening a prior review after rule edits preserves its original results. Missing timestamps stay unknown. Re-importing identical data creates no duplicate tasks.

### 5. Account performance statement · medium after statement ingestion

Show opening NAV, closing NAV, deposits and withdrawals, broker TWR and the residual between reported change and explained components. Keep account base currency distinct from transaction currencies. Display overlapping periods separately and reject ambiguous aggregation. Add statement-date history only where the inputs support it. A realized P&L chart cannot stand in for an equity curve.

## Existing backlog and sequence

| When | Work |
| --- | --- |
| Before expanding bulk changes | Complete [independent review #52](https://github.com/skywills/trade-ledger/issues/52) and [verification #53](https://github.com/skywills/trade-ledger/issues/53). Verify real Flex preview and Agent approval separately from offline tests. |
| Small parallel fixes | Expose cash-only currencies in Income [#58](https://github.com/skywills/trade-ledger/issues/58). Collapse past weeks and paginate holdings [#59](https://github.com/skywills/trade-ledger/issues/59). |
| First release | Ship selective review, evidence and dismissal undo. Start collecting redacted position fixtures. |
| Next release | Add merge-safe history and preview parity, then extend seller cohorts. Pilot read-only position reconciliation independently when fixtures are ready. |
| Later | Add playbooks and NAV reporting. Expand [calendars and diagonals #54](https://github.com/skywills/trade-ledger/issues/54) only after mixed-expiry classification has replay tests. Gate [corporate actions #35](https://github.com/skywills/trade-ledger/issues/35) on populated [IBKR action evidence](https://ibkrguides.com/reportingreference/reportguide/corporate%20actionsfq.htm). |

Defer live Greeks, intraday replay and automatic corrections. The inspected exports cannot establish intraday price paths or user intent. The strongest immediately testable improvement is a review session that lets a user inspect, approve and verify a subset of suggested combinations.

## Verification boundary

Vitest passed 1,911 tests across 197 files with loopback available. The first sandboxed run blocked local test servers. I exercised the import, build and read APIs in a temporary journal. I did not run browser tests, use live credentials, change the user's journal, or validate the suggested combinations against trading intent. This report proposes features and changes no application behavior.
