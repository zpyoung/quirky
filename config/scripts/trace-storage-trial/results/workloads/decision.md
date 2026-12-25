# Which trace history workloads justify TrajectDB

**Decision: none yet. SQLite answers every workload. TrajectDB stays what it is today, an export that is
off until a person turns it on.** DuckDB has no workload in which it is worth a second engine.

No trace here comes from a real model. FAB-41's live baseline with paid models hasn't run, so a
stand-in wrote every reply. The programs, the Observe path and the stored bytes are real. How often
agents fail, retry or recover is not, because a script decided it.

| Workload | SQLite | DuckDB | TrajectDB | What decided it for TrajectDB |
| --- | --- | --- | --- | --- |
| Writes during a running chat | keep | restrict | defer | The shared memory budget alone |
| Session reconstruction | keep | restrict | defer | Quirky's spans can't give the events back. Shared memory budget |
| Repeated-failure and recovery searches | keep | restrict | defer | 24 to 43 times as slow as SQLite and over budget. It refuses one search. Shared memory budget |
| Trajectory diffs | keep | restrict | defer | The shared memory budget alone |
| Cost rollups | keep | restrict | defer | The shared memory budget alone |
| Scoped erasure | keep | restrict | defer | Erased bytes stay on disk until its data folder is deleted. Shared memory budget |

The verdicts follow from [`workload-rules.json`](../../workload-rules.json) and the raw samples.
"Restrict" means correct and affordable, but not faster enough to replace SQLite. For DuckDB that leaves
offline analysis of a copy, not a product store.

**One refused search breaks the memory budget.** The budget is 512 MiB, and by rule it counts for every
workload. At Observe's default size limit TrajectDB's server peaked at 878 MiB while it tried and refused
the search for a success right after a failure. That is the server alone, without the trial's own process.
Everything else stayed below 350 MiB: 175 during live writes, 345 for the other searches, and 321 for
diffs and for cost rollups.

So live writes, diffs and cost rollups aren't deferred for anything they did themselves. If nobody asked
that search, all three would be "restrict", because TrajectDB is slower than SQLite in each. The other
three would still be deferred. SQLite answers either way.

## What was measured

From the [report](workload-report.md), [raw results](workload-results.json.gz), p95 in ms, the median
of eight rounds:

| Workload | SQLite | DuckDB | TrajectDB |
| --- | --- | --- | --- |
| Writes during a running chat | 6.7 / 20 | 41 / 71 | 43 / 41 |
| Session reconstruction | 25 / 14 | 30 / 23 | 81 / 137 |
| Repeated-failure and recovery searches | 7.4 / 26 | 19 / 52 | 319 / 637 |
| Trajectory diffs | 3.4 / 2.8 | 9.4 / 12 | 43 / 173 |
| Cost rollups | 0.9 / 10 | 7.5 / 11 | 25 / 151 |
| Scoped erasure | 38 / 239 | 125 / 584 | 389 / 1575 |

The first number is for the held-out chats as captured, 1,937 events. The second is for the same chats
repeated up to 32 MB, 16,458 events, which is the most that Observe keeps by default.

SQLite had the lowest median in every workload and corpus of this run. It is close to one budget: its
files are 2.94 times the size of the events, with 3 allowed.

**Correctness.** No store gave a wrong match, lost or changed an event, or showed another project's data.
This includes the searches that ran during a write, each of which had to give the answer from just before
that write or just after it. The negative control held: a failed command followed by the same tool with
other arguments was never taken for a retry.

**Noise.** Other work ran on the machine, with a load of 2 to 10 on four processors. Two identical
SQLite arms ran in every round, and no workload was inconclusive. The order is reliable. The exact
milliseconds aren't.

## Earlier runs

The [first run](../workloads-first-run/workload-report.md) failed by the rules. At the size limit
TrajectDB refused the search for a success right after a failure, in every round, and nothing had
declared that. The query needs more than the 256 MiB that the server allows by default. It is now
declared unsupported, and that counts against the store. Also, a turn that the export slows beyond its
budget now defers live writes. Before, it failed the whole run.

The [second run](../workloads-second-run/workload-report.md) passed, but a review found three faults in it:

- Its memory figure for TrajectDB, 963 MiB, was that of the server and the trial's own process together.
- It never checked the answers of the searches that ran during live writes.
- It compared the IDs and revisions of a project's events, but not their content.

This run fixes all three. It also asks the refused search last, so that the memory it leaves behind isn't
charged to other work. One more complete run came before that last change. It isn't kept. It had the same
verdicts, but on a busier machine TrajectDB's erasure took 2,048 ms, over its budget of 2,000.

Every run gave the same verdicts, and no budget changed. Quirky starts its own server with 512 MB for a
query. In a single check outside the report, the search was refused there too, and the server used 1.1 GB.

## Off, local-only and exporting

The same chat of 12 turns, eight rounds. The budget is 50 ms added to a turn.

| Measure | Local-only | Exporting |
| --- | --- | --- |
| Added to a turn, first run, ms | 17 | **55** |
| Added to a turn, second run, ms | 18 | 20 |
| Added to a turn, this run, ms | 21 | 28 |
| Lost, refused or unsent events, every run | 0 | 0 |
| Erase until confirmed, ms | 24 | 13,020 |
| Stop, ms | 1 | 2,112 |

The runs disagree on whether exporting fits. In this one, the two arms with tracing off differed by up to
24 ms in a round. Treat the cost of exporting as unproven. A stand-in answers at once, so these turns
take about 100 ms. A turn of a real model takes seconds.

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

**No ranking is reversed beyond the noise.** The closest pair is SQLite and DuckDB on cost rollups at the
size limit. DuckDB was 0.9 ms ahead in the first run, and 1.1 ms behind in this one.

The last row matters more than the timings. Observe doesn't store a fingerprint of a call's arguments,
so only the retry link says that two calls were the same. "Find every repeat of this exact call" works on
the synthetic corpus and can't be asked of a real trace, in any store. A check that is run again after
a fix isn't linked either, because Pi-Bolt can't prove that it's a repeat.

## Rollback

Nothing was switched, so nothing has to be rolled back. To leave TrajectDB on a host that exports to it:

1. Run `quirky observe status --project <project>` and note its limits, workspaces, branches and held-out
   workspaces.
2. Run `quirky observe enable --project <project>` with a flag for each of them again: `--max-days`,
   `--max-mb`, `--workspace`, `--branch` and `--hold-out`. Leave out only `--export-to trajectdb`.
3. Run `quirky observe erase --project <project> --yes` if the history should go too, while TrajectDB
   still runs.
4. Run `quirky trajectory-store disable`, then delete its data folder. Only this removes the bytes.

**Step 2 replaces every earlier setting.** Without `--max-days` and `--max-mb` the limits fall back to 14
days and 32 MB, and Observe removes older history at once. Without `--hold-out` it starts to collect those
workspaces, and without `--workspace` or `--branch` it collects from every workspace or branch.

With the same settings, no history is lost: Observe's SQLite file already has every event within its
limits. New events go into a new collection, whose fingerprints can't be matched to the old ones.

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
- SQLite and DuckDB run inside the trial's process, so their memory figures are what that whole process
  grew, the trial's own work included.
- A search for plain text misses a compressed copy, so "none left" is weaker than "in the write log".
