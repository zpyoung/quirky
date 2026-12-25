# Run History subscription experiment

Benchmarks Run History's cursor reads, a small native subscription, three Chord modules (FAB-129) and
the shipped live run provider (FAB-148) on one deterministic workload. The rules, the limits of the method and the decision are in
[the benchmark document](../../../docs/architecture/run-history-subscription-benchmark.md).

Nothing here ships. Chord is pinned in this folder's own `package-lock.json`, outside the app's
workspace and lockfile, and the first gate fails if any other code or manifest in the repository names it, except the
[Pi Durable plugin](../../../plugins/pi-durable/README.md), which has a lockfile of its own too.

## Run it

`Run History subscription experiment` runs on every pull request that changes this folder, the live run
code that it measures or [its workflow](../../../.github/workflows/run-history-subscriptions.yml). Once the workflow is on
`main`, you can also dispatch it:

```sh
gh workflow run run-history-subscriptions.yml -R zpyoung/quirky --ref your-branch
gh run download <run id> -R zpyoung/quirky -n run-history-subscriptions
```

Repository rules keep benchmarks in CI, so don't run `npm run experiment` on a development Mac.

The `run-history-subscriptions` artifact holds:

| File                | Content                                                                          |
| ------------------- | -------------------------------------------------------------------------------- |
| `measurements.json` | Environment, gates, every trial with raw latencies, aggregates and rule outcomes |
| `workload-<n>.json` | The exact seeded runs, timeline and expected final state for each size           |
| `summary.md`        | The job summary                                                                  |

## How a run works

1. Rebuild each dataset and compare it with the digest in `fixtures/run-history-workloads.json`.
2. Put every arm through the gates in `src/checks`. One failure stops the job before any timing.
3. Measure bundles, Hermes compatibility and source size.
4. Run five timed rounds. Each trial is a new process that replays once to warm up and once to
   measure. Rounds start with a different arm each time.
5. Apply `decision-criteria.json`.

If a trial crashes, the job fails and `measurements.json` keeps what finished, with the error in
`failure` and no decisions.

Links, timers, latency and coalescing run on a virtual clock, so bytes, refreshes and reads repeat
exactly.
CPU and heap are real. A change's latency is its simulated time plus the measured compute that served it.

## The live run arm

`live-run` is not a model. `src/arms/live-run-host.ts` puts the app's live resource host between the
Pipelines provider and Run History's own worker and panel code, and only the processes are left out. It
adds gates of its own in `src/checks/live-sharing-checks.ts`: two panels share each read, a late cost
reaches both, and a reader without costs can't tell that one changed.

`cursor-visible-run` re-reads only the visible run through `runs.get`, so the provider is also compared
with the same amount of work done the older way.

## Change the dataset

Edit `src/workload/run-history-workload.ts`, then update the committed digests:

```sh
node config/experiments/run-history-subscriptions/write-workload-fixtures.mjs
```

A new dataset is a new benchmark. Don't compare its numbers with an earlier run's.

## Remove it

Delete this folder and its workflow. Nothing else refers to them except the benchmark document.
