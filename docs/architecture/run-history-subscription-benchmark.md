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

FAB-146 added live run resources to the Pipelines plugin, and FAB-148 made the Run History example able to
follow the run on screen through them. The list still pages by cursor. The amendment below adds that code to
this benchmark. Both measurements missed the CPU rule at 100 runs, so **live updates are off by default**
in Run History, behind a switch in the panel. Until a run meets every `live-run` rule, don't turn them on by
default, move other panels onto live runs or quote a CPU saving.

What the design settles without a measurement:

- A reader follows one open run, not the whole list. What following it costs depends on that run's stages,
  and not on how many runs the project has.
- The provider keeps nothing per reader. A read is answered from the database, and the host shares one
  view only within one plugin and one caller. Two phones on the same run cost two views and two reads.
- A change carries only the records that changed, and an open stage's checks and sessions are a separate
  resource that is read on request.

What a benchmark run must still show, against cursor reads: CPU at 100 runs, at most 100%. The other
`live-run` rules were met in the results below.

## Amendment, 25 December 2026 (FAB-148)

Prompted by run [51682841219](https://github.com/zpyoung/quirky/actions/runs/51682841219), where the native
subscription missed the phone byte rule at 100 runs and the heap rule at 1,000. The rerun above missed the
CPU rule at 100 runs instead of the heap rule. The amendment was written before the new arms ran once. No
earlier rule changes.

| New arm              | Mechanism                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `live-run`           | The shipped provider, live resource host, Run History worker commands and panel follower |
| `cursor-visible-run` | `cursor-reads`, except that the list is read once and a hint for another run is ignored  |

Both arms page the whole list once per connection and then keep only the inspected run current. A phone that
drops its connection loses its panel, so it starts again from nothing.

| Decision                                         | Gains required                                                                   | Limits                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `live-run` or `cursor-reads`                     | Phone bytes ≤ 50% at 100 and 1,000 runs                                          | CPU ≤ 100% at 100 and 1,000 runs; retained heap ≤ 150% at 1,000 |
| `live-run` or `cursor-visible-run` (attribution) | Desktop p95 latency ≤ 50% at every size; phone bytes ≤ 50% at 100 and 1,000 runs | The same                                                        |

The first decision answers every rule missed in either run, with its original limit. The second says how
much of a gain comes from the provider, and how much from reading less.

What to know before reading the numbers:

- **Less is kept current.** `cursor-reads` refreshes every row of the list. The new arms show other rows as
  they were when the list was read, as the panel does until someone refreshes it. The final-state gate
  checks the inspected run in full, and of the other rows only that they are there.
- **Latency covers the inspected run only** in the new arms. That is a different set of changes from
  `cursor-reads`, so the first decision has no latency rule. A change counts as shown once its stage details
  have arrived too.
- **Sharing.** The desktop windows belong to one owner and share each read. Every phone is a caller of its
  own, as on the real host.
- **Idle time counts.** Every replay now runs for 60 seconds after its last change, because a waiting call
  costs bytes even when nothing changes.
- **Heap** covers the host, the plugin worker's state and all nine panels in one process, as for the other
  arms. The memory of the separate plugin processes is not in it, and neither is their message passing.
- **Timers are simulated.** The app's timers follow the benchmark's clock. The time that a shared read took is
  added to every observer that gets its frame.

Four gates are new. Once every observer has vanished, no timer may be left after the host's lease. The other
three apply to `live-run`: two panels must share each read of a run, a late cost must reach both, and a
reader without cost access must get no cost and no sign that one changed.

### First run of the new arms

Actions run [51776117951](https://github.com/zpyoung/quirky/actions/runs/51776117951) stopped before
measuring. At 1,000 runs, both phones that reconnected were missing the runs that had changed while the list
was being read. The list is sorted by last change, so those runs had moved above the pages still to come. The
shipped panel had the same gap when someone loaded more runs.

The panel now looks at the top of the list again after it loads more, and `live-run` reads its list with the
panel's own code. That adds at least one page to a list of more than 100 runs. No rule or gate changed.

### Results of the new arms

Actions run [51778765236](https://github.com/zpyoung/quirky/actions/runs/51778765236) measured
`e377f8ed9127984b010ad192ec411cffbbdea802`. All gates passed.

| `live-run` against `cursor-reads` | Runs  | Reference   | Live run    | Share  | Limit | Met |
| --------------------------------- | ----- | ----------- | ----------- | ------ | ----- | --- |
| Phone bytes                       | 100   | 536.3 KiB   | 160.3 KiB   | 29.9%  | 50%   | yes |
| Phone bytes                       | 1,000 | 3,853.2 KiB | 773.5 KiB   | 20.1%  | 50%   | yes |
| CPU                               | 100   | 429.9 ms    | 893.9 ms    | 207.9% | 100%  | no  |
| CPU                               | 1,000 | 11,621.2 ms | 9,543.3 ms  | 82.1%  | 100%  | yes |
| Retained heap                     | 1,000 | 3,917.2 KiB | 4,729.9 KiB | 120.7% | 150%  | yes |

**Decision: inconclusive. Defer, and keep cursor reads by default.** `live-run` read the store 382 times at
100 runs and `cursor-reads` 156 times.

Against `cursor-visible-run` it met only its latency and heap rules. Desktop p95 latency fell to 13–33%, but
phone bytes were 150% at 100 runs and 131% at 1,000, and CPU 435% and 328%. So the byte saving above comes
from reading only the visible run, and live updates buy speed.

Every read of a run added up the costs of the whole project in this measurement.

### Rerun with the costs of one run

Pipelines can now read the costs of the runs it shows alone (FAB-207). Actions run
[51815550866](https://github.com/zpyoung/quirky/actions/runs/51815550866) repeated the benchmark on
`8d1c3f81d99871a2669530e602d86194876a0565`. All 196 gates passed.

| `live-run` against `cursor-reads` | Runs  | Reference   | Live run    | Share  | Limit | Met |
| --------------------------------- | ----- | ----------- | ----------- | ------ | ----- | --- |
| Phone bytes                       | 100   | 536.3 KiB   | 160.3 KiB   | 29.9%  | 50%   | yes |
| Phone bytes                       | 1,000 | 3,853.2 KiB | 773.5 KiB   | 20.1%  | 50%   | yes |
| CPU                               | 100   | 229.9 ms    | 304.4 ms    | 132.4% | 100%  | no  |
| CPU                               | 1,000 | 3,033.7 ms  | 1,747.2 ms  | 57.6%  | 100%  | yes |
| Retained heap                     | 1,000 | 3,891.6 KiB | 3,701.3 KiB | 95.1%  | 150%  | yes |

**The decision stays: keep cursor reads by default.** The processors of the two runs differ, so compare the
shares and not the times. Against `cursor-visible-run`, CPU is 343% at 100 runs and 248% at 1,000.

Measure again only when following a run itself gets cheaper. If the CPU rule is met then, turn live updates
on by default.

The experiment stays only for these decisions. Delete its folder and workflow once live updates are on by
default in Run History, or once they have been dropped.
