# Trace workload comparison report

Written by `workload-report.mjs` from `workload-results.json`. Do not edit it.

**The comparison failed.**

- unreportedUnsupported: trajectdb on observedAtLimit in round 1, 3 times, first search bashSuccessNext
- unreportedUnsupported: trajectdb on observedAtLimit in round 2, 3 times, first search bashSuccessNext
- unreportedUnsupported: trajectdb on observedAtLimit in round 3, 3 times, first search bashSuccessNext
- unreportedUnsupported: trajectdb on observedAtLimit in round 4, 3 times, first search bashSuccessNext
- unreportedUnsupported: trajectdb on observedAtLimit in round 5, 3 times, first search bashSuccessNext
- unreportedUnsupported: trajectdb on observedAtLimit in round 6, 3 times, first search bashSuccessNext
- unreportedUnsupported: trajectdb on observedAtLimit in round 7, 3 times, first search bashSuccessNext
- unreportedUnsupported: trajectdb on observedAtLimit in round 8, 3 times, first search bashSuccessNext
- exporting adds 54.91 ms to a turn, over 50.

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

- Writes during a running chat, duckdb: not enough faster than SQLite (0.293 times as fast, -47.463 ms saved)
- Writes during a running chat, trajectdb: storeRssMiB 897.5 on observedAtLimit
- Session reconstruction, duckdb: not enough faster than SQLite (0.63 times as fast, -8.102 ms saved)
- Session reconstruction, trajectdb: storeRssMiB 897.5 on observedAtLimit; Quirky's own export can't answer it: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.
- Repeated-failure and recovery searches, duckdb: not enough faster than SQLite (0.562 times as fast, -19.947 ms saved)
- Repeated-failure and recovery searches, trajectdb: storeRssMiB 897.5 on observedAtLimit; p95 305.994 ms on observed, over 100; p95 611.495 ms on observedAtLimit, over 100
- Trajectory diffs, duckdb: not enough faster than SQLite (0.287 times as fast, -7.637 ms saved)
- Trajectory diffs, trajectdb: storeRssMiB 897.5 on observedAtLimit
- Cost rollups, duckdb: not enough faster than SQLite (1 times as fast, 1.412 ms saved)
- Cost rollups, trajectdb: storeRssMiB 897.5 on observedAtLimit
- Scoped erasure, duckdb: not enough faster than SQLite (0.418 times as fast, -361.648 ms saved)
- Scoped erasure, trajectdb: storeRssMiB 897.5 on observedAtLimit; erased identifiers stay in data/audit/siem_audit.jsonl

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

### Stores that change places between two corpora

None beyond the noise.

## Measurements

### synthetic

FAB-177's generated corpus. Reported, never decisive. 11674 events in 4 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 1.16 / 5.27 | 1.23 / 5.93 | 28.08 / 48.57 | 14.94 / 39.72 |
| Session reconstruction | 0.74 / 1.55 | 0.73 / 1.20 | 3.67 / 9.61 | 16.64 / 28.15 |
| Repeated-failure and recovery searches | 3.81 / 7.57 | 3.65 / 7.50 | 15.00 / 27.09 | 66.94 / 163 |
| Trajectory diffs | 0.36 / 0.70 | 0.36 / 0.72 | 5.39 / 10.56 | 23.06 / 48.01 |
| Cost rollups | 0.87 / 1.39 | 0.86 / 1.12 | 4.43 / 9.53 | 19.16 / 30.89 |
| Scoped erasure | 103 / 124 | 103 / 139 | 230 / 390 | 815 / 1412 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 8.18 | 6.92 | 137 | 123 |
| Import, events a second | 16936 | 17240 | 5596 | 5249 |
| Maintenance after the import ms | 8.14 | 8.12 | 67.75 | 334 |
| Close, reopen and answer ms | 0.67, 3.63 | 0.67, 3.72 | 8.68, 45.96 | 1068, 207 |
| Retention limit ms | 3.99 | 4.34 | 9.09 | 330 |
| Memory of the store MiB | 100 | 100 | 242 | 367 |
| Disk MiB, ratio to the corpus | 16.0, 1.44 | 16.0, 1.44 | 6.8, 0.61 | 9.7, 0.87 |
| CPU seconds: import / live writes / reads | 0.83 / 0.15 / 0.79 | 0.84 / 0.16 / 0.77 | 2.52 / 2.94 / 2.70 | 2.27 / 2.09 / 12.33 |
| CPU seconds: maintenance / retention / erase | 0.01 / 0.00 / 0.06 | 0.01 / 0.00 / 0.06 | 0.06 / 0.01 / 0.20 | 0.35 / 0.31 / 0.80 |

### observed

The held-out chats as they were captured. Decides. 1937 events in 2 projects, the last 80 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 2.15 / 7.26 | 2.09 / 7.26 | 23.39 / 39.90 | 15.38 / 37.15 |
| Session reconstruction | 0.54 / 18.47 | 0.57 / 18.30 | 3.78 / 24.02 | 14.60 / 54.28 |
| Repeated-failure and recovery searches | 1.38 / 7.63 | 1.31 / 7.57 | 12.74 / 19.83 | 27.29 / 306 |
| Trajectory diffs | 0.73 / 3.42 | 0.72 / 3.01 | 5.60 / 10.85 | 19.67 / 43.42 |
| Cost rollups | 0.47 / 1.08 | 0.48 / 0.94 | 3.31 / 8.37 | 14.21 / 27.21 |
| Scoped erasure | 35.31 / 56.26 | 35.88 / 51.92 | 113 / 181 | 349 / 504 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 8.57 | 11.17 | 111 | 106 |
| Import, events a second | 9362 | 8257 | 4030 | 4490 |
| Maintenance after the import ms | 1.79 | 2.08 | 20.09 | 88.48 |
| Close, reopen and answer ms | 0.39, 2.57 | 0.36, 2.65 | 5.08, 39.19 | 1037, 118 |
| Retention limit ms | 5.38 | 5.60 | 6.76 | 138 |
| Memory of the store MiB | 106 | 109 | 243 | 272 |
| Disk MiB, ratio to the corpus | 5.9, 2.98 | 5.9, 2.98 | 4.0, 2.03 | 8.8, 4.45 |
| CPU seconds: import / live writes / reads | 0.11 / 0.15 / 0.54 | 0.11 / 0.15 / 0.56 | 0.26 / 1.88 / 1.26 | 0.21 / 1.09 / 3.53 |
| CPU seconds: maintenance / retention / erase | 0.00 / 0.00 / 0.02 | 0.00 / 0.00 / 0.02 | 0.01 / 0.01 / 0.10 | 0.07 / 0.16 / 0.36 |

### observedAtLimit

The same chats repeated under new identifiers up to Observe's default size limit, with a second project and a twin of it that reuses every identifier. Decides. 16458 events in 3 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 2.67 / 21.40 | 2.69 / 21.45 | 32.63 / 69.66 | 15.21 / 39.97 |
| Session reconstruction | 0.54 / 14.89 | 0.55 / 16.76 | 5.85 / 23.77 | 67.74 / 139 |
| Repeated-failure and recovery searches | 0.76 / 35.83 | 0.78 / 42.26 | 14.60 / 48.68 | 15.93 / 731 |
| Trajectory diffs | 0.57 / 3.84 | 0.60 / 2.83 | 6.71 / 12.24 | 113 / 190 |
| Cost rollups | 0.33 / 8.04 | 0.33 / 11.22 | 4.26 / 11.55 | 9.73 / 172 |
| Scoped erasure | 240 / 293 | 243 / 266 | 596 / 679 | 1468 / 2168 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 6.66 | 8.45 | 164 | 137 |
| Import, events a second | 9961 | 10019 | 5583 | 6174 |
| Maintenance after the import ms | 14.45 | 15.83 | 66.94 | 609 |
| Close, reopen and answer ms | 2.40, 17.79 | 2.32, 15.96 | 5.07, 68.68 | 1058, 607 |
| Retention limit ms | 41.49 | 41.96 | 24.33 | 613 |
| Memory of the store MiB | 286 | 296 | 342 | 898 |
| Disk MiB, ratio to the corpus | 49.4, 2.94 | 49.4, 2.94 | 14.1, 0.84 | 11.2, 0.66 |
| CPU seconds: import / live writes / reads | 1.32 / 0.49 / 1.31 | 1.35 / 0.51 / 1.34 | 2.71 / 3.96 / 2.46 | 1.92 / 9.01 / 24.44 |
| CPU seconds: maintenance / retention / erase | 0.01 / 0.03 / 0.15 | 0.02 / 0.03 / 0.15 | 0.06 / 0.02 / 0.52 | 0.69 / 0.67 / 1.63 |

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

The same chat of 12 turns in Pi-Bolt 1.7.2, against a stand-in model, over 8 rounds. The median of a round's turns is compared with the disabled arm's in the same round. The median difference must stay within addedTurnMs, and no event may be lost, refused or left unsent.

| Measure | disabled | disabled-control | local-only | exporting |
| --- | --- | --- | --- | --- |
| Turn p50 / p95 ms | 111 / 211 | 118 / 227 | 138 / 284 | 166 / 338 |
| Added to a turn ms, median over rounds | 0.00 | -1.42 | 16.62 | 54.91 |
| Lost, refused or unsent events | 0 | 0 | 0 | 0 |
| CPU seconds of the host | 0.87 | 0.91 | 1.14 | 1.35 |
| Disk of Observe, KiB | 0 | 0 | 3988 | 5044 |
| Start TrajectDB ms | - | - | - | 58.85 |
| Wait for the last export ms | - | - | 0.00 | 27.34 |
| CPU seconds of TrajectDB | - | - | - | 0.20 |
| Peak memory of TrajectDB MiB | - | - | - | 56.00 |
| Disk of TrajectDB, KiB | - | - | - | 8316 |
| Erase until confirmed ms | - | - | 34.04 | 12121 |
| Teardown ms | - | - | 1.74 | 2109 |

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

| Fault put into the fallback | What it means | Failed the comparison |
| --- | --- | --- |
| wrongMatch | It gave another answer than the reference. | yes, 12 times, first search retriedToSuccess |
| lostEvent | An event that it acknowledged is missing. | yes, 3 times, first history everything |
| crossProjectLeak | A reader of one project got something of another. | yes, 39 times, first search failedCall |
| unreportedUnsupported | It could not answer a question and had not said so before. | yes, 6 times, first costs costs |

## Conditions

- Commit 81966d6fa759e68121e2cd6fa07d623fdc135828, rules 63af50a5d09259a8, heldOut part
- Node v24.24.0, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 processors, Linux 6.18.44-fc-v5705, local
- 2 processors and 2048 MiB for each trial, 256 MiB for a store's cache, 8 rounds, 1027 s in all
- Load average before a trial: 1.48 at least, 4.40 median, 8.20 at most
- Cache: a new process and an empty data folder for each trial, 1 unmeasured pass, then 2 measured ones on a warm page cache. Result caches are off.
- Real model traces: none. FAB-41's live baseline hasn't run, so a stand-in answered in every observed chat. Set this to true only together with a held-out part from those runs.
- Teardown: 103 trial processes and 50 service ports, 0 left behind
