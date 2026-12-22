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

## PR packages join two bundles built on Linux

This applies to ready, same-repository PRs on their first attempt, and to manual `split` (startup) and `candidate-split` (local modules) dispatches. Other runs build locally, including PR reruns, because a failed-jobs rerun doesn't rebuild the artifacts.

| Package       | Stock bundle                                        | Companion bundle |
| ------------- | --------------------------------------------------- | ---------------- |
| Stock control | Yes                                                 | No               |
| Candidate     | Yes                                                 | Yes              |
| Startup       | Its own, with main-process names for stack sampling | Yes              |

A candidate build is the stock build plus the companion's files, so building them in separate jobs avoids building the stock app twice. The restore step refuses parts from different commits, overlapping files, or a companion file inside a stock bundle.

More than half of the companion's build went to emitting each of about 10,000 modules twice on one thread. Every build now emits a module once, on worker threads.

Native helpers need only the runner's own Node, Swift and Rust, so they build while dependencies install. Later pushes reuse them on an exact match of helper sources, build scripts and runner image. Their tests always run, while the app packages, and finish before anything is measured.

An earlier [`parallel` trial](https://github.com/zpyoung/quirky/actions/runs/50885598710) took 1791 s against [serial](https://github.com/zpyoung/quirky/actions/runs/50885596729)'s 1628 s on `65434df82cf`, one run each. It overlapped the Vite targets on macOS, which is not what the Linux bundle does.

## Local modules qualify in three lanes

One macOS job used to run every stage in sequence. Hosted macOS runs five jobs at once for this account, so three lanes, startup packaging and the Darwin unit job fill it exactly. **A second packaging PR waits for those slots.**

| Lane               | Stages                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------- |
| `launch-cost`      | Stock and candidate packages, launch and idle cost, package sizes                      |
| `nested-overrides` | Nested override proof, second half of the activation routes, source coverage and graph |
| `integration`      | Windows, workers and paired clients, first half of the routes, Swift helper tests      |

Launch cost compares both packages on one runner, so it has the least other work. The nested proof has latency limits, so nothing runs beside it. Playwright shards the routes, so a new test lands in a lane automatically. Route tests in a lane share three source checkouts, which are reset and checked clean before each test. Running them two at a time didn't help: three tests took 193 s, against 171 and 185 s one at a time. `ci-draft-pr-admission.test.mjs` fails if the lanes stop covering every stage. Dispatch with `trial=control` to run everything in one job.
