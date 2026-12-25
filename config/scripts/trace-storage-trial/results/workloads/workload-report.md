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

- Writes during a running chat, duckdb: not enough faster than SQLite (0.239 times as fast, -59.137 ms saved)
- Writes during a running chat, trajectdb: storeRssMiB 1023.5 on observedAtLimit (most in declaredUnsupported, 159 in liveWrites)
- Session reconstruction, duckdb: not enough faster than SQLite (0.558 times as fast, -12.372 ms saved)
- Session reconstruction, trajectdb: storeRssMiB 1023.5 on observedAtLimit (most in declaredUnsupported, 306.5 in reconstruction); Quirky's own export can't answer it: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.
- Repeated-failure and recovery searches, duckdb: not enough faster than SQLite (0.522 times as fast, -21.496 ms saved)
- Repeated-failure and recovery searches, trajectdb: storeRssMiB 1023.5 on observedAtLimit (most in declaredUnsupported, 319 in search); it refuses bashSuccessNext; p95 315.527 ms on observed, over 100; p95 684.024 ms on observedAtLimit, over 100
- Trajectory diffs, duckdb: not enough faster than SQLite (0.266 times as fast, -10.69 ms saved)
- Trajectory diffs, trajectdb: storeRssMiB 1023.5 on observedAtLimit (most in declaredUnsupported, 218 in diff)
- Cost rollups, duckdb: not enough faster than SQLite (1 times as fast, -3.273 ms saved)
- Cost rollups, trajectdb: storeRssMiB 1023.5 on observedAtLimit (most in declaredUnsupported, 218 in costs)
- Scoped erasure, duckdb: not enough faster than SQLite (0.318 times as fast, -468.478 ms saved)
- Scoped erasure, trajectdb: storeRssMiB 1023.5 on observedAtLimit (most in declaredUnsupported, 283 in erasure); erased identifiers stay in data/audit/siem_audit.jsonl

Declared unsupported, trajectdb, bashSuccessNext: At Observe's default size limit it needs more than the 256 MiB that TrajectDB allows a query by default, so the server refuses it. SQLite and DuckDB answer it within the same limit.

### Without the declared questions

What the verdict of a store would be if nobody asked it a question that it declared unsupported. It decides nothing.

- Writes during a running chat, trajectdb: restrict, not enough faster than SQLite
- Session reconstruction, trajectdb: defer, Quirky's own export can't answer it: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.
- Repeated-failure and recovery searches, trajectdb: defer, p95 315.527 ms on observed, over 100; p95 684.024 ms on observedAtLimit, over 100
- Trajectory diffs, trajectdb: restrict, not enough faster than SQLite
- Cost rollups, trajectdb: restrict, not enough faster than SQLite
- Scoped erasure, trajectdb: defer, erased identifiers stay in data/audit/siem_audit.jsonl

## Synthetic and observed distributions

| Measure | synthetic | observed | observedAtLimit |
| --- | --- | --- | --- |
| Events held | 11674 | 1937 | 14885 |
| MiB of events | 7.9 | 2.3 | 17.4 |
| Sessions | 48 | 9 | 57 |
| Events in a session, p50 / p95 / largest | 242 / 268 / 271 | 32 / 1392 / 1392 | 32 / 1392 / 1392 |
| Share of the largest session | 2.3% | 71.9% | 9.4% |
| Events in an attempt, p50 / p95 / largest | 14 / 255 / 258 | 32 / 513 / 513 | 64 / 513 / 513 |
| Events in a delivery, p50 / p95 / largest | 7 / 32 / 33 | 7 / 32 / 33 | 7 / 32 / 33 |
| Bytes of an event, p50 / p95 / largest | 700 / 847 / 855 | 1026 / 1772 / 1852 | 1026 / 1772 / 1852 |
| Calls that failed | 15.6% | 15.4% | 15.4% |
| Calls linked to an earlier one as its retry | 0.6% | 6.5% | 6.6% |
| Calls that carry a fingerprint of their arguments | 100.0% | 0.0% | 0.0% |
| Events that carry fingerprints of what stood in the context | 0.0% | 35.9% | 35.5% |
| Values given as unknown | 6.1% | 8.7% | 8.8% |
| Events with incomplete coverage | 0.0% | 0.0% | 0.0% |
| Kinds of event | tool 74.4%, usage 12.9%, check 4.5%, edit 4.5%, launch 2.1%, settlement 1.6% | tool 67.0%, usage 24.3%, edit 5.6%, settlement 2.3%, launch 0.6%, intervention 0.1%, child 0.1%, compaction 0.1% | tool 66.9%, usage 24.3%, edit 5.8%, settlement 2.2%, launch 0.5%, intervention 0.1%, child 0.1%, compaction 0.1% |

### Order of the stores

The median over rounds of each p95, in ms, from fast to slow.

| Workload | synthetic | observed | observedAtLimit |
| --- | --- | --- | --- |
| Writes during a running chat | sqlite 6.10, trajectdb 42.84, duckdb 51.82 | sqlite 5.99, trajectdb 38.11, duckdb 42.64 | sqlite 17.79, trajectdb 47.52, duckdb 76.55 |
| Session reconstruction | sqlite 1.42, duckdb 11.32, trajectdb 33.74 | sqlite 22.68, duckdb 34.69, trajectdb 74.28 | sqlite 14.90, duckdb 26.49, trajectdb 142 |
| Repeated-failure and recovery searches | sqlite 7.51, duckdb 34.51, trajectdb 187 | sqlite 8.00, duckdb 27.27, trajectdb 316 | sqlite 23.39, duckdb 48.81, trajectdb 684 |
| Trajectory diffs | sqlite 0.65, duckdb 13.57, trajectdb 62.91 | sqlite 4.25, duckdb 14.45, trajectdb 43.16 | sqlite 3.22, duckdb 13.81, trajectdb 261 |
| Cost rollups | sqlite 1.24, duckdb 9.68, trajectdb 44.96 | sqlite 0.97, duckdb 10.45, trajectdb 29.61 | sqlite 7.14, duckdb 10.88, trajectdb 184 |
| Scoped erasure | sqlite 111, duckdb 233, trajectdb 845 | sqlite 35.76, duckdb 135, trajectdb 426 | sqlite 229, duckdb 685, trajectdb 1636 |

### Stores that change places between two corpora

None beyond the noise. A pair within it can still stand in another order above.

## Measurements

### synthetic

FAB-177's generated corpus. Reported, never decisive. 11674 events in 4 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 1.41 / 8.96 | 1.50 / 8.65 | 31.98 / 80.54 | 24.77 / 54.85 |
| Session reconstruction | 0.74 / 3.85 | 0.72 / 4.79 | 4.27 / 11.85 | 21.66 / 45.49 |
| Repeated-failure and recovery searches | 4.15 / 9.58 | 3.98 / 14.19 | 17.49 / 50.18 | 80.94 / 220 |
| Trajectory diffs | 0.39 / 1.68 | 0.37 / 0.67 | 6.76 / 18.55 | 43.50 / 107 |
| Cost rollups | 0.92 / 2.78 | 0.87 / 5.04 | 4.50 / 14.11 | 26.93 / 71.92 |
| Scoped erasure | 110 / 240 | 112 / 187 | 233 / 593 | 800 / 1954 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 8.00 | 8.19 | 144 | 125 |
| Import, events a second | 14390 | 13567 | 5337 | 3898 |
| Maintenance after the import ms | 8.48 | 9.00 | 82.41 | 436 |
| Close, reopen and answer ms | 0.81, 3.81 | 0.84, 3.69 | 9.26, 44.38 | 1072, 254 |
| Retention limit ms | 4.64 | 4.62 | 10.60 | 344 |
| Memory of the store MiB | 168 | 168 | 240 | 159 |
| Memory of the trial's own process MiB | 100 | 100 | 100 | 303 |
| Disk MiB, ratio to the corpus | 16.0, 1.44 | 16.0, 1.44 | 6.8, 0.61 | 9.7, 0.87 |
| CPU seconds: import / live writes / reads | 0.93 / 0.17 / 0.51 | 0.96 / 0.16 / 0.52 | 2.50 / 2.75 / 2.46 | 2.38 / 2.01 / 12.36 |
| CPU seconds: maintenance / retention / erase | 0.01 / 0.00 / 0.06 | 0.01 / 0.00 / 0.06 | 0.06 / 0.01 / 0.20 | 0.34 / 0.31 / 0.78 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 90 | 91 | 175 | 108 |
| Maintenance after the import | 78 | 79 | 170 | 130 |
| Writes during a running chat | 81 | 81 | 226 | 129 |
| Session reconstruction | 83 | 83 | 240 | 141 |
| Searches | 83 | 83 | 238 | 141 |
| Trajectory diffs | 83 | 83 | 237 | 141 |
| Cost rollups | 83 | 83 | 225 | 141 |
| Questions that were declared unsupported | - | - | - | - |
| Retention limit | 143 | 132 | 154 | 128 |
| Scoped erasure | 166 | 166 | 176 | 159 |
| Opening, closing and the trial's own checks of the whole history | 168 | 168 | 240 | 149 |

### observed

The held-out chats as they were captured. Decides. 1937 events in 2 projects, the last 83 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 2.17 / 6.63 | 2.26 / 8.04 | 26.33 / 60.49 | 20.55 / 53.48 |
| Session reconstruction | 0.58 / 19.88 | 0.60 / 20.39 | 7.11 / 34.89 | 18.50 / 78.64 |
| Repeated-failure and recovery searches | 1.56 / 7.90 | 1.45 / 7.27 | 17.09 / 42.89 | 31.47 / 308 |
| Trajectory diffs | 1.04 / 5.13 | 1.05 / 6.71 | 7.87 / 22.17 | 25.71 / 69.71 |
| Cost rollups | 0.82 / 2.95 | 0.47 / 0.99 | 6.87 / 18.05 | 15.40 / 44.94 |
| Scoped erasure | 34.79 / 49.43 | 39.69 / 67.46 | 131 / 307 | 400 / 1025 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 7.20 | 8.05 | 132 | 180 |
| Import, events a second | 7743 | 6588 | 3496 | 3054 |
| Maintenance after the import ms | 1.64 | 1.81 | 19.25 | 134 |
| Close, reopen and answer ms | 0.33, 2.71 | 0.36, 2.86 | 5.34, 53.30 | 1074, 125 |
| Retention limit ms | 4.64 | 5.51 | 13.48 | 141 |
| Memory of the store MiB | 142 | 157 | 252 | 144 |
| Memory of the trial's own process MiB | 75 | 75 | 75 | 258 |
| Disk MiB, ratio to the corpus | 5.9, 2.60 | 5.9, 2.60 | 4.5, 2.00 | 8.8, 3.91 |
| CPU seconds: import / live writes / reads | 0.12 / 0.15 / 0.25 | 0.13 / 0.15 / 0.24 | 0.26 / 1.90 / 0.97 | 0.22 / 1.14 / 3.27 |
| CPU seconds: maintenance / retention / erase | 0.00 / 0.00 / 0.02 | 0.00 / 0.00 / 0.02 | 0.01 / 0.01 / 0.10 | 0.08 / 0.15 / 0.36 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 39 | 38 | 119 | 48 |
| Maintenance after the import | 39 | 38 | 122 | 61 |
| Writes during a running chat | 43 | 43 | 175 | 57 |
| Session reconstruction | 109 | 111 | 236 | 76 |
| Searches | 107 | 110 | 228 | 76 |
| Trajectory diffs | 106 | 110 | 227 | 75 |
| Cost rollups | 106 | 110 | 227 | 75 |
| Questions that were declared unsupported | - | - | - | 144 |
| Retention limit | 112 | 139 | 206 | 78 |
| Scoped erasure | 142 | 157 | 219 | 91 |
| Opening, closing and the trial's own checks of the whole history | 142 | 157 | 251 | 76 |

### observedAtLimit

The same chats repeated under new identifiers up to Observe's default size limit, with a second project and a twin of it that reuses every identifier. Decides. 14885 events in 3 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 2.70 / 20.90 | 2.88 / 24.67 | 37.86 / 102 | 25.16 / 51.05 |
| Session reconstruction | 0.60 / 14.91 | 0.57 / 19.25 | 7.05 / 30.50 | 67.45 / 197 |
| Repeated-failure and recovery searches | 0.82 / 59.32 | 0.79 / 61.48 | 15.24 / 72.63 | 25.27 / 899 |
| Trajectory diffs | 0.65 / 4.24 | 0.73 / 6.45 | 7.21 / 22.51 | 111 / 371 |
| Cost rollups | 0.35 / 11.72 | 0.34 / 20.12 | 5.49 / 23.60 | 12.97 / 218 |
| Scoped erasure | 222 / 388 | 246 / 466 | 639 / 1343 | 1624 / 3963 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 7.59 | 12.80 | 107 | 129 |
| Import, events a second | 9842 | 8951 | 5107 | 4352 |
| Maintenance after the import ms | 13.26 | 15.20 | 81.38 | 765 |
| Close, reopen and answer ms | 2.57, 14.61 | 2.33, 17.13 | 7.02, 66.41 | 1088, 598 |
| Retention limit ms | 39.75 | 44.86 | 25.24 | 647 |
| Memory of the store MiB | 302 | 302 | 383 | 1024 |
| Memory of the trial's own process MiB | 121 | 121 | 121 | 390 |
| Disk MiB, ratio to the corpus | 44.9, 2.59 | 44.9, 2.59 | 14.9, 0.86 | 11.1, 0.64 |
| CPU seconds: import / live writes / reads | 1.17 / 0.49 / 0.76 | 1.17 / 0.49 / 0.75 | 2.49 / 3.72 / 1.86 | 1.86 / 8.19 / 22.26 |
| CPU seconds: maintenance / retention / erase | 0.01 / 0.02 / 0.13 | 0.01 / 0.02 / 0.14 | 0.06 / 0.02 / 0.52 | 0.63 / 0.63 / 1.50 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 106 | 107 | 223 | 134 |
| Maintenance after the import | 106 | 107 | 221 | 167 |
| Writes during a running chat | 112 | 112 | 283 | 159 |
| Session reconstruction | 231 | 230 | 344 | 307 |
| Searches | 225 | 224 | 332 | 319 |
| Trajectory diffs | 227 | 227 | 335 | 218 |
| Cost rollups | 227 | 227 | 324 | 218 |
| Questions that were declared unsupported | - | - | - | 1024 |
| Retention limit | 256 | 256 | 284 | 196 |
| Scoped erasure | 302 | 302 | 377 | 283 |
| Opening, closing and the trial's own checks of the whole history | 302 | 302 | 371 | 319 |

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
| Turn p50 / p95 ms | 112 / 326 | 136 / 311 | 152 / 357 | 146 / 395 |
| Added to a turn ms, median over rounds | 0.00 | 10.76 | 27.76 | 45.34 |
| Within the budget | yes | yes | yes | yes |
| Lost, refused or unsent events | 0 | 0 | 0 | 0 |
| CPU seconds of the host | 0.94 | 0.87 | 1.11 | 1.30 |
| Disk of Observe, KiB | 0 | 0 | 5048 | 5000 |
| Start TrajectDB ms | - | - | - | 36.00 |
| Wait for the last export ms | - | - | 0.00 | 26.00 |
| CPU seconds of TrajectDB | - | - | - | 0.20 |
| Peak memory of TrajectDB MiB | - | - | - | 54.00 |
| Disk of TrajectDB, KiB | - | - | - | 8316 |
| Erase until confirmed ms | - | - | 32.75 | 12645 |
| Teardown ms | - | - | 2.31 | 2110 |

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
| crossProjectLeak | crossProjectLeak: A reader of one project got something of another. | yes, 56 times, first liveWrites failedCall |
| unreportedUnsupported | unreportedUnsupported: It could not answer a question and had not said so before. | yes, 6 times, first costs costs |

## Conditions

- Commit 0df803d1d5d04fd9244d7d2bcab0ba24592c1f11, rules 5aabcf095f15af87, heldOut part
- Node v24.24.0, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 processors, Linux 6.18.44-fc-v5705, local
- 2 processors and 2048 MiB for each trial, 256 MiB for a store's cache, 8 rounds, 1392 s in all
- Load average before a trial: 5.94 at least, 8.06 median, 23.46 at most
- Cache: a new process and an empty data folder for each trial, 1 unmeasured pass, then 2 measured ones on a warm page cache. Result caches are off.
- Real model traces: none. FAB-41's live baseline hasn't run, so a stand-in answered in every observed chat. Set this to true only together with a held-out part from those runs.
- Teardown: 105 trial processes and 50 service ports, 0 left behind
