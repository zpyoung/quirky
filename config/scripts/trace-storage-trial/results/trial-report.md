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
| Pattern query p50 / p95 / p99 ms | 5.80 / 9.66 / 13.38 | 19.72 / 32.71 / 39.81 | 89.49 / 208 / 257 |
| History page p50 / p95 / p99 ms | 1.17 / 2.56 / 5.12 | 4.69 / 10.76 / 18.58 | 31.50 / 60.13 / 77.56 |
| Accept a batch of 256, p50 / p95 / p99 ms | 12.34 / 21.11 / 27.50 | 48.43 / 66.20 / 85.65 | 55.52 / 85.23 / 108 |
| Open an empty store ms | 8.08 | 144 | 130 |
| Reopen and answer ms | 7.30 | 50.44 | 213 |
| Erase one scope and reclaim ms | 94.83 | 268 | 845 |
| CPU seconds, accept / pattern queries | 0.805 / 2.176 | 3.107 / 7.867 | 2.903 / 38 |
| Peak memory of the process tree MiB | 153 | 333 | 352 |
| Disk MiB, and ratio to the corpus | 14.1, 1.27 | 5.5, 0.49 | 9.4, 0.84 |
| Dropped events | 0 | 0 | 0 |
| Download MiB, installed MiB | 0, 0 | 27.4, 93.6 | 35.3, 115.5 |

Percentiles pool every measured sample. The other rows are medians over rounds.

Noise: two identical SQLite arms differ by a factor of 1.05 at the median and 1.489 at most, over 8 rounds.

## Comparisons

By the rules: sqlite takes 0.3 times as long as duckdb at the median and 0.257 times in duckdb's worst round, a difference of -23.068 ms. duckdb does not replace it.

If the erasedText gate did not count, for information only: sqlite adequate; duckdb adequate; trajectdb inadequate (matchP95Ms, historyPageP95Ms). sqlite takes 0.3 times as long as duckdb at the median and 0.257 times in duckdb's worst round, a difference of -23.068 ms. duckdb does not replace it.

## Operations a candidate does not implement

| Operation | sqlite | duckdb | trajectdb |
| --- | --- | --- | --- |
| engineGrants | not implemented | not implemented | works |
| trajectoryOperator | not implemented | not implemented | wrong on 3 of 4 questions below, and cannot ask 1 |

### Answers of the built-in trajectory operator and span table

The questions were picked to find wrong answers, so the share says nothing about typical use.

| Question | Expected | Answered | Agrees |
| --- | --- | --- | --- |
| A failed shell call | other-arguments, same-arguments | other-arguments, same-arguments | yes |
| A repeated failure with the same arguments, by the closest pattern | same-arguments | other-arguments, same-arguments | cannot be asked |
| A tool named deploy, when only deploy_preview ran | none | longer-name | **no** |
| Two adjacent calls, when another project reuses the trace ID | own-trace, shared-trace | own-trace | **no** |
| Pairs with no earlier step before the second, by a correlated subquery on a self-join | none | probe-a-same-arguments-1 | **no** |

## Conditions

- Commit 68e00ef19788d8dce4cfa537789205c23aefb7b9, rules c513b7b27f803bdc, corpus 5f559a7f0b7bb4b3
- 15733 deliveries, 11674 events, 11.1 MiB, 4 scopes, 213 lost ranges
- Node v24.24.0, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 processors, Linux 6.18.44-fc-v5705, local
- 2 processors and 1024 MiB for each trial, 8 rounds, 724 s in all
- Product: not started. Files that could emit or read a trace: none
- Teardown: 41 trial processes and 16 service ports, 0 left behind. Temporary folder removed: yes
