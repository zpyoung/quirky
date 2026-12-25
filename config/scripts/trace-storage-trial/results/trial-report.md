# Trace storage trial report

Written by `trial-report.mjs` from `trial-results.json`. Do not edit it.

Outcome: **simplest**, adapter: **sqlite**. It passes every gate and budget, and nothing less simple is enough faster.

| Candidate | Version | Result |
| --- | --- | --- |
| sqlite | 3.54.1 | adequate |
| duckdb | 2.0.1-r.2 | adequate |
| trajectdb | 1.13.2 | rejected (erasedText) |

## Gates

| Gate | sqlite | duckdb | trajectdb |
| --- | --- | --- | --- |
| receipts | pass | pass | pass |
| history | pass | pass | pass |
| coverage | pass | pass | pass |
| matches | pass | pass | pass |
| grants | pass | pass | pass |
| erase | pass | pass | pass |
| erasedText | pass | pass | **fail** |
| acknowledged | pass | pass | pass |
| teardown | pass | pass | pass |

trajectdb, erasedText: `[{"file":"data/audit/siem_audit.jsonl"}]`

Events acknowledged before the kill, and lost: sqlite 3771, 0; duckdb 3771, 0; trajectdb 3771, 0.

## Measurements

| Measure | sqlite | duckdb | trajectdb |
| --- | --- | --- | --- |
| Pattern query p50 / p95 / p99 ms | 6.97 / 15.58 / 23.25 | 21.25 / 45.08 / 65.39 | 106 / 272 / 397 |
| History page p50 / p95 / p99 ms | 1.41 / 5.81 / 9.34 | 4.78 / 12.41 / 19.58 | 39.51 / 80.37 / 102 |
| Accept a batch of 256, p50 / p95 / p99 ms | 15.57 / 39.62 / 61.79 | 52.52 / 97.61 / 142 | 63.88 / 108 / 135 |
| Open an empty store ms | 10.13 | 164 | 147 |
| Reopen and answer ms | 8.47 | 55.37 | 342 |
| Erase one scope and reclaim ms | 88.66 | 296 | 1140 |
| CPU seconds, accept / pattern queries | 0.876 / 2.472 | 3.085 / 8.009 | 3.007 / 40.225 |
| Peak memory of the process tree MiB | 154 | 327 | 361 |
| Disk MiB, and ratio to the corpus | 14.1, 1.27 | 5.5, 0.49 | 9.4, 0.84 |
| Dropped events | 0 | 0 | 0 |
| Download MiB, installed MiB | 0, 0 | 27.4, 93.6 | 35.3, 115.5 |

Percentiles pool every measured sample. The other rows are medians over rounds.

Noise: two identical SQLite arms differ by a factor of 1.327 at the median and 1.843 at most, over 8 rounds.

## Comparisons

By the rules: sqlite takes 0.352 times as long as duckdb at the median and 0.266 times in duckdb's worst round, a difference of -23.397 ms. duckdb does not replace it.

If the erasedText gate did not count, for information only: sqlite adequate; duckdb adequate; trajectdb inadequate (matchP95Ms, historyPageP95Ms). sqlite takes 0.352 times as long as duckdb at the median and 0.266 times in duckdb's worst round, a difference of -23.397 ms. duckdb does not replace it.

## Operations a candidate does not implement

| Operation | sqlite | duckdb | trajectdb |
| --- | --- | --- | --- |
| engineGrants | not implemented | not implemented | works |
| trajectoryOperator | not implemented | not implemented | wrong on 4 of 5 questions below |

### Answers of the built-in trajectory operator and span table

The questions were picked to find wrong answers, so the share says nothing about typical use.

| Question | Expected | Answered | Agrees |
| --- | --- | --- | --- |
| A failed shell call | other-arguments, same-arguments | other-arguments, same-arguments | yes |
| A repeated failure with the same arguments, filtered by tool_args | same-arguments | other-arguments, same-arguments | **no** |
| A tool named deploy, when only deploy_preview ran | none | longer-name | **no** |
| Two adjacent calls, when another project reuses the trace ID | own-trace, shared-trace | own-trace | **no** |
| Pairs with no earlier step before the second, by a correlated subquery on a self-join | none | probe-a-same-arguments-1 | **no** |

## Conditions

- Commit b9f7dadffbdec66d41d09fde9f3c759fc7bab64f, rules c513b7b27f803bdc, corpus 5f559a7f0b7bb4b3
- 15733 deliveries, 11674 events, 11.1 MiB, 4 scopes, 213 lost ranges
- Node v24.24.0, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 processors, Linux 6.18.44-fc-v5705, local
- 2 processors and 1024 MiB for each trial, 8 rounds, 837 s in all
- Product: not started. Files that could emit or read a trace: none
- Teardown: 41 trial processes and 16 service ports, 0 left behind. Temporary folder removed: yes
