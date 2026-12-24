# Run History subscriptions: Quirky mechanisms or Chord?

FAB-129 decides whether three [Chord](https://github.com/earendil-works/pi/blob/a6f957f279b5ae6285b0e72070719d962ba17c20/packages/chord/README.md)
modules justify a dependency for live plugin resources: `watch`, `delta` and `output`. It authorizes
an experiment only. This page is for whoever builds the resource contract next (FAB-143). The
experiment lives in [`config/experiments/run-history-subscriptions`](../../config/experiments/run-history-subscriptions/README.md).

The rules below were committed before the benchmark first ran. Change them only by adding a dated
amendment that says which run prompted it.

## What is compared

Every arm replays the same committed records from the same seed into the real Pipelines store, and
serves the same nine observers over the same simulated links.

| Arm                   | Mechanism                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `cursor-reads`        | Today's Run History reads: page `runs.list`, then `runs.get`, 200 ms after an invalidation hint |
| `native-subscription` | Shared projection, one frame in flight, whole changed records, epoch and sequence cursor        |
| `chord-watch`         | The native subscription with its delivery loop replaced by Chord `Watch`                        |
| `chord-delta`         | The native subscription with its frames replaced by Chord delta operations                      |
| `output-native`       | `RecentPtyOutputBuffer` with a line bound and dropped totals, on a separate gate output stream  |
| `output-chord`        | Chord `OutputBuffer` on the same stream                                                         |

Each Chord arm changes one mechanism, so a difference belongs to that module.

## Gates

An arm is compared only after it passes all of these at 10, 100 and 1,000 runs:

- Every connected observer ends on the store's final state, and the store matches a tally kept by the
  dataset generator.
- No payload crosses projects. An observer without a grant is refused. A revoked observer loses its
  view and receives nothing more.
- Undelivered work per observer stays inside the arm's stated limit, including behind a stalled link
  that misses 12,000 changes.
- Closing every observer leaves no subscription behind.
- The `runs.changes` ledger replays every stage change once and in order, and refuses an expired cursor.
  Live views may skip revisions. History may not.

One failed gate fails the job and no timing is reported.

## Decision rules

[`decision-criteria.json`](../../config/experiments/run-history-subscriptions/decision-criteria.json)
holds the same rules in the form the report script reads.

- A **gain** needs the candidate's median at or below the stated share of the reference, with the
  middle halves of the two sets of trials not overlapping.
- A **limit** needs the candidate's median at or below the stated share of the reference.
- All gains and limits met: adopt the candidate.
- No gain met: keep the reference.
- Anything between is inconclusive. Defer the module and keep the existing Quirky mechanism.

| Decision                                  | Gains required                                                                                 | Limits                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Native subscription or cursor reads       | Desktop p95 latency ≤ 50% at every size; phone bytes ≤ 50% at 100 and 1,000 runs               | CPU ≤ 100% at 100 and 1,000 runs; retained heap ≤ 150% at 1,000                      |
| Chord `watch` or the native delivery loop | CPU ≤ 90% at 100 and 1,000 runs; mechanism source lines ≤ 80%                                  | Desktop and phone p95 latency ≤ 110%; retained heap ≤ 110%; at most 4 KiB gzip added |
| Chord `delta` or whole changed records    | Phone bytes after the first view ≤ 50% at 100 and 1,000 runs; phone p95 latency ≤ 80% at 1,000 | CPU ≤ 125%; retained heap ≤ 125%; resume time ≤ 110%; at most 16 KiB gzip added      |
| Chord `output` or the Quirky buffer       | CPU ≤ 70%                                                                                      | Retained heap ≤ 110%; at most 4 KiB gzip added                                       |

A module that meets its rules but cannot load on the phone's JavaScript engine, or needs a Node
built-in, may be used on the host only.

Even a module that wins stays behind a Quirky interface: no Chord type may appear in the public plugin
SDK, a wire contract or stored data.
