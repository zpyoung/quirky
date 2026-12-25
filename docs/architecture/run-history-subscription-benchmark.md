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

## Limits of the method

- Links are simulated and all nine observers share one process, so phone CPU, radio behaviour,
  encryption and transport compression are not measured. Compression would narrow a byte gain.
- `cursor-reads` is a favourable reading of today's panel. Nothing publishes the `history.invalidated`
  hint the panel listens for, so the panel really refreshes on demand. The arm supplies that hint,
  reads 100 runs a page instead of 25 and never overlaps refreshes. It loads every page, where the
  panel waits for "Load more runs".
- Compute adds to a change's latency but does not delay the simulated schedule. A busy arm would look
  worse on a loaded host.
- CPU covers the whole replay except store commits, so it includes the simulated clock and every
  observer's decoding. That work is the same in kind for every arm and pulls CPU ratios towards 100%.
- Repeats use one seed. They measure runner noise, not variation between workloads.

One finding needs no benchmark: `runs.changes` cannot replace re-reading the list. A late cost
correction writes no run event and does not advance the run's revision, so a reader that follows only
that cursor keeps the old cost. A live resource needs its own change position that covers costs.

## Compatibility and cost, read from the source

These come from Chord 1.11.0, the version at the pinned revision. The job repeats the engine and size
checks and puts them in its summary.

- **Package.** `@earendil-works/chord` is on npm under MIT and brings `pi-schema` and `pi-telemetry` at
  the same exact version. The tarball has no licence text, so shipping it means adding the notice from
  the Pi repository.
- **React Native.** The `hermes-compiler` version the phone app uses refuses private class fields,
  which all three modules use, so the app's bundler must lower them. `watch` also
  calls `Promise.withResolvers`, and `output` creates a `TextEncoder` and `TextDecoder` when it loads.
- **Packaged headless.** Chord needs Node 22.19 or newer. Quirky packages Node 24. The three modules
  import no Node built-in.
- **Schema translation.** `watch` and `output` carry Quirky values unchanged. `delta` replaces records
  with path operations, so `exportedRunSummarySchema` can no longer check a frame. The receiver would
  have to apply it first and validate the result. Its path dictionary is per connection, so two
  observers cannot share an encoded frame.
- **Grants.** No module knows about them. The host must filter before it diffs, and keep one delta
  stream per distinct set of visible fields. Changes to a record nobody was allowed or asked to see
  leave a gap, so that observer needs a snapshot to resume.
- **Removal.** Each module sits behind one file: `chord-watch-delivery.ts`, `chord-delta-frames.ts` or
  `chord-output-tail.ts`. Nothing is stored. Removing `delta` later would still need a negotiated
  frame version, because released phones would expect its operations.

## Results

No Chord module is adopted, and Run History keeps its cursor reads. The live resource contract
(FAB-143) uses native Quirky code and needs no new dependency.

- Source SHA: `eb7d8cb9faf460b89201f03cf1dec3786ac40b7a`
- Actions run: [51682841219](https://github.com/zpyoung/quirky/actions/runs/51682841219), five trials per
  arm on Node 24.24.0. All 119 gates passed. The raw measurements are in its
  `run-history-subscriptions` artifact.

| Decision              | Rule outcome | Decision                                          |
| --------------------- | ------------ | ------------------------------------------------- |
| `native-subscription` | Inconclusive | Defer. Keep cursor reads in the Run History panel |
| `watch`               | No gain met  | Use the native delivery loop                      |
| `delta`               | Inconclusive | Defer. Send whole changed records                 |
| `output`              | No gain met  | Use `RecentPtyOutputBuffer` with a line bound     |

Medians, reference first:

- **`native-subscription`** met its latency and CPU rules at every size. At 1,000 runs desktop p95 fell
  from 795.5 ms to 1.0 ms, and CPU from 1,964 ms to 302 ms. It missed two rules. Phone bytes at 100 runs
  were 52.6% of the reference (536.5 KiB to 282.4 KiB) against a limit of 50%. Retained heap at 1,000 runs
  was 165% (2,797 KiB to 4,609 KiB) against a limit of 150%.
- **`watch`** used more CPU than the native loop: 66.3 ms to 71.9 ms at 100 runs, and 301.6 ms to
  311.5 ms at 1,000. It also took more code, 38 lines against 26.
- **`delta`** met all its byte and phone latency rules. Phone bytes after the first view fell from
  405.1 KiB to 70.2 KiB at 1,000 runs. It cost 2.7 times the CPU there (301.6 ms to 827.8 ms) and 125.4%
  of the retained heap, and CPU at 100 runs was 159%. The limit for each is 125%.
- **`output`** used 147% of the native buffer's CPU (113.0 ms to 166.4 ms). It needed to use 70% or less.

Every module was also refused by the phone app's Hermes compiler as published, even after lowering to
ES2020.

### Rerun after the cost change

Pipelines later began matching usage to stages when it is read (FAB-207), so every read adds up the
whole project's sessions. Actions run
[51705027986](https://github.com/zpyoung/quirky/actions/runs/51705027986) repeated the benchmark on
`30a37cd90b08c5c4c44bf36d93ec6e4225394a30`. All 119 gates passed and every rule outcome above is the
same, but on different rules:

- **`native-subscription`** still misses phone bytes at 100 runs, 52.6%. It now also misses CPU there,
  162% (349.8 ms to 566.8 ms), because it reads the store more often. Retained heap at 1,000 runs met its
  limit, at 91%.
- **`delta`** now meets both CPU rules. It misses retained heap at 1,000 runs, 135% against 125%.
- CPU at 1,000 runs rose from 1,964 ms to 9,547 ms for cursor reads and from 302 ms to 7,171 ms for the
  native subscription. The two runs used different processors, which explains only a small part of this.

A change that moves Run History onto live subscriptions must first show that it meets the phone byte and
CPU rules at 100 runs, and that retained heap at 1,000 stays inside its limit.

### Where the missed rules stand

FAB-146 adds live run resources to the Pipelines plugin. It is opt-in, and Run History still reads by
cursor. The missed rules are **not** shown to be fixed, because nobody has measured this provider yet.

What the design settles without a measurement:

- A reader follows one open run, not the whole list. What it receives and holds depends on that run's
  stages, and not on how many runs the project has.
- The provider keeps nothing per reader. A read is answered from the database, and the host shares one
  view only within one plugin and one caller. Two phones on the same run cost two views and two reads.
- A change carries only the records that changed, and an open stage's checks and sessions are a separate
  resource that is read on request.

What still needs a benchmark run before Run History moves (FAB-148):

- Phone bytes at 100 runs, at most 50% of cursor reads. The list still pages by cursor, so its bytes count
  too.
- CPU at 100 runs, at most 100% of cursor reads.
- Retained heap at 1,000 runs, at most 150% of cursor reads, on the host, in the plugin worker and in the
  panel.

The experiment stays only for that check. Delete its folder and workflow once Run History uses live
subscriptions, or once that change has been dropped.
