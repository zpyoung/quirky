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

## PR packages build their JavaScript on Linux

This applies to ready, same-repository PRs on their first attempt, and to manual `split` (startup) and `candidate-split` (local modules) dispatches. Other runs build locally, including PR reruns, because a failed-jobs rerun doesn't rebuild the artifact.

The three packages keep their own settings: startup retains main-process names for watchdog sampling, the candidate includes the local-module companion, and stock has neither. Each has its own Linux job, and a bundle packed for one is refused by the others. The stock bundle is also refused if it contains any companion output.

Native helpers need only the runner's own Node, Swift and Rust, so they build while dependencies install. Their tests run while the app packages, and finish before anything is measured.

The Linux bundle compiles the companion renderer alongside the stock one and writes it once that build ends. More than half of its time went to emitting each of about 10,000 modules twice on one thread. Every build now emits a module once, on worker threads.

An earlier [`parallel` trial](https://github.com/zpyoung/quirky/actions/runs/50885598710) took 1791 s against [serial](https://github.com/zpyoung/quirky/actions/runs/50885596729)'s 1628 s on `65434df82cf`, one run each. It overlapped the Vite targets on macOS, which is not what the Linux bundle does.

## Local modules qualify in three lanes

One macOS job used to run every stage in sequence. Hosted macOS runs five jobs at once for this account, so three lanes, startup packaging and the Darwin unit job fill it exactly. **A second packaging PR waits for those slots.**

| Lane               | Stages                                                             |
| ------------------ | ------------------------------------------------------------------ |
| `launch-cost`      | Stock package, launch and idle cost, source coverage, sizes, graph |
| `nested-overrides` | Nested override proof, second half of the activation routes        |
| `integration`      | Windows, workers and paired clients, first half of the routes      |

The `launch-cost` lane runs the Swift helper tests, so the other two only build the helpers. It packages and measures both stock and candidate, because launch cost compares them on one runner. Playwright shards the routes, so a new test lands in a lane automatically. Route tests in a lane share three source checkouts, which are reset and checked clean before each test. Running them two at a time didn't help: three tests took 193 s, against 171 and 185 s one at a time. `ci-draft-pr-admission.test.mjs` fails if the lanes stop covering every stage. Dispatch with `trial=control` to run everything in one job.
