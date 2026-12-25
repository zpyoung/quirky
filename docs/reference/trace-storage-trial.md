# Trace storage trial

Which storage option is the simplest adequate one for agent trajectories on one host? This records a
comparison on synthetic data, made before any live history is collected.

**Result: SQLite stays the baseline.** It passed every gate and budget, and was the fastest option on
this corpus. DuckDB also passed, but was slower. TrajectDB 1.13.2 is rejected as tested, because its
audit log still holds an erased project's identifier.

This isn't an adoption decision and doesn't show that any option is fit for production. The
[workload comparison](#workload-comparison) decides that for each workload, also on observed traces.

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

## Workload comparison

FAB-70 compares the same three stores on six workloads: writes during a chat, session reconstruction,
searches, trajectory diffs, cost rollups and scoped erasure.

**Result: SQLite answers all of them. Nothing is adopted.** TrajectDB is deferred for every workload,
and DuckDB is restricted to offline use. It was measured on commit `0df803d1d5`, with the traces that
Observe stores since it keeps fingerprints of each request's context. The
[decision](../../config/scripts/trace-storage-trial/results/workloads/decision.md) gives the reason and
rollback path for each, and stands next to its
[report](../../config/scripts/trace-storage-trial/results/workloads/workload-report.md).

- **Traces.** Besides the corpus above, it uses chats that a real Pi-Bolt ran on FAB-41's tasks and on
  seeded long sessions, stored exactly as [Observe](trace-observation.md) sanitized them. A stand-in
  model answered, so they say nothing about how often real agents fail. Each request and file read has its
  context fingerprints, which Observe keeps apart. The
  [held-out part](../../config/scripts/trace-storage-trial/observed-traces/) decides, and its match IDs are
  pinned.
- **Rules.** Budgets and verdicts are in
  [`workload-rules.json`](../../config/scripts/trace-storage-trial/workload-rules.json), committed before
  the first measured run. That run failed on a search that TrajectDB refuses. The rules then declared it
  and changed no budget. A third run replaced the second, whose memory figure held the trial's own process
  and whose searches during writes weren't checked. The fourth and fifth use the traces that Observe stores
  now. The fourth ran on a busy machine and was inconclusive for one workload, so it was repeated once. The
  report of each run is kept, and the raw samples of the first, the third and the last.
- **Failures.** A wrong match, a lost event, something of another project, or an unsupported question
  that wasn't declared fails the run. This includes searches that run during a write, and the content of
  every event that is read back. Each run also injects six faults into SQLite, at least one of each class,
  and fails if one passes.
- **Cost of Observe.** The same chat runs with tracing off, local-only and exporting.

The adapter now also stores sessions, files and usage, and SQLite got indexes for them. The timings above
are from before that. The gates give the same results since.

It takes about 30 minutes and needs no account. `<pi-bolt 1.7.2>` is the program that
`config/scripts/pi-bolt-probe/download-pi-bolt-release.mjs` checks and unpacks. The workflow above runs
these steps as its second job:

```sh
cd config/scripts/trace-storage-trial
node observed-traces/capture-observed-traces.mjs --part heldOut --check --pi-bolt <pi-bolt 1.7.2>
node measure-observe-cost.mjs --pi-bolt <pi-bolt 1.7.2> --candidates /tmp/trace-candidates /tmp/observe-cost.json
node run-workload-comparison.mjs --observe /tmp/observe-cost.json /tmp/trace-candidates /tmp/workload-report
```

`--part tuning --rounds 1` is a dry run on other chats, about 3 minutes. Use it, not the held-out part, to
change a query or an index. It needs no `--observe` and exits with 0 unless the comparison fails. With
`--inject wrongMatch` it breaks SQLite on purpose and must exit with 1 and name that failure. The other
faults are in [`injected-faults.mjs`](../../config/scripts/trace-storage-trial/injected-faults.mjs).

`--check` captures a part again and fails when the pinned one no longer stands for what Observe records:

- a chat has more or fewer events or attempts of a kind, or another outcome or retry
- a request, a file read or a recall has more or fewer fingerprints of a kind
- a search, a diff or a cost rollup gives other counts
- the events, or all that Observe counts toward its size limit, take over 5% more or less space

Other words for an unknown value, or a small new field, don't fail it. It names what changed and prints the
commands that pin the part again. After a new held-out part, measure again too, because that part decides.

To replace the observed chats, for example with FAB-41's live runs, capture with `--save`, commit the new
part with its pins, and set `evidence.liveModelTraces` before measuring.
