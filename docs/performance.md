# Search and session measurements

The measurements below use a local ARM64 Linux host. The archive benchmark used Node 24.19.0. Timings cover generated data on local storage and exclude upstream network latency, translation models and AI inference. Run the benchmarks on the intended host before setting latency or capacity targets.

## Reproduction

From the project root after `npm ci`, run the following commands in sequence.

```bash
npm run benchmark
npm run test:session
```

The first creates an isolated temporary SQLite database, inserts three million reports across 672 quarter-hour slots, runs the queries and deletes only its own temporary directory. It does not open `ARCHIVE_DIR`. Use `npm run benchmark -- 100000` for a smaller smoke test. For the browser test, install Playwright Chromium or set `CHROMIUM_PATH`. Use `npm run test:session -- 1000 2000` for the extended run with 2,000 articles per response.

## Three million reports

The baseline uses the original source at `e1ac78b` and the same data generator, query inputs, synchronous search calls and limiter workload. Each row shows milliseconds across 20 timed runs after one warm-up. A query returns up to 2,000 articles. The publisher and language rows use new filters.

| Operation | Baseline median | Updated median | Baseline p95 | Updated p95 |
|---|---:|---:|---:|---:|
| Broad search, 2,000 results | 33.75 | 31.39 | 34.96 | 32.70 |
| Rare phrase, 599 results | 11.26 | 10.28 | 11.72 | 10.44 |
| Country, 2,000 results | 38.73 | 37.71 | 40.42 | 39.20 |
| No matches | 0.14 | 0.09 | 0.17 | 0.11 |
| Group 2,000 reports | 29.64 | 30.05 | 35.17 | 33.12 |
| Rate-limit 11,000 distinct clients | 119.69 | 1.82 | 124.78 | 3.68 |
| Single publisher, 78 results | — | 23.26 | — | 24.15 |
| One date and language, 2,000 results | — | 65.50 | — | 67.28 |

- The original database used 1,494.9 MiB. The new one used 1,545.5 MiB, an increase of 50.6 MiB. Indexing took 84.2 seconds in the baseline run and 103.3 seconds in the updated run. These were separate runs with varying host load. An intermediate run with SQL-only filters took 102.1 seconds. The observed cost of the full change should be budgeted for new deployments.
- The first publisher query took 678.3 ms with SQL-only publisher filtering and 26.4 ms after adding publisher and language terms to the existing FTS metadata column. Both returned 78 reports. The exact SQL host suffix and language checks still run. Existing databases retain the SQL fallback for ranges that include older records.
- Process peak resident memory was 370 MiB in the baseline run and 387 MiB with the additional worker benchmark. This is a benchmark high-water mark. A full installation also needs memory for ingestion, top-story grouping, HTTP clients and any translation models.

## Responsiveness during searches

A two-millisecond timer ran on the main event loop during 20 requests for a broad search with 2,000 matches. Four milliseconds between requests allowed the heartbeat to run. Cache misses were forced by advancing the reported archive update time. The timer gap measures how long unrelated work can wait in the benchmark. This is separate from end-to-end HTTP latency.

| Path | Median request, ms | p95 request, ms | Longest timer gap, ms |
|---|---:|---:|---:|
| Inline SQLite | 32.049 | 35.941 | 41.6 |
| Worker, cache miss | 36.583 | 40.101 | 4.5 |
| Worker, cache hit | 0.021 | 0.025 | 2.2 |

Moving reads to a worker paid about 4.5 ms per uncached request to reduce the longest observed timer gap by 37.1 ms. The worker shares identical requests, accepts at most 32 distinct outstanding reads and caches up to 12 results for 30 seconds. New archive progress and each advancing quarter-hour change the cache key. The cache-hit numbers exclude HTTP serialization and transfer.

## Sustained browser session

On the packaged build with Node 26.15.1 and Chromium 156, one tab ran 120 distinct searches with 1,000 synthetic reports each. Each search included simulated translations, a 121-second clock advance and a live update. Every tenth search opened a story, inspected its analytics and went back. This simulates about four hours of polling in 33.7 seconds of wall time.

| Completed searches | JS heap after forced collection, MiB | DOM nodes | Event listeners |
|---:|---:|---:|---:|
| 20 | 6.48 | 2,552 | 166 |
| 40 | 6.23 | 2,552 | 166 |
| 60 | 6.63 | 2,552 | 166 |
| 80 | 6.30 | 2,552 | 166 |
| 100 | 6.91 | 2,552 | 166 |
| 120 | 6.49 | 2,552 | 166 |

Retained JS heap grew by 0.01 MiB between the first and final samples. Time from submitting a search to seeing a translated result was 114 ms at the median and 162 ms at p95. This test detects accumulation across searches in a single page. It cannot exclude leaks in every browser or process.

### Extended run

Earlier in the same review, before the final keyboard dialog changes, one tab ran 1,000 distinct searches and 1,000 live updates with 2,000 reports per response on Node 26.15.1 and Chromium 156. The test opened a story and its analytics 100 times. It advanced the page clock by about 33.6 hours in 338.5 seconds of wall time. Other development checks occasionally shared the host during this run.

| Searches and polls | JS heap after forced collection, MiB | DOM nodes | Event listeners |
|---:|---:|---:|---:|
| 20 | 6.69 | 2,533 | 162 |
| 200 | 7.16 | 2,533 | 162 |
| 400 | 7.27 | 2,533 | 162 |
| 600 | 7.38 | 2,533 | 162 |
| 800 | 7.46 | 2,533 | 162 |
| 1,000 | 7.39 | 2,533 | 162 |

Retained JS heap increased by 0.70 MiB from search 20 to 1,000 and by 0.01 MiB over the final 400 searches. The median time to a visible translated result was 149 ms and p95 was 195 ms. The test used synthetic responses and simulated translation output. It measures browser work, including parsing and rendering.

## Integration checks

The build, unit tests, server tests and a smaller 10,000-report worker benchmark ran on both Node 22.21.0 with native TypeScript support and Node 24.19.0 with TypeScript support disabled. The latter used the esbuild fallback. The full browser suite used a clean install on Node 26.15.1 and Chromium 156.

Separate smoke tests on 27 December 2026 exercised the live upstream API, real article list files and the local translation engine. These checks depend on network availability and the current data. They are separate from the reproducible offline benchmarks.

- A live rolling search for `earthquake` returned 56 reports. The quick request returned the same count and fetch timestamp.
- Two compressed files from one quarter hour yielded 633 English reports in an in-memory SQLite database. A combined date, publisher, language and word search found the expected source. This check used the country-code fallback for publisher geography.
- The local German-to-English Bergamot model translated all three recorded German headlines for `Erdbeben`. The next request returned the same translations from cache. The optional AI summary tests used a local mock service.
