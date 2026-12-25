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

- Writes during a running chat, duckdb: not enough faster than SQLite (0.285 times as fast, -59.182 ms saved)
- Writes during a running chat, trajectdb: storeRssMiB 962.5 on observedAtLimit
- Session reconstruction, duckdb: not enough faster than SQLite (0.878 times as fast, -3.736 ms saved)
- Session reconstruction, trajectdb: storeRssMiB 962.5 on observedAtLimit; Quirky's own export can't answer it: A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back.
- Repeated-failure and recovery searches, duckdb: not enough faster than SQLite (0.692 times as fast, -13.287 ms saved)
- Repeated-failure and recovery searches, trajectdb: storeRssMiB 962.5 on observedAtLimit; it refuses bashSuccessNext; p95 348.201 ms on observed, over 100; p95 704.596 ms on observedAtLimit, over 100
- Trajectory diffs, duckdb: not enough faster than SQLite (0.253 times as fast, -9.029 ms saved)
- Trajectory diffs, trajectdb: storeRssMiB 962.5 on observedAtLimit
- Cost rollups, duckdb: not enough faster than SQLite (1 times as fast, -3.13 ms saved)
- Cost rollups, trajectdb: storeRssMiB 962.5 on observedAtLimit
- Scoped erasure, duckdb: not enough faster than SQLite (0.395 times as fast, -406.499 ms saved)
- Scoped erasure, trajectdb: storeRssMiB 962.5 on observedAtLimit; erased identifiers stay in data/audit/siem_audit.jsonl

Declared unsupported, trajectdb, bashSuccessNext: At Observe's default size limit it needs more than the 256 MiB that TrajectDB allows a query by default, so the server refuses it. SQLite and DuckDB answer it within the same limit.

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
| Writes during a running chat | sqlite 6.17, trajectdb 34.06, duckdb 52.71 | sqlite 7.30, trajectdb 30.21, duckdb 41.01 | sqlite 25.02, trajectdb 46.64, duckdb 82.64 |
| Session reconstruction | sqlite 3.03, duckdb 9.45, trajectdb 28.48 | sqlite 25.23, duckdb 26.36, trajectdb 79.61 | sqlite 18.69, duckdb 26.82, trajectdb 133 |
| Repeated-failure and recovery searches | sqlite 8.07, duckdb 29.03, trajectdb 174 | sqlite 7.68, duckdb 20.77, trajectdb 348 | sqlite 36.75, duckdb 49.57, trajectdb 705 |
| Trajectory diffs | sqlite 0.81, duckdb 10.95, trajectdb 46.56 | sqlite 3.55, duckdb 10.19, trajectdb 38.91 | sqlite 3.07, duckdb 12.54, trajectdb 254 |
| Cost rollups | sqlite 1.33, duckdb 6.84, trajectdb 29.56 | sqlite 0.86, duckdb 6.59, trajectdb 24.25 | sqlite 9.95, duckdb 13.68, trajectdb 186 |
| Scoped erasure | sqlite 117, duckdb 247, trajectdb 895 | sqlite 41.53, duckdb 119, trajectdb 380 | sqlite 262, duckdb 660, trajectdb 1885 |

### Stores that change places between two corpora

None beyond the noise. A pair within it can still stand in another order above.

## Measurements

### synthetic

FAB-177's generated corpus. Reported, never decisive. 11674 events in 4 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 1.40 / 6.25 | 1.45 / 6.91 | 30.39 / 55.95 | 17.61 / 43.74 |
| Session reconstruction | 0.79 / 3.16 | 0.79 / 3.17 | 4.03 / 9.36 | 17.63 / 31.23 |
| Repeated-failure and recovery searches | 4.07 / 8.76 | 3.93 / 9.09 | 16.18 / 29.45 | 71.93 / 175 |
| Trajectory diffs | 0.38 / 0.88 | 0.38 / 0.96 | 5.67 / 10.94 | 29.75 / 57.69 |
| Cost rollups | 0.91 / 1.69 | 0.89 / 2.32 | 4.30 / 8.05 | 20.53 / 40.51 |
| Scoped erasure | 115 / 157 | 111 / 142 | 247 / 307 | 877 / 1167 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 9.75 | 9.18 | 149 | 133 |
| Import, events a second | 14822 | 13765 | 5115 | 3836 |
| Maintenance after the import ms | 9.71 | 11.44 | 72.15 | 379 |
| Close, reopen and answer ms | 0.70, 3.97 | 0.77, 3.75 | 8.23, 59.40 | 1073, 203 |
| Retention limit ms | 4.40 | 4.12 | 13.03 | 332 |
| Memory of the store MiB | 95 | 94 | 242 | 384 |
| Disk MiB, ratio to the corpus | 16.0, 1.44 | 16.0, 1.44 | 6.9, 0.62 | 9.7, 0.87 |
| CPU seconds: import / live writes / reads | 0.88 / 0.16 / 0.82 | 0.90 / 0.17 / 0.80 | 2.63 / 2.90 / 2.83 | 2.57 / 2.22 / 13.21 |
| CPU seconds: maintenance / retention / erase | 0.01 / 0.00 / 0.07 | 0.01 / 0.00 / 0.06 | 0.06 / 0.01 / 0.20 | 0.37 / 0.33 / 0.82 |

### observed

The held-out chats as they were captured. Decides. 1937 events in 2 projects, the last 80 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 2.15 / 7.45 | 2.28 / 7.88 | 23.98 / 43.40 | 16.76 / 36.01 |
| Session reconstruction | 0.56 / 24.11 | 0.58 / 20.33 | 4.24 / 23.16 | 17.89 / 64.09 |
| Repeated-failure and recovery searches | 1.47 / 7.69 | 1.48 / 7.74 | 13.13 / 22.06 | 29.79 / 334 |
| Trajectory diffs | 0.93 / 4.54 | 0.85 / 4.01 | 6.24 / 11.34 | 21.44 / 47.57 |
| Cost rollups | 0.50 / 1.15 | 0.43 / 0.95 | 4.23 / 8.79 | 15.01 / 34.83 |
| Scoped erasure | 40.32 / 79.31 | 36.62 / 42.07 | 117 / 156 | 350 / 545 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 12.65 | 10.10 | 132 | 113 |
| Import, events a second | 8785 | 7496 | 3942 | 3821 |
| Maintenance after the import ms | 1.64 | 2.54 | 18.37 | 97.14 |
| Close, reopen and answer ms | 0.37, 2.84 | 0.38, 2.55 | 5.09, 43.00 | 1050, 120 |
| Retention limit ms | 4.99 | 5.47 | 9.32 | 135 |
| Memory of the store MiB | 108 | 104 | 245 | 272 |
| Disk MiB, ratio to the corpus | 5.9, 2.99 | 5.9, 2.98 | 4.0, 2.03 | 8.8, 4.45 |
| CPU seconds: import / live writes / reads | 0.12 / 0.16 / 0.56 | 0.11 / 0.15 / 0.56 | 0.25 / 1.95 / 1.27 | 0.21 / 1.13 / 3.80 |
| CPU seconds: maintenance / retention / erase | 0.00 / 0.00 / 0.02 | 0.00 / 0.00 / 0.02 | 0.01 / 0.01 / 0.10 | 0.07 / 0.17 / 0.37 |

### observedAtLimit

The same chats repeated under new identifiers up to Observe's default size limit, with a second project and a twin of it that reuses every identifier. Decides. 16458 events in 3 projects, the last 100 deliveries written live.

| p50 / p95 ms, all samples | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Writes during a running chat | 3.06 / 27.30 | 3.08 / 25.02 | 38.32 / 91.15 | 23.18 / 47.71 |
| Session reconstruction | 0.58 / 19.52 | 0.61 / 21.22 | 7.08 / 28.03 | 71.33 / 144 |
| Repeated-failure and recovery searches | 0.83 / 56.41 | 0.87 / 42.90 | 17.47 / 56.29 | 18.79 / 821 |
| Trajectory diffs | 0.63 / 4.39 | 0.71 / 5.70 | 7.94 / 16.21 | 123 / 285 |
| Cost rollups | 0.37 / 12.64 | 0.40 / 20.09 | 5.18 / 15.82 | 11.10 / 199 |
| Scoped erasure | 250 / 346 | 268 / 317 | 656 / 937 | 1782 / 3629 |

| Median over rounds | sqlite | sqlite-control | duckdb | trajectdb |
| --- | --- | --- | --- | --- |
| Open an empty store ms | 10.04 | 11.14 | 213 | 187 |
| Import, events a second | 7828 | 8246 | 4665 | 5306 |
| Maintenance after the import ms | 18.79 | 17.01 | 82.79 | 762 |
| Close, reopen and answer ms | 2.55, 17.50 | 2.72, 22.84 | 7.14, 70.13 | 1107, 643 |
| Retention limit ms | 44.82 | 54.23 | 22.32 | 693 |
| Memory of the store MiB | 296 | 296 | 356 | 963 |
| Disk MiB, ratio to the corpus | 49.4, 2.94 | 49.4, 2.94 | 14.5, 0.86 | 11.2, 0.66 |
| CPU seconds: import / live writes / reads | 1.39 / 0.53 / 1.40 | 1.40 / 0.54 / 1.39 | 2.77 / 3.97 / 2.53 | 2.04 / 9.59 / 25.55 |
| CPU seconds: maintenance / retention / erase | 0.02 / 0.03 / 0.15 | 0.02 / 0.03 / 0.15 | 0.06 / 0.02 / 0.53 | 0.73 / 0.72 / 1.86 |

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
| Turn p50 / p95 ms | 135 / 244 | 132 / 249 | 158 / 311 | 149 / 343 |
| Added to a turn ms, median over rounds | 0.00 | -8.83 | 18.30 | 20.23 |
| Within the budget | yes | yes | yes | yes |
| Lost, refused or unsent events | 0 | 0 | 0 | 0 |
| CPU seconds of the host | 0.81 | 0.90 | 1.12 | 1.24 |
| Disk of Observe, KiB | 0 | 0 | 3972 | 4188 |
| Start TrajectDB ms | - | - | - | 45.85 |
| Wait for the last export ms | - | - | 0.00 | 26.29 |
| CPU seconds of TrajectDB | - | - | - | 0.18 |
| Peak memory of TrajectDB MiB | - | - | - | 56.00 |
| Disk of TrajectDB, KiB | - | - | - | 8312 |
| Erase until confirmed ms | - | - | 29.23 | 12793 |
| Teardown ms | - | - | 0.90 | 2086 |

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

- Commit 4e2fc1cfcbe09defa50c27eadba54f303d8fffb3, rules cd5fb9c3fb54d60f, heldOut part
- Node v24.24.0, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 processors, Linux 6.18.44-fc-v5705, local
- 2 processors and 2048 MiB for each trial, 256 MiB for a store's cache, 8 rounds, 1188 s in all
- Load average before a trial: 3.14 at least, 5.94 median, 12.64 at most
- Cache: a new process and an empty data folder for each trial, 1 unmeasured pass, then 2 measured ones on a warm page cache. Result caches are off.
- Real model traces: none. FAB-41's live baseline hasn't run, so a stand-in answered in every observed chat. Set this to true only together with a held-out part from those runs.
- Teardown: 103 trial processes and 50 service ports, 0 left behind
