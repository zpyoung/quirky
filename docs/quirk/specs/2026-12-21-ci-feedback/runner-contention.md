# Runner contention across concurrent PRs

**Manual E2E runs used as many Linux minutes as every PR check combined, and macOS jobs waited up to 25 minutes for one of five slots.** The changes in [#1182](https://github.com/zpyoung/quirky/pull/1182) cut repeated work in both, without removing a test.

## Baseline: half the Linux time was manual E2E

1,000 runs and 3,595 jobs over 12.3 hours, from Dec 21 23:44Z to Dec 22 12:01Z. Times are p50 / p90.

|                           | Linux         | macOS                         |
| ------------------------- | ------------- | ----------------------------- |
| PR checks, minutes        | 7,750         | 1,154                         |
| Manual E2E, minutes       | 7,423         | 0                             |
| Queue, seconds            | 14 / 251      | 116 / 698                     |
| Most jobs running at once | 40, the limit | 5, the limit, 24% of the time |

| All-green revisions   | n   | Wall-clock seconds | Linux min p50 | macOS min p50 |
| --------------------- | --- | ------------------ | ------------- | ------------- |
| Ordinary              | 24  | 701 / 1,038        | 145.3         | 10.4          |
| Heavy (local modules) | 7   | 1,396 / 1,819      | 138.6         | 43.3          |

Wall clock starts at the revision's first workflow and ends at its last job. Runner minutes are job durations and exclude the queue.

## Manual E2E requests share builds and stop repeats

- **One build per source.** A request waits for a build of the same commit and options that is already running, then downloads it by artifact ID and digest. It accepts builds only from this repository's own manual E2E runs. Release runs always build their own.
- **An identical request stops** with a link to the one that is running or passed. Failed and cancelled requests never count, so a retry always runs. `repeat_each` samples a flaky spec on one build.
- **A full suite takes at most half its fair share** of the Linux slots, so PR jobs keep starting.

Live, five requests needed two builds; the other three found theirs in 9–14 s instead of about 190 s ([example](https://github.com/zpyoung/quirky/actions/runs/51059285814)).

**Cancelling older requests for a branch wasn't worth it.** It would have saved about 2 minutes in the baseline, because agents mostly request a commit. The trial also let an older run that had waited for a build cancel a newer one.

Replaying the baseline through these rules removes up to 838 of 7,423 minutes: 720 in 43 repeated requests and 118 in 41 builds. That is an upper bound, because some repeats were deliberate samples.

## PR unit shards run on ARM and match free capacity

The planner counts other unfinished Linux jobs and plans 8, 10 or 14 shards for its fair share of the 40 slots. It uses 14 if the API can't answer. The plan artifact pins the width, so retries keep it. `QUIRKY_UNIT_FULL_SHARD_COUNT` overrides it.

**24 shards are no longer planned.** In the baseline they spanned 556 s from first start to last finish (n = 28), against 540 s for 14 (n = 6), and cost 108 minutes against 91.

**ARM runs the same tests in about 14% less runner time.** Both runs are full 14-shard plans for this PR, one push apart, and exclude the integration shard. One new test in the x64 run failed on a wrong expectation in this PR, since fixed.

| 13 ordinary shards                                                           | Runner minutes | Slowest shard | First start to last finish |
| ---------------------------------------------------------------------------- | -------------- | ------------- | -------------------------- |
| [x64, 3 workers](https://github.com/zpyoung/quirky/actions/runs/51056192495) | 96.0           | 503 s         | 574 s                      |
| [ARM, 4 workers](https://github.com/zpyoung/quirky/actions/runs/51059185940) | 82.1           | 429 s         | 429 s                      |

A [same-commit trial](https://github.com/zpyoung/quirky/actions/runs/51056296564) of four shards showed a larger gain: 1,397 job seconds on ARM against 1,889 on x64, and 1,729 on x64 with four workers. Passed and skipped counts matched in every shard. Runner speed varies, so expect the smaller figure.

ARM applies to ordinary PR shards. The integration shard, relay integration and the nightly full run stay on x64, so a failure that only x64 shows can reach `main` and appear the next night.

## The chat proof builds its JavaScript on Linux

Its macOS job spent 380 of 648 seconds (median, n = 14) on a build that mostly needs no Mac. Same-repository PRs now join the stock and companion bundles from [packaging](./packaging.md). Reruns, forks, `main` and frozen hosts still build on the Mac.

Two runs took [266](https://github.com/zpyoung/quirky/actions/runs/51059185983) and [334](https://github.com/zpyoung/quirky/actions/runs/51062753172) macOS seconds and added about 200 on Linux. A [manual run](https://github.com/zpyoung/quirky/actions/runs/51062178866) that still builds on the Mac took 612. All three passed the same tests.

## One shared macOS app didn't pay

**No-go.** One job packaged both apps, sealed them in an archive that kept signatures, permissions and symlinks, and passed them to the three lanes. One pair, with cold native helpers, which favors sharing:

| Local modules                                                                    | macOS seconds | Wall-clock seconds |
| -------------------------------------------------------------------------------- | ------------- | ------------------ |
| [Each lane packages](https://github.com/zpyoung/quirky/actions/runs/51056096719) | 1,857         | 795                |
| [One shared app](https://github.com/zpyoung/quirky/actions/runs/51056101655)     | 1,793         | 1,294              |

Lanes can't start until the 376-second producer finishes, and each still spends about 80 seconds downloading and restoring. One shared lane failed on a `git worktree add` race inside its test, not on the app.

## Reusing test transforms can pass on the wrong file

**Keep it off.** A [push that edited, added and removed files](https://github.com/zpyoung/quirky/actions/runs/51059053533) restored the previous push's transforms in shards 6, 9 and 12 of 14. All three validated and re-transformed the edited file.

- **Stale imports.** The push added `terminal-themes.ts` beside `terminal-themes/index.ts`. Vite then resolves `./terminal-themes` to the new file, but cached importers still loaded the old one, and every test passed.
- **No speedup.** The three reused shards took 1,301 job seconds, against 1,261 in the control.
- **No room.** A set is about 1.3 GB per width and architecture, and the repository already holds 10.67 GB against a 10 GB limit.

## Every test still runs

The one change is where: x64-only failures in ordinary shards surface nightly, as described above.

- Every shard still checks the pinned plan against full test discovery, and `verify` needs the same jobs.
- The integration lane keeps its own shard, and an unplanned or invalid plan still runs the full suite.
- Merge, release and publishing workflows use none of the new artifacts. A bundle that exposes renderer state is refused outside a CI package part.

## Results with other PRs running

Two pushes of this PR overlapped other agents' PRs on the old workflows. **Its unit shards cost 20% to 32% less, and with three PRs active they finished sooner than the old workflow's.** Two pushes are too few to set a new median.

| Started, UTC | Revision                         | Ordinary shards | Unit runner min | First start to last finish | All Linux min |
| ------------ | -------------------------------- | --------------- | --------------- | -------------------------- | ------------- |
| 12:37        | This PR, `bd8d2ee2f4`            | 13 ARM          | 82.1            | 429 s                      | 125.5         |
| 12:42        | #1174 `24bcd1c795`, old (failed) | 23 x64          | 105.2           | 380 s                      | 156.8         |
| 12:52        | #1174 `915f2fd7bd`, old          | 23 x64          | 102.8           | 348 s                      | 155.0         |
| 12:55        | This PR, `db15d1d768`            | 9 ARM           | 72.7            | 566 s                      | 115.5         |
| 12:56        | #1173 `78ff406991`, old          | 23 x64          | 107.3           | 673 s                      | 157.0         |

When runners are free, 24 shards still finish up to 80 s sooner. The cost is every other PR's wait: the 12:52 push held 31 of 40 Linux slots, and the two that followed waited up to 177 and 360 s for a runner.

With three PRs active the planner [measured 11 free slots](https://github.com/zpyoung/quirky/actions/runs/51062753494) and chose 10 shards, which all started within 30 s.

**macOS is still the limit for heavy PRs.** This PR runs every macOS lane, and used 42.8 and 53.4 macOS minutes. The first push went green in 1,000 s. The second took 1,535 s, because the iOS WebView job failed once and passed on retry; everything else was done at 1,114 s.

| Target for a heavy PR       | Result                                              |
| --------------------------- | --------------------------------------------------- |
| Linux under 100 min         | Missed: 125.5 and 115.5, against a 138.6 median     |
| macOS under 25 min          | Missed: 42.8 and 53.4, against a 43.3 median        |
| All green under 600 s       | Missed: 1,000 and 1,535 s, against a 1,396 s median |
| macOS queue p90 under 120 s | Missed: see the replay below                        |

## What would need more capacity

A first-come replay of the baseline macOS jobs shows what each step buys. It understates real waits, so compare rows rather than reading them as forecasts.

| Baseline jobs, replayed          | PR macOS min | Queue p50 / p90 | Heavy lanes done p50 / p90 |
| -------------------------------- | ------------ | --------------- | -------------------------- |
| Before this PR                   | 1,154        | 86 / 583 s      | 746 / 922 s                |
| Chat proof split (this PR)       | 1,045        | 22 / 460 s      | 646 / 840 s                |
| And two qualification lanes      | 1,013        | 10 / 370 s      | 732 / 954 s                |
| Chat proof split, 8 macOS slots  | 1,045        | 0 / 134 s       | 601 / 688 s                |
| Chat proof split, 10 macOS slots | 1,045        | 0 / 51 s        | 580 / 661 s                |

The 120-second queue target needs about nine slots. These options are the owner's to decide; none is part of this change:

- **Two qualification lanes instead of three.** Free. Other PRs wait less, and heavy PRs finish later.
- **A plan with more concurrent macOS jobs.** Changes nothing in the workflows. Costs the plan price.
- **Larger hosted macOS runners.** Shorter packaging and tests, billed per minute even for public repositories.
- **A self-hosted Mac for these lanes.** Takes them out of the shared slots, but needs upkeep and is unsafe for untrusted PRs.

## Roll back

Set the repository variable `QUIRKY_UNIT_FULL_SHARD_COUNT` to a number to pin the width. Remove `runner` from the `test` job in `pr.yml` to return shards to x64. Revert #1182 for the rest; nothing outside the workflows changed.
