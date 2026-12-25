# Which trace history workloads justify TrajectDB

**Decision: none yet. SQLite answers every workload. TrajectDB stays what it is today, an export that is
off until a person turns it on.** DuckDB has no workload in which it is worth a second engine.

No trace here comes from a real model. FAB-41's live baseline with paid models hasn't run, so a
stand-in wrote every reply. The programs, the Observe path and the stored bytes are real. How often
agents fail, retry or recover is not, because a script decided it.

| Workload                               | SQLite | DuckDB   | TrajectDB | What decided it for TrajectDB                                      |
| -------------------------------------- | ------ | -------- | --------- | ------------------------------------------------------------------ |
| Writes during a running chat           | keep   | restrict | defer     | Memory. The export's cost to a turn isn't settled                  |
| Session reconstruction                 | keep   | restrict | defer     | Memory. Quirky's spans can't give the events back                  |
| Repeated-failure and recovery searches | keep   | restrict | defer     | Memory, 19 to 45 times as slow as SQLite, refuses one search       |
| Trajectory diffs                       | keep   | restrict | defer     | Memory                                                             |
| Cost rollups                           | keep   | restrict | defer     | Memory                                                             |
| Scoped erasure                         | keep   | restrict | defer     | Memory. Erased bytes stay on disk until its data folder is deleted |

The verdicts follow from [`workload-rules.json`](../../workload-rules.json) and the raw samples.
"Memory" is the shared budget of 512 MiB. TrajectDB took 963 MiB at Observe's default size limit,
and 272 MiB on the held-out chats as captured. "Restrict" means correct and affordable, but not
faster enough to replace SQLite. For DuckDB that leaves offline analysis of a copy, not a product store.

## What was measured

From the [report](workload-report.md), [raw results](workload-results.json.gz), p95 in ms, the median
of eight rounds:

| Workload                               | SQLite     | DuckDB     | TrajectDB   |
| -------------------------------------- | ---------- | ---------- | ----------- |
| Writes during a running chat           | 7.3 / 25   | 41 / 83    | 30 / 47     |
| Session reconstruction                 | 25 / 19    | 26 / 27    | 80 / 133    |
| Repeated-failure and recovery searches | 7.7 / 37   | 21 / 50    | 348 / 705   |
| Trajectory diffs                       | 3.6 / 3.1  | 10 / 13    | 39 / 254    |
| Cost rollups                           | 0.9 / 10   | 6.6 / 14   | 24 / 186    |
| Scoped erasure                         | 42 / 262   | 119 / 660  | 380 / 1885  |

The first number is for the held-out chats as captured, 1,937 events. The second is for the same chats
repeated up to 32 MB, 16,458 events, which is the most that Observe keeps by default.

SQLite had the lowest median in every workload and corpus of this run. It is close to one budget: its
files are 2.94 times the size of the events, with 3 allowed.

**Correctness.** No store gave a wrong match, lost an event or showed another project's data. The
negative control held: a failed command followed by the same tool with other arguments was never taken
for a retry.

**Noise.** Other work ran on the machine, with a load of 3 to 13 on four processors. Two identical
SQLite arms ran in every round, and no workload was inconclusive. An earlier complete run with less load
gave the same verdicts. The order is reliable. The exact milliseconds aren't.

## The first run failed

The [first measured run](../workloads-first-run/workload-report.md) failed by the rules. At the size
limit TrajectDB refused the search for a success right after a failure, in every round, and nothing had
declared that. The query needs more than the 256 MiB that the server allows by default.

The search is now declared unsupported, and that counts against the store. Two more things changed before
the second run, and no budget did:

- A turn that the export slows beyond its budget defers live writes. Before, it failed the whole run.
- A result keeps the text of an error, and the report lists the order of the stores.

Quirky starts its own server with 512 MB for a query. In a single check outside the report, the search
was refused there too, and the server used 1.1 GB.

## Off, local-only and exporting

The same chat of 12 turns, eight rounds. The budget is 50 ms added to a turn.

| Measure                                       | Local-only | Exporting |
| --------------------------------------------- | ---------- | --------- |
| Added to a turn, first run, ms                | 17         | **55**    |
| Added to a turn, second run, ms               | 18         | 20        |
| Lost, refused or unsent events, both runs     | 0          | 0         |
| Erase until confirmed, ms                     | 29         | 12,793    |
| Stop, ms                                      | 1          | 2,086     |

The two runs disagree on whether exporting fits. In the second run, the two arms with tracing off differed
by up to 45 ms in a round. Treat the cost of exporting as unproven. A stand-in answers at once, so these
turns take about 130 ms. A turn of a real model takes seconds.

## Erased bytes

This looked for 200 of the erased trace's fingerprints as plain text in every file.

| Store                              | After its documented reclaim | What removes them                        |
| ---------------------------------- | ---------------------------- | ---------------------------------------- |
| Observe's own SQLite               | none left                    | Quirky's erase                           |
| SQLite in the trial                | none left                    | `VACUUM` and a truncated write log       |
| DuckDB in the trial                | none left                    | a checkpoint and a copy into a new file  |
| TrajectDB, trial's own tables      | in the audit log             | nothing but deleting the data folder     |
| TrajectDB, spans Quirky exported   | in the write log and audit log | nothing but deleting the data folder   |

For exported spans, the write log `wal_00000001.log` moves to `wal_archive` on a restart and keeps the
bytes. `OPTIMIZE` and `VACUUM` don't change that, and Quirky's own key may not run them.

So a person who erases a project's traces gets that from SQLite and not from TrajectDB. That alone rules
out TrajectDB as the only copy, or as a store that is on by default. The bytes are redacted
fingerprints, counts and times, not prompts.

## Synthetic against observed

| Measure                                          | Synthetic | Observed |
| ------------------------------------------------ | --------- | -------- |
| Bytes of an event, p50                           | 700       | 1,026    |
| Share of the largest session                     | 2.3%      | 71.9%    |
| Model usage events                               | 12.9%     | 24.3%    |
| Calls linked to an earlier one as its retry      | 0.6%      | 6.5%     |
| Calls that carry a fingerprint of their arguments | 100%     | **0%**   |

**No ranking is reversed beyond the noise.** In the first run DuckDB's cost rollup was 0.9 ms ahead of
SQLite's at the size limit, and in the second it was 3.7 ms behind.

The last row matters more than the timings. Observe doesn't store a fingerprint of a call's arguments,
so only the retry link says that two calls were the same. "Find every repeat of this exact call" works on
the synthetic corpus and can't be asked of a real trace, in any store. A check that is run again after
a fix isn't linked either, because Pi-Bolt can't prove that it's a repeat.

## Rollback

Nothing was switched, so nothing has to be rolled back. To leave TrajectDB on a host that exports to it:

1. Run `quirky observe enable --project <project>` without `--export-to`, so that Observe keeps only its
   own history.
2. Run `quirky observe erase --project <project> --yes` if the history should go too, while TrajectDB
   still runs.
3. Run `quirky trajectory-store disable`, then delete its data folder. Only this removes the bytes.

Observe's SQLite file has every event within its limits, so no history is lost.

## When to decide again

- FAB-41's live baseline has run. Capture a new held-out part from it and set `liveModelTraces`. Until
  then the rules can't return "adopt".
- TrajectDB can trim its write log and audit log, or run without them.
- Observe has to keep far more than 32 MB, or answer across many hosts.

## Limits

- Linux x64 only. Quirky ships on macOS.
- One generator wrote every observed chat. The corpus at the size limit repeats them, so its
  distributions add nothing new.
- TrajectDB was timed through the trial's tables, as in FAB-177. The spans it's built for were checked for
  correct answers, not timed under load. The server took 56 MiB while it received one chat of 431 events,
  so its memory budget concerns searches over a full history, not a short export.
- A search for plain text misses a compressed copy, so "none left" is weaker than "in the write log".
