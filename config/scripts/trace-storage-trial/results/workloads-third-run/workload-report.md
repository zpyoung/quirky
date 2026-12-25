# Trace workload comparison report

Written by `workload-report.mjs` from `workload-results.json.gz`. Do not edit it.

The comparison holds: no wrong match, lost event, leak or undeclared unsupported question, and every round finished.

## Verdicts

| Workload | sqlite | duckdb | trajectdb |
| --- | --- | --- | --- |
| Writes during a running chat | keep | restrict | defer |
| Session reconstruction | keep | restrict | defer |
| Repeated-failure and recovery searches | keep | restrict | defer |
| Trajectory diffs | keep | restrict | defer |
| Cost rollups | keep | restrict | defer |
| Scoped erasure | keep | restrict | defer |

- adopt: Within every budget, enough faster than SQLite, and shown on traces of a real model.
- restrict: Within every budget but not enough faster. It may stay an export that a person turns on. SQLite answers.
- defer: Over a budget, inconclusive, incomplete, or enough faster but only on stand-in traces. SQLite answers.
- keep: The fallback, which stays wherever nothing is adopted.

### Why

- Writes during a running chat, duckdb: not enough faster than SQLite (0.303 times as fast, -50.426 ms saved)
- Writes during a running chat, trajectdb: storeRssMiB 878 on observedAtLimit (most in declaredUnsupported, 174.5 in liveWrites)
- Session reconstruction, duckdb: not enough faster than SQLite (0.652 times as fast, -7.922 ms saved)
- Session reconstruction, trajectdb: storeRssMiB 878 on observedAtLimit (most in declaredUnsupported, 334.5 in reconstruction); Quirky's own export can't answer it: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.
- Repeated-failure and recovery searches, duckdb: not enough faster than SQLite (0.561 times as fast, -21.392 ms saved)
- Repeated-failure and recovery searches, trajectdb: storeRssMiB 878 on observedAtLimit (most in declaredUnsupported, 345 in search); it refuses bashSuccessNext; p95 318.82 ms on observed, over 100; p95 637.388 ms on observedAtLimit, over 100
- Trajectory diffs, duckdb: not enough faster than SQLite (0.308 times as fast, -7.639 ms saved)
- Trajectory diffs, trajectdb: storeRssMiB 878 on observedAtLimit (most in declaredUnsupported, 321 in diff)
- Cost rollups, duckdb: not enough faster than SQLite (1 times as fast, 0.088 ms saved)
- Cost rollups, trajectdb: storeRssMiB 878 on observedAtLimit (most in declaredUnsupported, 321 in costs)
- Scoped erasure, duckdb: not enough faster than SQLite (0.398 times as fast, -351.521 ms saved)
- Scoped erasure, trajectdb: storeRssMiB 878 on observedAtLimit (most in declaredUnsupported, 295 in erasure); erased identifiers stay in data/audit/siem_audit.jsonl

Declared unsupported, trajectdb, bashSuccessNext: At Observe's default size limit it needs more than the 256 MiB that TrajectDB allows a query by default, so the server refuses it. SQLite and DuckDB answer it within the same limit.

### Without the declared questions

What the verdict of a store would be if nobody asked it a question that it declared unsupported. It decides nothing.

- Writes during a running chat, trajectdb: restrict, not enough faster than SQLite
- Session reconstruction, trajectdb: defer, Quirky's own export can't answer it: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.
- Repeated-failure and recovery searches, trajectdb: defer, p95 318.82 ms on observed, over 100; p95 637.388 ms on observedAtLimit, over 100
- Trajectory diffs, trajectdb: restrict, not enough faster than SQLite
- Cost rollups, trajectdb: restrict, not enough faster than SQLite
- Scoped erasure, trajectdb: defer, erased identifiers stay in data/audit/siem_audit.jsonl

## Synthetic and observed distributions

| Measure | synthetic | observed | observedAtLimit |
| --- | --- | --- | --- |
| Events held | 11674 | 1937 | 16458 |
| MiB of events | 7.9 | 2.0 | 16.8 |
| Sessions | 48 | 9 | 63 |
| Events in a session, p50 / p95 / largest | 242 / 268 / 271 | 32 / 1392 / 1392 | 32 / 1392 / 1392 |
| Share of the largest session | 2.3% | 71.9% | 8.5% |
| Events in an attempt, p50 / p95 / largest | 14 / 255 / 258 | 32 / 513 / 513 | 64 / 513 / 513 |
| Events in a delivery, p50 / p95 / largest | 7 / 32 / 33 | 7 / 32 / 33 | 7 / 32 / 33 |
| Bytes of an event, p50 / p95 / largest | 700 / 847 / 855 | 1026 / 1242 / 1320 | 1026 / 1242 / 1320 |
| Calls that failed | 15.6% | 15.4% | 15.4% |
| Calls linked to an earlier one as its retry | 0.6% | 6.5% | 6.6% |
| Calls that carry a fingerprint of their arguments | 100.0% | 0.0% | 0.0% |
| Values given as unknown | 6.1% | 8.7% | 8.8% |
| Events with incomplete coverage | 0.0% | 0.0% | 0.0% |
| Kinds of event | tool 74.4%, usage 12.9%, check 4.5%, edit 4.5%, launch 2.1%, settlement 1.6% | tool 67.0%, usage 24.3%, edit 5.6%, settlement 2.3%, launch 0.6%, intervention 0.1%, child 0.1%, compaction 0.1% | tool 66.9%, usage 24.3%, edit 5.8%, settlement 2.2%, launch 0.5%, intervention 0.1%, child 0.1%, compaction 0.1% |

### Order of the stores

The median over rounds of each p95, in ms, from fast to slow.

| Workload | synthetic | observed | observedAtLimit |
| --- | --- | --- | --- |
| Writes during a running chat | sqlite 5.89, trajectdb 25.28, duckdb 48.13 | sqlite 6.67, duckdb 40.50, trajectdb 42.98 | sqlite 19.86, trajectdb 41.23, duckdb 71.35 |
| Session reconstruction | sqlite 1.20, duckdb 7.86, trajectdb 22.58 | sqlite 24.95, duckdb 29.51, trajectdb 80.98 | sqlite 14.07, duckdb 22.83, trajectdb 137 |
| Repeated-failure and recovery searches | sqlite 7.41, duckdb 24.15, trajectdb 155 | sqlite 7.42, duckdb 19.13, trajectdb 319 | sqlite 26.48, duckdb 51.50, trajectdb 637 |
| Trajectory diffs | sqlite 0.63, duckdb 9.25, trajectdb 41.14 | sqlite 3.41, duckdb 9.37, trajectdb 42.98 | sqlite 2.81, duckdb 12.06, trajectdb 173 |
| Cost rollups | sqlite 1.27, duckdb 7.54, trajectdb 26.80 | sqlite 0.90, duckdb 7.46, trajectdb 25.32 | sqlite 10.32, duckdb 11.44, trajectdb 151 |
| Scoped erasure | sqlite 109, duckdb 241, trajectdb 777 | sqlite 38.02, duckdb 125, trajectdb 389 | sqlite 239, duckdb 584, trajectdb 1575 |

### Stores that change places between two corpora

None beyond the noise. A pair within it can still stand in another order above.

## Measurements

### synthetic

FAB-177's generated corpus. Reported, never decisive. 11674 events in 4 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 1.40 / 5.82 | 1.35 / 5.78 | 27.53 / 49.73 | 12.87 / 30.32 |
| Session reconstruction | 0.75 / 1.55 | 0.76 / 1.64 | 3.52 / 8.14 | 16.07 / 29.15 |
| Repeated-failure and recovery searches | 3.69 / 7.42 | 3.88 / 7.91 | 14.93 / 25.45 | 66.94 / 159 |
| Trajectory diffs | 0.38 / 0.69 | 0.39 / 0.69 | 5.10 / 10.30 | 27.15 / 55.55 |
| Cost rollups | 0.89 / 1.69 | 0.89 / 1.52 | 4.00 / 8.04 | 19.43 / 44.57 |
| Scoped erasure | 108 / 115 | 109 / 132 | 241 / 275 | 773 / 1071 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 7.87 | 6.37 | 146 | 109 |
| Import, events a second | 15377 | 15717 | 5672 | 4822 |
| Maintenance after the import ms | 9.98 | 8.26 | 81.50 | 311 |
| Close, reopen and answer ms | 0.73, 3.70 | 0.81, 4.08 | 7.34, 40.33 | 1075, 187 |
| Retention limit ms | 3.90 | 4.02 | 9.87 | 293 |
| Memory of the store MiB | 162 | 166 | 246 | 162 |
| Memory of the trial's own process MiB | 101 | 101 | 101 | 310 |
| Disk MiB, ratio to the corpus | 16.0, 1.44 | 16.0, 1.44 | 6.8, 0.61 | 9.7, 0.87 |
| CPU seconds: import / live writes / reads | 0.84 / 0.17 / 0.53 | 0.85 / 0.16 / 0.53 | 2.40 / 2.62 / 2.41 | 2.32 / 1.89 / 11.72 |
| CPU seconds: maintenance / retention / erase | 0.01 / 0.00 / 0.06 | 0.01 / 0.00 / 0.06 | 0.06 / 0.01 / 0.19 | 0.33 / 0.32 / 0.78 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 88 | 88 | 167 | 110 |
| Maintenance after the import | 88 | 88 | 165 | 132 |
| Writes during a running chat | 91 | 91 | 230 | 129 |
| Session reconstruction | 95 | 95 | 237 | 141 |
| Searches | 94 | 95 | 246 | 141 |
| Trajectory diffs | 94 | 95 | 234 | 141 |
| Cost rollups | 94 | 95 | 233 | 141 |
| Questions that were declared unsupported | - | - | - | - |
| Retention limit | 88 | 90 | 155 | 129 |
| Scoped erasure | 100 | 102 | 169 | 162 |
| Opening, closing and the trial's own checks of the whole history | 162 | 166 | 243 | 148 |

### observed

The held-out chats as they were captured. Decides. 1937 events in 2 projects, the last 80 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 2.20 / 7.91 | 2.11 / 7.67 | 23.38 / 41.82 | 21.87 / 44.43 |
| Session reconstruction | 0.57 / 20.72 | 0.56 / 21.25 | 4.63 / 24.06 | 16.66 / 58.59 |
| Repeated-failure and recovery searches | 1.37 / 7.47 | 1.50 / 7.63 | 13.05 / 21.59 | 29.84 / 300 |
| Trajectory diffs | 1.03 / 4.70 | 0.95 / 4.36 | 6.22 / 12.46 | 20.52 / 53.50 |
| Cost rollups | 0.55 / 1.14 | 0.81 / 1.83 | 4.44 / 12.86 | 14.29 / 38.45 |
| Scoped erasure | 36.11 / 68.14 | 33.90 / 54.07 | 123 / 283 | 389 / 831 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 6.49 | 9.00 | 119 | 181 |
| Import, events a second | 8118 | 8671 | 4135 | 2603 |
| Maintenance after the import ms | 1.83 | 2.27 | 16.44 | 140 |
| Close, reopen and answer ms | 0.41, 2.58 | 0.37, 2.54 | 7.02, 42.14 | 1074, 119 |
| Retention limit ms | 6.24 | 5.33 | 9.05 | 137 |
| Memory of the store MiB | 104 | 104 | 237 | 144 |
| Memory of the trial's own process MiB | 75 | 75 | 75 | 234 |
| Disk MiB, ratio to the corpus | 5.9, 2.99 | 5.9, 2.98 | 4.0, 2.03 | 8.8, 4.45 |
| CPU seconds: import / live writes / reads | 0.11 / 0.16 / 0.25 | 0.11 / 0.16 / 0.25 | 0.25 / 1.87 / 1.01 | 0.21 / 1.13 / 3.31 |
| CPU seconds: maintenance / retention / erase | 0.00 / 0.00 / 0.02 | 0.00 / 0.00 / 0.02 | 0.01 / 0.01 / 0.10 | 0.08 / 0.17 / 0.37 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 29 | 29 | 115 | 46 |
| Maintenance after the import | 29 | 29 | 118 | 60 |
| Writes during a running chat | 43 | 43 | 172 | 58 |
| Session reconstruction | 104 | 104 | 237 | 76 |
| Searches | 101 | 101 | 233 | 76 |
| Trajectory diffs | 103 | 102 | 232 | 65 |
| Cost rollups | 103 | 102 | 230 | 65 |
| Questions that were declared unsupported | - | - | - | 144 |
| Retention limit | 99 | 100 | 170 | 78 |
| Scoped erasure | 102 | 102 | 183 | 92 |
| Opening, closing and the trial's own checks of the whole history | 104 | 104 | 237 | 76 |

### observedAtLimit

The same chats repeated under new identifiers up to Observe's default size limit, with a second project and a twin of it that reuses every identifier. Decides. 16458 events in 3 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 2.89 / 21.55 | 3.10 / 25.24 | 32.97 / 74.08 | 22.54 / 44.15 |
| Session reconstruction | 0.55 / 14.88 | 0.55 / 17.20 | 5.85 / 22.51 | 68.82 / 132 |
| Repeated-failure and recovery searches | 0.80 / 34.20 | 0.81 / 42.52 | 15.45 / 50.90 | 16.63 / 776 |
| Trajectory diffs | 0.65 / 3.11 | 0.68 / 4.06 | 6.64 / 13.75 | 112 / 264 |
| Cost rollups | 0.35 / 13.48 | 0.35 / 14.12 | 4.63 / 12.62 | 9.29 / 171 |
| Scoped erasure | 236 / 263 | 259 / 323 | 582 / 895 | 1550 / 2298 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 7.14 | 10.42 | 119 | 122 |
| Import, events a second | 10669 | 9256 | 5055 | 5333 |
| Maintenance after the import ms | 18.14 | 17.04 | 70.74 | 726 |
| Close, reopen and answer ms | 2.32, 17.33 | 2.30, 16.54 | 4.47, 67.35 | 1051, 629 |
| Retention limit ms | 49.31 | 45.35 | 22.48 | 645 |
| Memory of the store MiB | 313 | 314 | 387 | 878 |
| Memory of the trial's own process MiB | 122 | 122 | 122 | 394 |
| Disk MiB, ratio to the corpus | 49.4, 2.94 | 49.4, 2.94 | 14.3, 0.85 | 11.2, 0.66 |
| CPU seconds: import / live writes / reads | 1.18 / 0.56 / 0.83 | 1.21 / 0.56 / 0.84 | 2.60 / 3.86 / 1.90 | 1.93 / 9.12 / 23.69 |
| CPU seconds: maintenance / retention / erase | 0.02 / 0.03 / 0.15 | 0.01 / 0.03 / 0.15 | 0.06 / 0.02 / 0.53 | 0.69 / 0.64 / 1.58 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 109 | 109 | 193 | 143 |
| Maintenance after the import | 109 | 109 | 186 | 180 |
| Writes during a running chat | 115 | 116 | 220 | 175 |
| Session reconstruction | 236 | 236 | 339 | 335 |
| Searches | 234 | 235 | 335 | 345 |
| Trajectory diffs | 233 | 234 | 338 | 321 |
| Cost rollups | 234 | 235 | 331 | 321 |
| Questions that were declared unsupported | - | - | - | 878 |
| Retention limit | 254 | 254 | 280 | 205 |
| Scoped erasure | 313 | 314 | 387 | 295 |
| Opening, closing and the trial's own checks of the whole history | 313 | 314 | 364 | 345 |

## Erased bytes

Files that hold an erased identifier as plain text, out of 200 looked for. A compressed copy isn't found.

| Stage | sqlite | duckdb | trajectdb |
| --- | --- | --- | --- |
| Before the erase | `trajectories.sqlite`, `trajectories.sqlite-wal` | `trajectories.duckdb.wal` | `data/audit/siem_audit.jsonl`, `data/custom_tables/deliveries.wal`, `data/custom_tables/events.wal` |
| After the delete alone | `trajectories.sqlite`, `trajectories.sqlite-wal` | `trajectories.duckdb.wal` | `data/audit/siem_audit.jsonl` |
| After the documented reclaim | none | none | `data/audit/siem_audit.jsonl` |
| After closing the store | none | none | `data/audit/siem_audit.jsonl` |
| After a restart and another reclaim | none | none | `data/audit/siem_audit.jsonl` |

## Tracing disabled, local-only and exporting

The same chat of 12 turns in Pi-Bolt 1.7.2, against a stand-in model, over 8 rounds. The median of a round's turns is compared with the disabled arm's in the same round. The median difference must stay within addedTurnMs, and no event may be lost, refused or left unsent. A lost event or a missing round fails the run. A slower turn is over budget, which defers live writes to the exported store.

| Measure | disabled | disabled-control | local-only | exporting |
| --- | --- | --- | --- | --- |
| Turn p50 / p95 ms | 103 / 193 | 101 / 186 | 110 / 232 | 133 / 245 |
| Added to a turn ms, median over rounds | 0.00 | -0.95 | 20.64 | 27.80 |
| Within the budget | yes | yes | yes | yes |
| Lost, refused or unsent events | 0 | 0 | 0 | 0 |
| CPU seconds of the host | 0.83 | 0.84 | 0.93 | 1.12 |
| Disk of Observe, KiB | 0 | 0 | 3520 | 3628 |
| Start TrajectDB ms | - | - | - | 35.22 |
| Wait for the last export ms | - | - | 0.00 | 0.90 |
| CPU seconds of TrajectDB | - | - | - | 0.19 |
| Peak memory of TrajectDB MiB | - | - | - | 56.00 |
| Disk of TrajectDB, KiB | - | - | - | 8316 |
| Erase until confirmed ms | - | - | 23.58 | 13020 |
| Teardown ms | - | - | 0.73 | 2112 |

### Files that still hold an identifier of the erased trace

| Stage | local-only | exporting |
| --- | --- | --- |
| After Quirky confirmed the erase | none | `trajectory-store/trajectdb/db/audit/siem_audit.jsonl`, `trajectory-store/trajectdb/db/wal/wal_00000001.log` |
| After a restart of TrajectDB | - | `trajectory-store/trajectdb/db/audit/siem_audit.jsonl`, `trajectory-store/trajectdb/db/wal_archive/wal_00000001.log` |
| After OPTIMIZE and VACUUM with an administrator key, which Quirky's own isn't | - | `trajectory-store/trajectdb/db/audit/siem_audit.jsonl`, `trajectory-store/trajectdb/db/wal_archive/wal_00000001.log` |
| After deleting its data folder | - | none |

### The same questions, asked of the spans that Quirky exported

| Workload | Question | Records | Agrees with the reference |
| --- | --- | --- | --- |
| search | failedCall | 13 | yes |
| search | absentCall | 0 | yes |
| search | retriedToSuccess | 3 | yes |
| search | repeatedFailure | 4 | yes |
| search | recoveredEdit | 20 | yes |
| search | forks | 1 | yes |
| diff | attempts | 50 | yes |
| costs | costs | 1 | yes |

Declared unsupported, reconstruction: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.

Declared unsupported, bashSuccessNext: A span leaves out which sequences never arrived, so nothing proves that two steps were next to each other.

## Injected faults

| Fault put into the fallback | What must be reported | Failed the comparison |
| --- | --- | --- |
| wrongMatch | wrongMatch: It gave another answer than the reference. | yes, 12 times, first search retriedToSuccess |
| wrongMatchDuringWrites | wrongMatch: It gave another answer than the reference. | yes, 1 times, first liveWrites failedCall |
| damagedEvent | wrongMatch: It gave another answer than the reference. | yes, 3 times, first history everything |
| lostEvent | lostEvent: An event that it acknowledged is missing. | yes, 3 times, first history everything |
| crossProjectLeak | crossProjectLeak: A reader of one project got something of another. | yes, 55 times, first liveWrites failedCall |
| unreportedUnsupported | unreportedUnsupported: It could not answer a question and had not said so before. | yes, 6 times, first costs costs |

## Conditions

- Commit 3c8950aef37ade98d515122b2a8132d8f7b126c4, rules 5aabcf095f15af87, heldOut part
- Node v24.24.0, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 processors, Linux 6.18.44-fc-v5705, local
- 2 processors and 2048 MiB for each trial, 256 MiB for a store's cache, 8 rounds, 1143 s in all
- Load average before a trial: 1.94 at least, 6.59 median, 10.40 at most
- Cache: a new process and an empty data folder for each trial, 1 unmeasured pass, then 2 measured ones on a warm page cache. Result caches are off.
- Real model traces: none. FAB-41's live baseline hasn't run, so a stand-in answered in every observed chat. Set this to true only together with a held-out part from those runs.
- Teardown: 105 trial processes and 50 service ports, 0 left behind
