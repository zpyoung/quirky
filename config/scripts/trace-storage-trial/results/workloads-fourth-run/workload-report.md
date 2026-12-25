# Trace workload comparison report

Written by `workload-report.mjs` from `workload-results.json.gz`. Do not edit it.

The comparison holds: no wrong match, lost event, leak or undeclared unsupported question, and every round finished.

## Verdicts

| Workload | sqlite | duckdb | trajectdb |
| --- | --- | --- | --- |
| Writes during a running chat | keep | restrict | defer |
| Session reconstruction | keep (inconclusive) | defer (inconclusive) | defer (inconclusive) |
| Repeated-failure and recovery searches | keep | restrict | defer |
| Trajectory diffs | keep | restrict | defer |
| Cost rollups | keep | restrict | defer |
| Scoped erasure | keep | restrict | defer |

- adopt: Within every budget, enough faster than SQLite, and shown on traces of a real model.
- restrict: Within every budget but not enough faster. It may stay an export that a person turns on. SQLite answers.
- defer: Over a budget, inconclusive, incomplete, or enough faster but only on stand-in traces. SQLite answers.
- keep: The fallback, which stays wherever nothing is adopted.

### Why

- Writes during a running chat, duckdb: not enough faster than SQLite (0.297 times as fast, -59.672 ms saved)
- Writes during a running chat, trajectdb: storeRssMiB 1059.5 on observedAtLimit (most in declaredUnsupported, 160 in liveWrites)
- Session reconstruction, sqlite: two identical arms differ 1.563 times on observed
- Session reconstruction, duckdb: two identical arms differ 1.563 times on observed
- Session reconstruction, trajectdb: storeRssMiB 1059.5 on observedAtLimit (most in declaredUnsupported, 319.5 in reconstruction); Quirky's own export can't answer it: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.; two identical arms differ 1.563 times on observed
- Repeated-failure and recovery searches, duckdb: not enough faster than SQLite (0.592 times as fast, -21.867 ms saved)
- Repeated-failure and recovery searches, trajectdb: storeRssMiB 1059.5 on observedAtLimit (most in declaredUnsupported, 321 in search); it refuses bashSuccessNext; p95 329.551 ms on observed, over 100; p95 814.344 ms on observedAtLimit, over 100
- Trajectory diffs, duckdb: not enough faster than SQLite (0.248 times as fast, -13.713 ms saved)
- Trajectory diffs, trajectdb: storeRssMiB 1059.5 on observedAtLimit (most in declaredUnsupported, 306 in diff)
- Cost rollups, duckdb: not enough faster than SQLite (1 times as fast, -0.715 ms saved)
- Cost rollups, trajectdb: storeRssMiB 1059.5 on observedAtLimit (most in declaredUnsupported, 306 in costs)
- Scoped erasure, duckdb: not enough faster than SQLite (0.345 times as fast, -503.517 ms saved)
- Scoped erasure, trajectdb: storeRssMiB 1059.5 on observedAtLimit (most in declaredUnsupported, 301 in erasure); erased identifiers stay in data/audit/siem_audit.jsonl; p95 2003.733 ms on observedAtLimit, over 2000

Declared unsupported, trajectdb, bashSuccessNext: At Observe's default size limit it needs more than the 256 MiB that TrajectDB allows a query by default, so the server refuses it. SQLite and DuckDB answer it within the same limit.

### Without the declared questions

What the verdict of a store would be if nobody asked it a question that it declared unsupported. It decides nothing.

- Writes during a running chat, trajectdb: restrict, not enough faster than SQLite
- Session reconstruction, trajectdb: defer, Quirky's own export can't answer it: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.; two identical arms differ 1.563 times on observed
- Repeated-failure and recovery searches, trajectdb: defer, p95 329.551 ms on observed, over 100; p95 814.344 ms on observedAtLimit, over 100
- Trajectory diffs, trajectdb: restrict, not enough faster than SQLite
- Cost rollups, trajectdb: restrict, not enough faster than SQLite
- Scoped erasure, trajectdb: defer, erased identifiers stay in data/audit/siem_audit.jsonl; p95 2003.733 ms on observedAtLimit, over 2000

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
| Writes during a running chat | sqlite 7.18, trajectdb 47.45, duckdb 50.58 | sqlite 7.43, trajectdb 42.43, duckdb 56.36 | sqlite 27.41, trajectdb 50.79, duckdb 84.00 |
| Session reconstruction | sqlite 2.22, duckdb 8.78, trajectdb 36.36 | sqlite 29.70, duckdb 41.68, trajectdb 63.90 | sqlite 24.86, duckdb 33.86, trajectdb 194 |
| Repeated-failure and recovery searches | sqlite 8.93, duckdb 27.75, trajectdb 197 | sqlite 8.04, duckdb 29.14, trajectdb 330 | sqlite 40.19, duckdb 52.55, trajectdb 814 |
| Trajectory diffs | sqlite 0.68, duckdb 10.35, trajectdb 65.83 | sqlite 4.36, duckdb 15.69, trajectdb 46.76 | sqlite 5.57, duckdb 18.78, trajectdb 281 |
| Cost rollups | sqlite 2.29, duckdb 7.71, trajectdb 42.94 | sqlite 0.95, duckdb 6.75, trajectdb 34.84 | sqlite 11.05, duckdb 12.92, trajectdb 176 |
| Scoped erasure | sqlite 128, duckdb 271, trajectdb 1071 | sqlite 45.50, duckdb 198, trajectdb 541 | sqlite 258, duckdb 783, trajectdb 2004 |

### Stores that change places between two corpora

None beyond the noise. A pair within it can still stand in another order above.

## Measurements

### synthetic

FAB-177's generated corpus. Reported, never decisive. 11674 events in 4 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 1.52 / 7.90 | 1.44 / 7.56 | 29.27 / 54.86 | 25.51 / 48.31 |
| Session reconstruction | 0.77 / 2.18 | 0.76 / 1.70 | 4.00 / 9.16 | 21.96 / 42.04 |
| Repeated-failure and recovery searches | 4.29 / 9.64 | 4.05 / 8.16 | 16.34 / 28.65 | 82.99 / 200 |
| Trajectory diffs | 0.40 / 0.78 | 0.39 / 0.79 | 5.69 / 11.04 | 44.16 / 72.16 |
| Cost rollups | 0.93 / 3.07 | 0.94 / 2.04 | 4.37 / 8.45 | 28.14 / 45.78 |
| Scoped erasure | 125 / 146 | 116 / 151 | 262 / 438 | 1042 / 1694 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 8.57 | 10.20 | 187 | 151 |
| Import, events a second | 11847 | 12070 | 5071 | 3097 |
| Maintenance after the import ms | 8.85 | 11.79 | 74.75 | 448 |
| Close, reopen and answer ms | 0.82, 4.06 | 0.80, 3.98 | 7.50, 44.12 | 1064, 258 |
| Retention limit ms | 4.29 | 4.79 | 11.54 | 370 |
| Memory of the store MiB | 167 | 168 | 259 | 161 |
| Memory of the trial's own process MiB | 101 | 101 | 101 | 296 |
| Disk MiB, ratio to the corpus | 16.0, 1.44 | 16.0, 1.44 | 6.8, 0.61 | 9.7, 0.87 |
| CPU seconds: import / live writes / reads | 0.98 / 0.17 / 0.54 | 0.98 / 0.18 / 0.53 | 2.57 / 2.75 / 2.48 | 2.54 / 2.17 / 13.12 |
| CPU seconds: maintenance / retention / erase | 0.01 / 0.00 / 0.07 | 0.01 / 0.00 / 0.07 | 0.06 / 0.01 / 0.20 | 0.35 / 0.33 / 0.82 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 91 | 91 | 172 | 108 |
| Maintenance after the import | 79 | 78 | 168 | 130 |
| Writes during a running chat | 81 | 81 | 236 | 127 |
| Session reconstruction | 83 | 83 | 247 | 142 |
| Searches | 83 | 83 | 259 | 142 |
| Trajectory diffs | 83 | 83 | 245 | 142 |
| Cost rollups | 83 | 83 | 238 | 142 |
| Questions that were declared unsupported | - | - | - | - |
| Retention limit | 141 | 140 | 154 | 127 |
| Scoped erasure | 165 | 166 | 174 | 161 |
| Opening, closing and the trial's own checks of the whole history | 167 | 168 | 257 | 154 |

### observed

The held-out chats as they were captured. Decides. 1937 events in 2 projects, the last 83 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 2.49 / 7.90 | 2.79 / 9.87 | 29.52 / 61.19 | 24.89 / 43.66 |
| Session reconstruction | 0.63 / 25.82 | 0.68 / 29.65 | 7.04 / 35.33 | 19.66 / 63.38 |
| Repeated-failure and recovery searches | 1.49 / 8.32 | 1.56 / 10.06 | 16.65 / 28.64 | 34.10 / 328 |
| Trajectory diffs | 1.09 / 5.69 | 1.06 / 7.05 | 8.55 / 19.89 | 27.17 / 70.49 |
| Cost rollups | 0.67 / 1.03 | 0.66 / 3.04 | 4.32 / 11.17 | 16.17 / 43.59 |
| Scoped erasure | 45.48 / 56.55 | 52.01 / 61.63 | 189 / 235 | 541 / 1144 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 11.60 | 12.84 | 188 | 170 |
| Import, events a second | 6255 | 5305 | 2537 | 2613 |
| Maintenance after the import ms | 2.34 | 2.17 | 31.56 | 132 |
| Close, reopen and answer ms | 0.34, 2.73 | 0.39, 2.71 | 8.72, 61.49 | 1043, 166 |
| Retention limit ms | 6.57 | 4.81 | 15.82 | 182 |
| Memory of the store MiB | 157 | 156 | 262 | 144 |
| Memory of the trial's own process MiB | 76 | 76 | 76 | 258 |
| Disk MiB, ratio to the corpus | 5.9, 2.60 | 5.9, 2.60 | 4.5, 2.00 | 8.8, 3.91 |
| CPU seconds: import / live writes / reads | 0.13 / 0.17 / 0.26 | 0.13 / 0.17 / 0.26 | 0.27 / 1.95 / 1.01 | 0.25 / 1.24 / 3.52 |
| CPU seconds: maintenance / retention / erase | 0.00 / 0.00 / 0.02 | 0.00 / 0.00 / 0.02 | 0.01 / 0.01 / 0.11 | 0.09 / 0.16 / 0.38 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 38 | 38 | 120 | 48 |
| Maintenance after the import | 38 | 38 | 123 | 61 |
| Writes during a running chat | 43 | 44 | 173 | 56 |
| Session reconstruction | 112 | 111 | 239 | 75 |
| Searches | 111 | 111 | 227 | 76 |
| Trajectory diffs | 111 | 111 | 236 | 75 |
| Cost rollups | 111 | 111 | 235 | 75 |
| Questions that were declared unsupported | - | - | - | 144 |
| Retention limit | 140 | 139 | 208 | 77 |
| Scoped erasure | 157 | 156 | 232 | 89 |
| Opening, closing and the trial's own checks of the whole history | 157 | 156 | 262 | 76 |

### observedAtLimit

The same chats repeated under new identifiers up to Observe's default size limit, with a second project and a twin of it that reuses every identifier. Decides. 14885 events in 3 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 3.15 / 26.83 | 3.78 / 32.18 | 41.79 / 99.00 | 31.11 / 53.29 |
| Session reconstruction | 0.67 / 24.86 | 0.67 / 25.22 | 7.56 / 37.68 | 86.57 / 196 |
| Repeated-failure and recovery searches | 0.84 / 49.34 | 1.01 / 62.55 | 19.76 / 69.29 | 23.22 / 881 |
| Trajectory diffs | 0.64 / 5.35 | 0.82 / 7.74 | 8.65 / 22.56 | 162 / 393 |
| Cost rollups | 0.42 / 13.49 | 0.45 / 19.46 | 5.35 / 14.05 | 15.30 / 185 |
| Scoped erasure | 255 / 304 | 263 / 502 | 774 / 1440 | 1917 / 2303 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 11.64 | 13.28 | 171 | 172 |
| Import, events a second | 6555 | 6668 | 4288 | 3666 |
| Maintenance after the import ms | 26.11 | 25.11 | 88.30 | 826 |
| Close, reopen and answer ms | 3.33, 18.80 | 4.18, 19.93 | 10.13, 88.47 | 1058, 785 |
| Retention limit ms | 45.76 | 48.78 | 24.28 | 792 |
| Memory of the store MiB | 303 | 302 | 387 | 1060 |
| Memory of the trial's own process MiB | 121 | 121 | 122 | 392 |
| Disk MiB, ratio to the corpus | 44.9, 2.59 | 44.9, 2.59 | 14.8, 0.85 | 11.1, 0.64 |
| CPU seconds: import / live writes / reads | 1.24 / 0.51 / 0.81 | 1.26 / 0.53 / 0.81 | 2.56 / 3.86 / 2.01 | 2.00 / 8.81 / 23.69 |
| CPU seconds: maintenance / retention / erase | 0.01 / 0.03 / 0.14 | 0.02 / 0.03 / 0.14 | 0.07 / 0.02 / 0.53 | 0.64 / 0.65 / 1.58 |

| Largest memory of the store MiB, median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Import | 107 | 107 | 226 | 134 |
| Maintenance after the import | 107 | 107 | 219 | 167 |
| Writes during a running chat | 112 | 112 | 276 | 160 |
| Session reconstruction | 231 | 228 | 337 | 320 |
| Searches | 224 | 222 | 330 | 321 |
| Trajectory diffs | 226 | 224 | 328 | 306 |
| Cost rollups | 226 | 224 | 318 | 306 |
| Questions that were declared unsupported | - | - | - | 1060 |
| Retention limit | 256 | 254 | 286 | 198 |
| Scoped erasure | 303 | 302 | 387 | 301 |
| Opening, closing and the trial's own checks of the whole history | 303 | 302 | 368 | 321 |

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
| Turn p50 / p95 ms | 105 / 185 | 105 / 184 | 135 / 322 | 139 / 266 |
| Added to a turn ms, median over rounds | 0.00 | 4.47 | 24.43 | 48.92 |
| Within the budget | yes | yes | yes | yes |
| Lost, refused or unsent events | 0 | 0 | 0 | 0 |
| CPU seconds of the host | 0.89 | 0.84 | 1.09 | 1.29 |
| Disk of Observe, KiB | 0 | 0 | 4128 | 5112 |
| Start TrajectDB ms | - | - | - | 37.48 |
| Wait for the last export ms | - | - | 0.00 | 1.04 |
| CPU seconds of TrajectDB | - | - | - | 0.20 |
| Peak memory of TrajectDB MiB | - | - | - | 55.00 |
| Disk of TrajectDB, KiB | - | - | - | 8316 |
| Erase until confirmed ms | - | - | 23.70 | 12834 |
| Teardown ms | - | - | 0.91 | 2100 |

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
- 2 processors and 2048 MiB for each trial, 256 MiB for a store's cache, 8 rounds, 1415 s in all
- Load average before a trial: 7.21 at least, 10.58 median, 19.67 at most
- Cache: a new process and an empty data folder for each trial, 1 unmeasured pass, then 2 measured ones on a warm page cache. Result caches are off.
- Real model traces: none. FAB-41's live baseline hasn't run, so a stand-in answered in every observed chat. Set this to true only together with a held-out part from those runs.
- Teardown: 105 trial processes and 50 service ports, 0 left behind
