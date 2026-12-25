# Trace storage trial

Which storage option is the simplest adequate one for agent trajectories on one host? This records a
comparison on synthetic data, made before any live history is collected.

**Result: SQLite stays the baseline.** It passed every gate and budget, and was the fastest option on
this corpus. DuckDB also passed, but was slower. TrajectDB 1.13.2 is rejected as tested, because its
audit log still holds an erased project's identifier.

This isn't an adoption decision and doesn't show that any option is fit for production. FAB-70 decides
on workload, retention and adoption.

## How it was decided

The gates, metric, budgets and replacement rule are in
[`decision-rules.json`](../../config/scripts/trace-storage-trial/decision-rules.json). They were
committed before any candidate was run and haven't changed since. In short:

- One failed gate rejects a candidate: losing an event, crossing a grant, failing to erase, or a wrong
  match, including the same tool called with other arguments.
- The metric is the 95th percentile latency of one pattern query. The budget is 100 ms.
- A less simple option replaces a simpler one only if it is at least twice as fast, saves at least
  20 ms, and beats the noise in every round.
- An inconclusive run leaves the simplest option that passed the gates in place.

The [corpus](../../config/scripts/trace-storage-trial/trial-corpus.mjs) is generated from the trajectory
contract. Four scopes reuse the same run, call and operation identifiers. They hold concurrent tools,
forks, retries, duplicates, conflicting revisions, lost deliveries and a near-match for each pattern.
Its digest and expected records are
[pinned](../../config/scripts/trace-storage-trial/pinned-corpus.json). A reference matcher in plain
JavaScript, checked against the records the generator planted, decides what is correct.

All candidates run the same adapter and the same SQL. Each trial gets a new process and data folder, two
processors, 1 GiB of memory, two warmup passes and ten measured passes. There are eight rounds, in a
balanced order. A second SQLite arm measures the noise.

## What it measured

From the [full report](../../config/scripts/trace-storage-trial/results/trial-report.md) and
[raw samples](../../config/scripts/trace-storage-trial/results/trial-results.json), 11,674 events:

| Measure                                 | SQLite 3.54.1 | DuckDB 2.0.1 | TrajectDB 1.13.2       |
| --------------------------------------- | ------------- | ------------ | ---------------------- |
| Result                                  | adequate      | adequate     | rejected, `erasedText` |
| Pattern query p50 / p95, ms             | 5.8 / 9.7     | 19.7 / 32.7  | 89 / 208 (over budget) |
| Accept a batch of 256, p95, ms          | 21.1          | 66.2         | 85                     |
| Erase one scope and reclaim, median, ms | 95            | 268          | 845                    |
| Peak memory of the process tree, MiB    | 153           | 333          | 352                    |
| Disk, MiB                               | 14.1          | 5.5          | 9.4                    |
| Installed size, MiB                     | 0             | 94           | 116                    |

No candidate dropped an event, returned a wrong match from the adapter's queries, or lost an acknowledged
batch when its processes were killed.

**Noise.** The machine was shared, with a load of 2 to 6 on four processors. The two identical SQLite arms
differed by a factor of 1.05 at the median and 1.49 at most. The rules call a run inconclusive above
1.5 at the median. Two earlier complete runs on a busier machine, before fixes to the trial's checks,
reached the same outcome with 1.23 and 1.33 at the median. SQLite had the lowest p95 in every round of all
three, so the order is reliable and the exact milliseconds aren't.

## Reported separately, not as gates

- **Engine-enforced grants.** SQLite and DuckDB have no roles, so only the adapter's filter keeps projects
  apart. TrajectDB's row policies hid other projects without that filter.
- **Built-in trajectory operator.** SQLite and DuckDB have none. TrajectDB's has no way to name a
  step's arguments, so it can't ask whether the same call failed twice. Of the four other questions put
  to it and its `spans` table, picked to find faults, three got a wrong answer: it matches tool names by
  substring, it mixes projects that reuse a trace ID, and a correlated subquery returned a wrong row.
  The adapter uses custom tables and plain SQL instead, so none of this counted against it.

## Findings to carry into an adapter

All three failed `erasedText` in a functional check before any timing. SQLite and DuckDB pass after the
rebuilds below. TrajectDB still fails after its delete, optimize and vacuum steps.
The files are scanned right after the erase, before a later read can name the erased project again.

- **SQLite:** `secure_delete` left an erased identifier in a page. A `VACUUM` after the erase removed it.
- **DuckDB:** a checkpoint left erased identifiers in column statistics. Copying the database into a new
  file removed them.
- **TrajectDB:** the audit log under the data folder stores the text of each query, including the project
  identifier. We found no option that turns it off. An adapter could store opaque project keys instead.
  Even without this gate, the candidate is over the query and history budgets.

## Limits

- Linux x64 only. Quirky ships on macOS, where nothing here was run.
- One small corpus, one writer and no concurrent readers. A column store can overtake SQLite on larger data.
- TrajectDB was measured through custom tables, not the `spans` table it's built for.
- Killing a process doesn't test a power failure.
- The `erasedText` gate looks for plain text, so it can miss a compressed copy.
- Counts of skipped, rejected and conflicting events live in memory. A product adapter must store them.
- Nothing stops a late delivery from adding events to an erased scope again.

## Run it again

It needs Linux x64 and Node 24, takes 12 to 14 minutes, and doesn't start Quirky, read a real history or
use a credential. The report lists the product files that read or write a trajectory. In the committed run
there were none. Since then the optional [trajectory store](trajectory-store.md) was added. It is off by
default, and a chat reaches it only through [Observe](trace-observation.md) after a person allowed it.

```sh
node config/scripts/trace-storage-trial/install-candidates.mjs /tmp/trace-candidates
node config/scripts/trace-storage-trial/run-trace-storage-trial.mjs /tmp/trace-candidates /tmp/trace-report
```

The first command only unpacks pinned archives and runs no install script. It fails on a wrong digest.
Without it, the trial covers SQLite alone, which is the local fallback, and lists the other two as
unavailable, with the reason.

The second command fails if SQLite fails a gate, no candidate is usable, or a process, port or file is left
behind. With `--require-candidates` it also fails unless every candidate finished every round. The
[Trace storage trial](../../.github/workflows/trace-storage-trial.yml) workflow uses that flag on a
disposable runner and uploads the report. An inconclusive run doesn't fail, so read the outcome.

FAB-70 can reuse the corpus, gates and runner with its own workload and budgets.
