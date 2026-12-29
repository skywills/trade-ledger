# Large journal API benchmark

Run these commands sequentially from the project root with the development dependencies installed. Each invocation creates a temporary SQLite journal, generates a synthetic Flex CSV and removes its journal on normal exit or a caught error. The script ignores the environment's `DATA_DIR`. Allow extra disk and memory for SQLite, native buffers and response bodies in addition to the V8 heap.

```sh
node --max-old-space-size=3584 --import tsx scripts/benchmark-large.ts 50000 1
node --max-old-space-size=3584 --import tsx scripts/benchmark-large.ts 100000 1
node --max-old-space-size=3584 --import tsx scripts/benchmark-large.ts 50000 19
node --max-old-space-size=3584 --import tsx scripts/benchmark-large.ts 100000 19
```

The first argument counts executions. The second sets the opening fills per round trip (default 19). Each opening order buys one share per fill at $100. One sell at $101 closes the order later that day. The fixture rotates through 100 synthetic stock symbols, with one USD account and one round trip per symbol per calendar day. Single-fill orders yield 25,000 and 50,000 closes. The 19-fill cases yield 2,500 and 5,000 closes. All executions have timestamps on the same New York clock, so they exercise the ordered path. Mixed time evidence can require more work.

## What the timings include

The benchmark starts the application from TypeScript with Fastify injection. It previews the multipart upload, commits it and submits a full build, polling the job at 20 ms intervals until completion. It then requests the first transactions and journal pages, the first lifecycle page and both analytics modes. It finishes with the performance insights and quality endpoints. All reads go through the application routes, SQLite and response serialization. Socket transfer, browser rendering, fixture generation and application startup are excluded from latency. Peak resident memory covers the whole process, including the in-process client.

Each read measurement is a single request in the order shown, with no warm-up and no concurrent requests against that journal. The OS and SQLite caches may already be warm. Assertions check build activation, execution, strategy and lifecycle counts, both detail totals and CSV row counts. Repeat on the same machine before drawing conclusions about small differences. These measurements have no CI timing threshold.

## Lifecycle pages

The browser requests `GET /api/lifecycles?page=1`. Supply `pageSize` from 1 to 100 (default 25). Page numbers start at 1 and rows are ordered by lifecycle ID. Use `items` for the visible table and `total` for the full count. Pass the returned `buildId` as `expectedBuildId` on later requests. HTTP 409 indicates a changed build.

The nested `lifecycles` field on a paged response carries supporting data for global campaigns, suggestions and issues. It can include off-page owners. Builds without issues or suggestions use SQL count and page queries, avoiding full ledger and membership reads. Other builds load the lifecycle projection and fetch only the execution heads needed for connections. The server still reads the full lifecycle membership to resolve cross-page evidence. A large review queue or campaign list can increase the payload.

Omit all selectors to retain the full projection for existing clients. The UI uses separate selectors for connection actions (`scope=connections`), issue attribution (`scope=review`), strategy links (`strategyId`) and membership editing (`relatedId`). Use one selector at a time. Full lifecycle details remain available at `/api/lifecycles/:id`.

## Earlier measurements with the full lifecycle response

Node 22.21.0 on Linux x86-64, Intel Core i7-7700K. Times in milliseconds. Other test suites and a separate benchmark ran concurrently on this host, so these observations include variable CPU and memory contention.

| Operation | 50k, 1 fill | 100k, 1 fill | 50k, 19 fills | 100k, 19 fills |
| --- | ---: | ---: | ---: | ---: |
| Preview | 685 | 1,385 | 917 | 1,440 |
| Commit | 1,314 | 2,552 | 1,941 | 2,632 |
| Full rebuild | 54,626 | 442,140 | 16,999 | 32,837 |
| Transactions | 754 | 2,827 | 750 | 1,740 |
| Journal | 629 | 2,151 | 292 | 765 |
| Lifecycles | 1,505 | 8,291 | 979 | 2,573 |
| Strategy summary | 1,999 | 9,798 | 1,553 | 2,937 |
| Strategy transaction details | 1,456 | 5,220 | 1,163 | 2,498 |
| Strategy transaction CSV | 1,925 | 6,824 | 1,674 | 3,596 |
| Lifecycle summary | 2,122 | 7,127 | 1,439 | 3,012 |
| Lifecycle transaction details | 1,424 | 5,897 | 1,118 | 2,404 |
| Lifecycle transaction CSV | 1,921 | 6,651 | 1,695 | 3,523 |
| Strategy insights | — | — | 1,193 | 2,479 |
| Lifecycle insights | — | — | 1,174 | 2,522 |
| Data quality | — | — | 947 | 2,159 |
| Peak RSS (KiB) | 1,801,772 | 3,132,216 | 1,355,368 | 2,050,824 |
| Lifecycle response (bytes) | 34,617,569 | 69,262,572 | 17,594,568 | 35,211,571 |

Before the close ordering and draft index changes, the 50k single-fill rebuild was still computing when interrupted after five minutes. The baseline is a lower bound. The measured rebuild above completed with the same fixture.

The single-fill runs include the close ordering and draft indexing optimizations. They predate the early return in `connectedLotOwner` when there are no connected calls, and did not measure the last three requests (—). The 19-fill runs include that change and the extra requests. For a controlled comparison between fill patterns, run all four commands again on the same revision.

## Phase 8 single-fill measurements

The same synthetic inputs were run again with per-close exposure reuse and the first page of lifecycles. Both journals have no pending connections or issues and use the direct SQLite read. Each page contains 25 lifecycles.

| Measurement | 50k executions | 100k executions |
| --- | ---: | ---: |
| Full rebuild (ms) | 41,868 | 117,809 |
| First lifecycle page (ms) | 15 | 19 |
| First lifecycle page (bytes) | 14,862 | 14,870 |
| Earlier full lifecycle response (bytes) | 34,617,569 | 69,262,572 |

An intermediate 100k run that paged rows after loading the entire journal took 3,865 ms to return the same 14,870 bytes. Its rebuild took 102,872 ms. Tests and benchmark processes overlapped on this host. The timings are observations under variable load, and differences between rebuilds span multiple optimizations. The page measurements exclude other API calls, including the detail view. Journals with many pending connections or warnings still need separate measurements.

## Regression checks

Run `npm run test:performance` for a disposable 5,000-execution, single-fill journal. CI checks the build, review count, detail totals, exports and analytics. This fixture has no pending connections or issues. The first 25 lifecycle rows must fit within 32 KiB and contain no unrelated membership evidence. This size budget applies only to these generated rows. Elapsed times are recorded for comparison across runs.

The Vitest suite exercises a separate 10,000-issue queue. Its 100-row response must stay below 32,000 bytes without querying unrelated strategy, lifecycle member or transaction revision tables. Further tests count member and timestamp reads for 256 synthetic call groups. Comparable timestamps use stable sorting. Uncertain chronology keeps the more expensive partial-order path.

The UI sends `issuePage` alongside lifecycle `page` to select 25 non-connection issues independently. The response includes `issueTotal` on builds with review evidence. The Review screen supplies `reviewPage` with `scope=review` to resolve only the owners for its 100 grouped issues in default key order. Pending connections remain available across issue pages. Expanding connection groups controls how many sections render at once. All pending plans are still transferred to preserve dependencies and batch checks.
