# Startup packaging: build JavaScript on Linux

**Splitting finished sooner in both pairs but used more total runner time.** Each cell is one run on `bcf19d66c9b`, and all four passed the packaged tests.

| Runners | Build                                                                              | Feedback | Runner time                 |
| ------- | ---------------------------------------------------------------------------------- | -------- | --------------------------- |
| Busy    | [split](https://github.com/zpyoung/quirky/actions/runs/50893094677)                | 1006 s   | 923 s (Mac 705, Linux 218)  |
| Busy    | [serial](https://github.com/zpyoung/quirky/actions/runs/50893099836)               | 1164 s   | 852 s                       |
| Quiet   | [split](https://github.com/zpyoung/quirky/actions/runs/50896569672)                | 842 s    | 1077 s (Mac 830, Linux 247) |
| Quiet   | [parallel, macOS only](https://github.com/zpyoung/quirky/actions/runs/50896574343) | 987 s    | 956 s                       |

Feedback runs from run creation to last job completion. Splitting saved 158 s for 71 extra runner-seconds when busy, and 145 s for 121 when quiet. Mac time fell in both.

Transfer took 10 s busy. The quiet split spent 115 s on native helpers, 22 s waiting and 11 s downloading. A superseded run is excluded.

## PR packages share one set of Linux bundles

This applies to ready, same-repository PRs on their first attempt, and to manual `split` (startup) and `candidate-split` (local modules) dispatches. Other runs build locally, including PR reruns, because a failed-jobs rerun doesn't rebuild the artifacts.

`local-modules-package.yml` is the one PR entry for both qualifications. It builds each bundle once from the merge commit, and `packaged-mac-lane-scope.mjs` picks the lanes the changed files need.

| Package       | Stock bundle                                 | Companion bundle | Named main |
| ------------- | -------------------------------------------- | ---------------- | ---------- |
| Stock control | Yes                                          | No               | No         |
| Candidate     | Yes                                          | Yes              | No         |
| Startup       | Yes, except its main process                 | Yes              | Yes        |
| Chat proof    | Its own: head commit, renderer store exposed | Its own          | No         |

**What was compared on [#1182](https://github.com/zpyoung/quirky/pull/1182)'s final head:**

- The startup and local module companions were identical, all 1,570 files.
- Retaining function names changed only the main process, so startup needs that part alone. Built separately, all 411 of its files match a full build once the commit is normalized.
- The chat proof's stock bundle differed in 3,056 files and its companion in 1,398, so it keeps its own.

The restore step refuses parts from different commits, overlapping files, a file outside its part, or a companion file inside a stock bundle.

More than half of the companion's build went to emitting each of about 10,000 modules twice on one thread. Every build now emits a module once, on worker threads.

Native helpers need only the runner's own Node, Swift and Rust, so they build while dependencies install. Later pushes reuse them on an exact match of helper sources, build scripts and runner image. Their tests always run, while the app packages, and finish before anything is measured.

An earlier [`parallel` trial](https://github.com/zpyoung/quirky/actions/runs/50885598710) took 1791 s against [serial](https://github.com/zpyoung/quirky/actions/runs/50885596729)'s 1628 s on `65434df82cf`, one run each. It overlapped the Vite targets on macOS, which is not what the Linux bundle does.

## Local modules qualify in three lanes

Hosted macOS runs five jobs at once for this account, so three lanes, startup packaging and the Darwin unit job fill it exactly. **A second packaging PR waits for those slots.**

| Lane               | Stages                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `launch-cost`      | Stock and candidate packages, launch and idle cost, then package sizes and source coverage |
| `nested-overrides` | Nested override proof, then the integration tests tagged `@beside-overrides`               |
| `integration`      | The other integration tests, all activation routes, Swift helper tests                     |

Launch cost compares both packages on one runner, and nothing else runs until its last timed launch ends. The nested proof has latency limits, so nothing runs beside it either.

The lanes are split by measured test time. All five routes share three source checkouts, which are reset and checked clean before each test, so keeping them in one lane creates that fixture once. The tag moves integration tests between lanes: one stage runs the tag and the other its exact inverse over the same specs, so no test can run twice or be lost. `ci-draft-pr-admission.test.mjs` checks both rules. Dispatch with `trial=control` to run everything in one job.

Three ideas didn't help:

- **Running routes two at a time.** Three tests took 193 s, against 171 and 185 s one at a time.
- **Sizing the stock app while the candidate packages.** The candidate alone then took 36 s, against 39 s for both, because each archive is compressed on one thread.
- **Downloading bundles in the background.** Artifact actions read the event payload, which the runner rewrites as other steps start.
