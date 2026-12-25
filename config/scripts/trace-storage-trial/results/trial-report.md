# Trace storage trial report

Written by `trial-report.mjs` from `trial-results.json`. Do not edit it.

Outcome: **simplest**, adapter: **sqlite**. It passes every gate and budget, and nothing less simple is enough faster.

| Candidate | Version | Result |
| --- | --- | --- |
| sqlite | 3.54.1 | adequate |
| duckdb | 2.0.1-r.2 | adequate |
| trajectdb | 1.13.2 | rejected: erasedText |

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
| Pattern query p50 / p95 / p99 ms | 6.34 / 14.30 / 17.51 | 19.22 / 35.25 / 47.17 | 91.38 / 224 / 307 |
| History page p50 / p95 / p99 ms | 1.59 / 3.82 / 5.77 | 4.08 / 10.28 / 28.90 | 31.67 / 76.96 / 116 |
| Accept a batch of 256, p50 / p95 / p99 ms | 13.60 / 28.18 / 44.41 | 48.00 / 77.42 / 96.36 | 60.44 / 124 / 169 |
| Open an empty store ms | 8.40 | 160 | 149 |
| Reopen and answer ms | 7.47 | 48.07 | 215 |
| Erase one scope and reclaim ms | 95.13 | 264 | 989 |
| CPU seconds, accept / pattern queries | 0.789 / 2.423 | 2.907 / 7.512 | 2.633 / 36.128 |
| Peak memory of the process tree MiB | 152 | 319 | 369 |
| Disk MiB, and ratio to the corpus | 14.1, 1.27 | 5.5, 0.49 | 9.4, 0.84 |
| Dropped events | 0 | 0 | 0 |
| Download MiB, installed MiB | 0, 0 | 27.4, 93.6 | 35.3, 115.5 |

Percentiles pool every measured sample. The other rows are medians over rounds.

Noise: two identical SQLite arms differ by a factor of 1.234 at the median and 1.581 at most, over 8 rounds.

## Comparisons

By the rules: duckdb is 0.372 times as fast as sqlite at the median (0.258 in its worst round) and saves -19.15 ms, so it does not replace it.

If the erasedText gate did not count, for information only: sqlite adequate; duckdb adequate; trajectdb inadequate: matchP95Ms: historyPageP95Ms. duckdb is 0.372 times as fast as sqlite at the median (0.258 in its worst round) and saves -19.15 ms, so it does not replace it.

## Operations a candidate does not implement

| Operation | sqlite | duckdb | trajectdb |
| --- | --- | --- | --- |
| engineGrants | not implemented | not implemented | works |
| trajectoryOperator | not implemented | not implemented | 0 of 4 answers right |

### Answers of the built-in trajectory operator and span table

| Question | Expected | Answered | Agrees |
| --- | --- | --- | --- |
| A repeated failure with the same arguments, filtered by tool_args | same-arguments | other-arguments, same-arguments | **no** |
| A tool named deploy, when only deploy_preview ran | none | longer-name | **no** |
| Two adjacent calls, when another project reuses the trace ID | shared-trace | none | **no** |
| Pairs with no earlier step before the second, by a correlated subquery on a self-join | none | probe-a-same-arguments-1 | **no** |

## Conditions

- Commit ffd3c3d33cd28a0f31d18ceef20db968fc3b4f36, rules c513b7b27f803bdc, corpus 5f559a7f0b7bb4b3
- 15733 deliveries, 11674 events, 11.1 MiB, 4 scopes, 213 lost ranges
- Node v24.24.0, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 processors, Linux 6.18.44-fc-v5705, local
- 2 processors and 1024 MiB for each trial, 8 rounds, 748 s in all
- Product: not started. Files that could emit or read a trace: none
- Teardown: 41 trial processes and 16 service ports, 0 left behind. Temporary folder removed: yes
