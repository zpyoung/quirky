# Which trace history workloads justify TrajectDB

**Decision: none yet. SQLite answers every workload. TrajectDB stays what it is today, an export that is
off until a person turns it on.** DuckDB has no workload in which it is worth a second engine.

No trace here comes from a real model. FAB-41's live baseline with paid models hasn't run, so a stand-in
wrote every reply. The programs, the Observe path and the stored bytes are real. How often agents fail,
retry or recover is not, because a script decided it.

Measured on commit `0df803d1d5` with the traces that Observe stores there. No verdict and no budget
changed since the [run before those traces](../workloads-third-run/workload-report.md).

| Workload | SQLite | DuckDB | TrajectDB | What decided it for TrajectDB |
| --- | --- | --- | --- | --- |
| Writes during a running chat | keep | restrict | defer | The shared memory budget alone |
| Session reconstruction | keep | restrict | defer | Quirky's spans can't give the events back. Shared memory budget |
| Repeated-failure and recovery searches | keep | restrict | defer | 29 to 39 times as slow as SQLite and over budget. It refuses one search. Shared memory budget |
| Trajectory diffs | keep | restrict | defer | The shared memory budget alone |
| Cost rollups | keep | restrict | defer | The shared memory budget alone |
| Scoped erasure | keep | restrict | defer | Erased bytes stay on disk until its data folder is deleted. Shared memory budget |

The verdicts follow from [`workload-rules.json`](../../workload-rules.json) and the raw samples.
"Restrict" means correct and affordable, but not faster enough to replace SQLite. For DuckDB that leaves
offline analysis of a copy, not a product store.

**One refused search breaks the memory budget.** The budget is 512 MiB, and by rule it counts for every
workload. At Observe's default size limit TrajectDB's server peaked at 1,024 MiB while it tried and refused
the search for a success right after a failure. That is the server alone, without the trial's own process.
Everything else stayed below 350 MiB: 159 during live writes, 319 for the other searches, and 218 for
diffs and for cost rollups.

So live writes, diffs and cost rollups aren't deferred for anything they did themselves. If nobody asked
that search, all three would be "restrict", because TrajectDB is slower than SQLite in each. The other
three would still be deferred. SQLite answers either way.

## What was measured

From the [report](workload-report.md), [raw results](workload-results.json.gz), p95 in ms, the median
of eight rounds:

| Workload | SQLite | DuckDB | TrajectDB |
| --- | --- | --- | --- |
| Writes during a running chat | 6.0 / 18 | 43 / 77 | 38 / 48 |
| Session reconstruction | 23 / 15 | 35 / 26 | 74 / 142 |
| Repeated-failure and recovery searches | 8.0 / 23 | 27 / 49 | 316 / 684 |
| Trajectory diffs | 4.3 / 3.2 | 14 / 14 | 43 / 261 |
| Cost rollups | 1.0 / 7.1 | 10 / 11 | 30 / 184 |
| Scoped erasure | 36 / 229 | 135 / 685 | 426 / 1636 |

The first number is for the held-out chats as captured, 1,937 events. The second is for the same chats
repeated up to 32 MB, 14,885 events, which is the most that Observe keeps by default.

SQLite had the lowest median in every workload and corpus of this run. The nearest of its shared budgets
is still disk: its files are 2.59 times the size of the events, with 3 allowed.

**Why the disk figure fell from 2.94.** SQLite doesn't store an event in less space. The events got larger:
they now carry fingerprints of what stood in each request and file read. We took these out of the same
14,885 events and measured SQLite once more, in one round that isn't kept. The events shrank from 17.4 to
15.2 MiB, but the files stayed at 44.9 MiB, a ratio of 2.95. The fingerprints fill page space that is
unused without them: 6.0 MiB of the events table is free with them, and 8.1 without. So a project whose
events carry few of them has as little room under the budget of 3 as before.

**Correctness.** No store gave a wrong match, lost or changed an event, or showed another project's data.
This includes the searches that ran during a write, each of which had to give the answer from just before
that write or just after it. The negative control held: a failed command followed by the same tool with
other arguments was never taken for a retry.

**Noise.** Other work ran on the machine, with a load of 6 to 23 on four processors, 8 at the median. Two
identical SQLite arms ran in every round, and no workload was inconclusive. The order is reliable. The
exact milliseconds aren't.

## What Observe stores now

The chats were captured again after two changes to Observe. They hold the same 1,937 events, with the same
outcomes, retries and attempts. Each capture has new fingerprints, so the pinned match IDs are new too.

- **Fingerprints of the context.** Every model request and file read now says what stood in it, as
  fingerprints and sizes. A request's event grows from 1,241 to 1,770 bytes at the median, and all events by
  14%. Observe counts 7% more, so the default limit holds about 7% fewer events. It keeps the fingerprints
  apart from the events. The trial puts them back, because a store beside SQLite would need both.
- **Named reasons.** An unproven repeat and an unknown kind of change now have a name instead of a hash. No
  workload reads the reason.

Quirky doesn't export these fingerprints. So a question about them, such as why a request lost its cached
prompt, can only be asked of Observe's own SQLite.

## Earlier runs

All five runs used the same budgets. The first three used the traces from before the changes above.

The [first run](../workloads-first-run/workload-report.md) failed by the rules. At the size limit
TrajectDB refused the search for a success right after a failure, in every round, and nothing had
declared that. The query needs more than the 256 MiB that the server allows by default. It is now
declared unsupported, and that counts against the store. Also, a turn that the export slows beyond its
budget now defers live writes. Before, it failed the whole run.

The [second run](../workloads-second-run/workload-report.md) passed, but a review found three faults in it:

- Its memory figure for TrajectDB, 963 MiB, was that of the server and the trial's own process together.
- It never checked the answers of the searches that ran during live writes.
- It compared the IDs and revisions of a project's events, but not their content.

The [third run](../workloads-third-run/workload-report.md) fixed all three. It also asks the refused search
last, so that the memory it leaves behind isn't charged to other work. One more complete run came before
that last change. It isn't kept. It had the same verdicts, but on a busier machine TrajectDB's erasure took
2,048 ms, over its budget of 2,000.

The [fourth run](../workloads-fourth-run/workload-report.md) was the first with the new traces, at a load of
7 to 20. It passed, but two identical SQLite arms differed 1.56 times on session reconstruction, with 1.5
allowed. So that workload was inconclusive, and DuckDB was deferred there. TrajectDB's erasure took 2,004
ms, over its budget of 2,000. We decided on exactly one repeat before starting it, whatever it would say.
This run is that repeat.

Every other verdict was the same in all five runs. The second and the fourth are kept as reports only,
without their raw samples.

Quirky starts its own server with 512 MB for a query. In a single check outside the report, the search was
refused there too, and the server used 1.1 GB.

## Off, local-only and exporting

The same chat of 12 turns, eight rounds. The budget is 50 ms added to a turn.

| Measure | Local-only | Exporting |
| --- | --- | --- |
| Added to a turn, first run, ms | 17 | **55** |
| Added to a turn, second run, ms | 18 | 20 |
| Added to a turn, third run, ms | 21 | 28 |
| Added to a turn, fourth run, ms | 24 | 49 |
| Added to a turn, this run, ms | 28 | 45 |
| Lost, refused or unsent events, every run | 0 | 0 |
| Erase until confirmed, ms | 33 | 12,645 |
| Stop, ms | 2 | 2,110 |

The runs disagree on whether exporting fits, and the last two are just within the budget. In this one, the
two arms with tracing off differed by up to 51 ms in a round. Treat the cost of exporting as unproven. A
stand-in answers at once, so these turns take about 100 ms. A turn of a real model takes seconds.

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
| Bytes of an event, p95                           | 847       | 1,772    |
| Events with fingerprints of the context          | 0%        | 35.9%    |
| Share of the largest session                     | 2.3%      | 71.9%    |
| Model usage events                               | 12.9%     | 24.3%    |
| Calls linked to an earlier one as its retry      | 0.6%      | 6.5%     |
| Calls that carry a fingerprint of their arguments | 100%     | **0%**   |

**No ranking is reversed beyond the noise.** The closest pair is SQLite and DuckDB on cost rollups at the
size limit. DuckDB was 0.9 ms ahead in the first run, and 3.7 ms behind in this one.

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
  correct answers, not timed under load. The server took 54 MiB while it received one chat of 431 events,
  so its memory budget concerns searches over a full history, not a short export.
- SQLite and DuckDB run inside the trial's process, so their memory figures are what that whole process
  grew, the trial's own work included.
- A search for plain text misses a compressed copy, so "none left" is weaker than "in the write log".
