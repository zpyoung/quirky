# CI feedback baseline

Measured Dec 21, 2026. **Only 2 of 45 ready revisions from Dec 17–21 went all-green, so this window can't set a general baseline.** All 45 were packaging revisions from [#1160](https://github.com/zpyoung/quirky/pull/1160) and [#1161](https://github.com/zpyoung/quirky/pull/1161).

`main` has no required status checks (branch record and rules), so `verify` isn't a merge gate. It now stands at `b0c794d`, which includes the isolated-build workflow and extra package coverage, so it does more work than much of this sample.

## Time to feedback

Minutes are p50 / p90 (linear interpolation).

| Cohort                             | Revisions | `verify` n, time | All-green n, time |
| ---------------------------------- | --------- | ---------------- | ----------------- |
| Packaging, all                     | 45        | 8, 11.4 / 20.9   | 2, 30.3 / 38.5    |
| Packaging, final head              | 2         | 2, 25.7 / 37.6   | 2, 30.3 / 38.5    |
| Packaging, superseded              | 43        | 6, 11.4 / 12.1   | 0                 |
| Ordinary, native/mobile only, docs | 0 ready   | 0                | 0                 |
| Historical non-packaging, Dec 16   | 10        | 10, 19.2 / 22.8  | 10, 19.8 / 22.8   |

- **Revision:** one PR head SHA. Ready means non-draft; no measured PR changed draft state. The one draft docs revision is excluded and skipped PR Checks.
- **Clock:** starts at the first workflow created for that SHA. `verify` stops when `PR checks passed` completes.
- **All-green:** every workflow succeeded on its latest attempt; stops at the last job completion. Skips are neutral, and retries and their waiting time count.

The controls use each of 10 PRs' latest `pr.yml` head on Dec 16, which may not be its final head. They ran different code and workflows. The six with 5 test shards reached `verify` in 17.9–27.1 minutes ([slowest](https://github.com/zpyoung/quirky/actions/runs/49804543624)); the four with 12 or 14 took 4.9–12.6 ([fastest](https://github.com/zpyoung/quirky/actions/runs/49857247671)).

## Failures

Of 43 superseded revisions, 27 (63%) failed and 16 (37%) were cancelled. Both final heads went green.

- There were 53 distinct failed job executions: 17 lint, 7 test shard, 6 packaged qualification and 23 other.
- **Unique:** [Packaged local modules](https://github.com/zpyoung/quirky/actions/runs/50805631584) was the only failure on 6 revisions where `verify` passed.
- **Infrastructure:** no failed step was checkout, setup, install or cache. Logs weren't read, so causes remain unclassified.
- **Retry:** iOS WebView adoption failed twice, then passed on the [same SHA](https://github.com/zpyoung/quirky/actions/runs/50841117390), giving `verify` at 40.5 minutes.

## Bottleneck jobs

A unit or integration shard finished last before `verify` in 5 of 8 successes, Darwin unit tests in 2 and iOS in 1. All 10 controls waited last on a shard.

| Job                                           | Run minutes p50 / p90 | n   |
| --------------------------------------------- | --------------------- | --- |
| Packaged local modules, startup qualification | 22.6 / 24.7           | 2   |
| macOS packaged startup                        | 14.1 / 15.1           | 13  |
| Unit test shards                              | 6.9 / 8.3             | 132 |
| Android WebView adoption                      | 6.7 / 7.2             | 13  |
| Isolated build                                | 6.4 / 7.6             | 10  |

## Cache costs

Usage was 10,391,295,303 bytes in 114 entries, near the 10 GB limit. Two snapshots minutes apart in a quiet period were unchanged. Of the total, 2.42 GB is unit transform caches on non-`main` refs. No eviction is proven.

Logs from 58 successful PR jobs in the busy window, plus `main` jobs for the macOS restores, show:

| Operation                               | Observed time                      | n      |
| --------------------------------------- | ---------------------------------- | ------ |
| Linux root install, no store / restored | 7.2 / 3.5 s median (restore extra) | 28 / 4 |
| Linux arm64 mixed store restore         | 10.0 s median                      | 4      |
| macOS root / mobile install, no store   | 22.4 / 32.8 s median               | 24 / 8 |
| macOS mixed store restore               | 64 and 73 s                        | 2      |

## Opportunities

Bounds are estimates from observed timings. They overlap, so don't add them. "PR" numbers are plan steps.

| Rank, plan step                 | Decision                            | Wall-clock bound, sample                                   | Runner minutes       | Confidence |
| ------------------------------- | ----------------------------------- | ---------------------------------------------------------- | -------------------- | ---------- |
| 1. PR 2B shard balance          | No-go: runner variance, not weights | 1–3 s over a reshuffle control, replay of 4 runs           | About neutral        | Medium     |
| 2. PR 2A parallel Electron Vite | Go: trial                           | Under the 23–38 s step (6 jobs); candidate under 197 s (2) | Unknown              | Low        |
| 3. PR 3 Rust cache, read-only   | Go: trial                           | About 15–20 s per build, 1 warm sample                     | About 0.3 per build  | Low        |
| 4. PR 2B module cache           | No-go to enable; measure new pushes | 48 s on 1 same-SHA run                                     | Unknown              | Low        |
| 5. PR 4 shadow reuse            | Go: measure only                    | None                                                       | Adds lookup cost     | High       |
| 6. PR 7 earlier Darwin          | No-go now                           | 25 and 61 s on 2 of 8                                      | Unknown              | Low        |
| 7. PR 6 Linux JavaScript        | No-go until PRs 2A, 3               | Under 197 s before transfer, 2 jobs                        | May add Linux time   | Low        |
| 8. PR 5 enable reuse            | No-go                               | Neither all-green case waited on these                     | ≤230 macOS in window | Low        |
| PR 2A macOS pnpm store          | No-go as is                         | Restore exceeds cold install of about 55 s                 | Likely adds          | Low        |

The 230-minute ceiling is computer helper (101), Mercury (90) and updater (39), out of 1,036 first-attempt macOS minutes.

The [module cache run](https://github.com/zpyoung/quirky/actions/runs/49855067027) took 518 s baseline, 509 s cold and 470 s warm across 14 shards, including queues. All 14 warm restores validated. This doesn't show a benefit across pushes ([#1155](https://github.com/zpyoung/quirky/issues/1155)).

## Coverage and go criteria

No trial removes or moves a PR check. Keep a change only when:

- Matched revisions improve median feedback without consistently worsening p90.
- No failure is missed, no evidence is lost and no memory failure appears.
- Runner minutes are reported separately, with sample counts. Five pushes are only a smoke check.
- For reuse, shadow runs have zero unexplained misses and net savings after lookup.

## Packaging schedule

**Don't roll out the packaging gate: it slows final pushes.** It delays only packaged startup and packaged local modules until preflight passes.

**Observed**, Dec 17–21, 46 pushes: 1,036 first-attempt macOS minutes. Newer pushes cancelled 282; another 639 finished on later-replaced heads. Packaging used 522, including 141 and 308 respectively.

| Summed wait, job-minutes                    | Prerequisites | Queue |
| ------------------------------------------- | ------------- | ----- |
| All macOS jobs                              | 106           | 356   |
| Packaging                                   | 8             | 64    |
| Darwin unit tests (already after preflight) | 28            | 72    |

**Simulated**, five slots:

|                                    | Immediate           | Gated         |
| ---------------------------------- | ------------------- | ------------- |
| macOS minutes (low–high durations) | 1,032 (1,031–1,033) | 907 (904–912) |
| Packaging started, of 61           | 57                  | 26            |
| Preflight-failed / cancelled skips | 0 / 0               | 21 / 12       |
| Packaging superseded skips         | 4                   | 2             |
| #1160 final head, minutes          | 25.3                | 27.2          |
| #1161 final head, minutes          | 20.1                | 22.3          |

Final-head times measure the last macOS job and don't change across duration cases. Immediate matches observed.

**Concurrent PRs**, using copies of this timeline, offset 0–60 minutes, 200 seeds:

| Copies | Mean final finish, median seed | Paired change: average (range) |
| ------ | ------------------------------ | ------------------------------ |
| 2      | 28.7 → 31.5                    | +3.4 (−1.0 to +14.5)           |
| 3      | 36.1 → 38.7                    | +2.7 (−4.9 to +12.4)           |

The seed-average final finish was slower in all 200 seeds at both levels.

**Retry caveat:** iOS WebView adoption failed twice on #1160's final head. `PR checks passed` succeeded on attempt three at 40.5 minutes; replay timings use first attempts.

**Uncertainty:** model start-time error is 3 seconds median and 209 seconds at the 90th percentile. It assumes unchanged push timing and no workflow-restructuring overhead.

## Shard weights follow-up (runner variance)

**No weight change was made: the slowest shard is slow because its runner is slow.** `ci-shard-timings.json`, `ci-shard-assignment.mjs` and nightly precedence are unchanged.

The sample is four full 14-shard PR runs: 50802552485, 50814459419, 50826432050 and 50835316391 (one #1161 revision, three #1160 revisions). Each contributes 13 ordinary shards, with integration shard 1 excluded. All four planned with the nightly weights (run 50587833137), so `ci-shard-timings.json`, the fallback when no nightly snapshot restores, wasn't used.

**Runner speed**

- The slowest shard's runner speed factor was 1.18–1.40 (above 1 is slower than average), and that shard finished last in all four runs.
- Startup time per Vitest worker (68–125 ms) doesn't depend on the files, yet correlates 0.98 with test-step time.
- In the three #1160 runs, one file list varied by up to 1.56× between runs. Shard position explained 18% of within-run variance, no more than chance.
- Test step ≈ (module worker-seconds + worker startup) / 3 workers, plus 2–14 s. Imports are about 70% of module time.

**Replay**

Refreshed weights beat a ±1% reshuffle of the nightly weights by only 1–3 s on the slowest shard. Each plan was replayed with the observed runner speeds, so compare these figures with each other, not with observed times. A raw replay misleads because a run's own plan carries its runners' speeds.

| Plan                                   | Slowest step, speed-adjusted |
| -------------------------------------- | ---------------------------- |
| Nightly, as run                        | 503 s                        |
| Nightly, reshuffled ±1% (control)      | 492 s                        |
| Checked-in fallback                    | 494 s                        |
| Refreshed from the other three PR runs | 490 s                        |

**Limits**

- Three of the four revisions come from one PR, so the held-out test is weak across code changes.
- Replay assumes a file costs the same on any shard. Transforms are shared within a shard, so that isn't exact.
- The data can't tell whether the speed factor comes from hardware or host contention.
- Some suites are under-weighted, mostly on import time, for an unestablished reason. Totals are close (13,146 weighted against 13,404 measured worker-seconds) and the gaps don't move shard time.
- Nightly weights take a median of up to five runs, so a step change needs three successful nightlies to show.

Closing the 65–131 s gap between the slowest and mean shard would need work distribution that reacts to runner speed, which wasn't evaluated.
