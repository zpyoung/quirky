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

Failed runs cost far more than superseded ones. One PR revision was still running and isn't counted.

| Baseline, by outcome       | Count | Linux min | macOS min |
| -------------------------- | ----- | --------- | --------- |
| PR revisions, green        | 31    | 4,187     | 562       |
| PR revisions, failed       | 28    | 2,649     | 432       |
| PR revisions, superseded   | 17    | 901       | 160       |
| Manual E2E runs, passed    | 69    | 1,028     | 0         |
| Manual E2E runs, failed    | 115   | 6,272     | 0         |
| Manual E2E runs, cancelled | 15    | 123       | 0         |

Fifteen full E2E suites took 5,614 of the manual minutes, and 13 of them failed.

## Manual E2E requests share builds and stop repeats

- **Manual runs can share a build** of the same source and options from the same workflow revision. Only successful first-attempt builds from this repository qualify. Each run keeps its own copy so another run's retry cannot invalidate it. A missing or corrupt download triggers a local build. Releases always build their own.
- **An identical request stops** with a link to the admitted run or its passing result. If GitHub can't record or check a claim, the tests run. `repeat_each` splits the general specs by estimated duration and repeat count, with at most six lanes running at once.
- **A full suite takes at most half its fair share** of the Linux slots, so PR jobs keep starting. [One suite](https://github.com/zpyoung/quirky/actions/runs/51075299297) sent beside other work was held to 8 of its 14 shards at a time.

The repeat happened again while this was under test: on the old workflow, another agent sent [one full suite](https://github.com/zpyoung/quirky/actions/runs/51062974810) and then [the same suite](https://github.com/zpyoung/quirky/actions/runs/51063006433) 9 seconds later. They took 417 and 405 Linux minutes. The new rule stops the second.

Live, five requests needed two builds; the other three found theirs in 9–14 s instead of about 190 s ([example](https://github.com/zpyoung/quirky/actions/runs/51059285814)).

**Cancelling older requests for a branch wasn't worth it.** It would have saved about 2 minutes in the baseline, because agents mostly request a commit. The trial also let an older run that had waited for a build cancel a newer one.

Replaying the baseline through these rules removes up to 838 of 7,423 minutes: 720 in 43 repeated requests and 118 in 41 builds. That is an upper bound, because some repeats were deliberate samples.

## PR unit shards run on ARM and match free capacity

The planner subtracts running macOS jobs from the 40 shared slots and sizes its Linux share at 8, 10 or 14 shards. Only preflights that expect a unit matrix reserve future shards. It inspects at most 20 runs, chooses a narrow plan if the sample is incomplete and uses 14 if the API can't answer. The plan artifact pins the width for retries. `QUIRKY_UNIT_FULL_SHARD_COUNT` overrides it.

**24 shards are no longer planned.** In the baseline they spanned 556 s from first start to last finish (n = 28), against 540 s for 14 (n = 6), and cost 108 minutes against 91.

**ARM runs the same tests in about 14% less runner time.** Both runs are full 14-shard plans for this PR, one push apart, and exclude the integration shard. One new test in the x64 run failed on a wrong expectation in this PR, since fixed.

| 13 ordinary shards                                                           | Runner minutes | Slowest shard | First start to last finish |
| ---------------------------------------------------------------------------- | -------------- | ------------- | -------------------------- |
| [x64, 3 workers](https://github.com/zpyoung/quirky/actions/runs/51056192495) | 96.0           | 503 s         | 574 s                      |
| [ARM, 4 workers](https://github.com/zpyoung/quirky/actions/runs/51059185940) | 82.1           | 429 s         | 429 s                      |

A [same-commit trial](https://github.com/zpyoung/quirky/actions/runs/51056296564) of four shards showed a larger gain: 1,397 job seconds on ARM against 1,889 on x64, and 1,729 on x64 with four workers. Passed and skipped counts matched in every shard. Runner speed varies, so expect the smaller figure.

**Replaying the baseline's Linux jobs through this rule takes 17% off the PR minutes and halves the longest waits.** Arrival times and manual E2E runs are kept as they were, and Linux gets 37 slots, because macOS jobs use some of the 40. Shard times for the new widths are estimates from the figures above.

| Baseline Linux jobs, replayed | PR Linux min | PR queue p90 | Unit shards done p50 / p90 | All PR Linux done p50 |
| ----------------------------- | ------------ | ------------ | -------------------------- | --------------------- |
| As they ran, 14 or 24 wide    | 7,750        | 237 s        | 559 / 680 s                | 860 s                 |
| ARM trial, fixed 37 slots     | 6,466        | 108 s        | 492 / 751 s                | 802 s                 |

The slowest tenth of PRs finish their unit shards about 70 s later, because a narrow plan has longer shards. The rule chose 14 shards 35 times, 10 nine times and 8 four times. With 34 or 40 slots the minutes and the direction are the same.

ARM applies to ordinary PR shards. The integration shard, relay integration and the nightly full run stay on x64, so a failure that only x64 shows can reach `main` and appear the next night.

## The chat proof builds its JavaScript on Linux

Its macOS job spent 380 of 648 seconds (median, n = 14) on a build that mostly needs no Mac. Same-repository PRs now join the stock and companion bundles from [packaging](./packaging.md). Reruns, forks, `main` and frozen hosts still build on the Mac.

Five runs took a median of 334 macOS seconds ([266](https://github.com/zpyoung/quirky/actions/runs/51059185983), [334](https://github.com/zpyoung/quirky/actions/runs/51062753172), [495](https://github.com/zpyoung/quirky/actions/runs/51068462614), [285](https://github.com/zpyoung/quirky/actions/runs/51072799944), [451](https://github.com/zpyoung/quirky/actions/runs/51075277845)) and added about 200 on Linux. The slowest spent 97 of them waiting for its bundles, which the next section fixes. The 451 was a slow Mac: every step took longer. A [manual run](https://github.com/zpyoung/quirky/actions/runs/51062178866) that still builds on the Mac took 612. All of them passed the same tests.

## Packaging waits for completed Linux bundles

Splitting the build has a cost when Linux is full: the macOS jobs started, then sat waiting for bundles that were still queued. Those two suites did this to `d059966ae8`, which held all five macOS slots and spent 14.2 of its macOS minutes idle. The two quieter pushes idled 0.9 and 2.2 minutes.

Packaging now depends on both Linux producers. GitHub waits for them without allocating a runner. This gives up overlap with the native build on a quiet queue. A failed producer blocks packaging. When the split build doesn't apply, the Mac still builds locally or uses the selected frozen host.

On [`ed2f13bbaa`](https://github.com/zpyoung/quirky/pull/1182/commits/ed2f13bbaa6b866a6e6f3580e7ac9fd21a77fd0c), with few other jobs running, the wait took 9, 15 and 23 s from workflow start and the macOS jobs idled 0.8 minutes. On the next two pushes they idled 0.2 and 0.5.

**We dropped the polling jobs.** [One push](https://github.com/zpyoung/quirky/actions/runs/51092770305) arrived with about 60 Linux and 50 macOS jobs already queued. No macOS slot sat idle, but the three polling jobs took 26.1 Linux minutes, against 0.5 to 0.8 on quieter pushes. The chat proof's wait hit its 10-minute limit 18 s before its second bundle got a runner.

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

## Trial results with other PRs running, before review fixes

The first three pushes of this PR below overlapped other agents' PRs on the old workflows. **Their unit shards cost 20% to 35% less, and in the two busiest windows they finished sooner than the old workflow's.** The fourth had the runners almost to itself, the fifth and sixth ran beside manual E2E, and the seventh arrived with seven PRs already waiting. Seven pushes are too few to set a new median.

| Started, UTC | Revision                         | Ordinary shards | Unit runner min | First start to last finish | All Linux min |
| ------------ | -------------------------------- | --------------- | --------------- | -------------------------- | ------------- |
| 12:37        | This PR, `bd8d2ee2f4`            | 13 ARM          | 82.1            | 429 s                      | 125.5         |
| 12:42        | #1174 `24bcd1c795`, old (failed) | 23 x64          | 105.2           | 380 s                      | 156.8         |
| 12:52        | #1174 `915f2fd7bd`, old          | 23 x64          | 102.8           | 348 s                      | 155.0         |
| 12:55        | This PR, `db15d1d768`            | 9 ARM           | 72.7            | 566 s                      | 115.5         |
| 12:56        | #1173 `78ff406991`, old          | 23 x64          | 107.3           | 673 s                      | 157.0         |
| 13:06        | #1174 `8a59920275`, old          | 23 x64          | 110.9           | 1,621 s                    | 167.0         |
| 13:23        | This PR, `d059966ae8`            | 9 ARM           | 72.2            | 650 s                      | 113.9         |
| 13:44        | This PR, `ed2f13bbaa`, quiet     | 13 ARM          | 78.8            | 425 s                      | 123.4         |
| 13:55        | This PR, `9c296bf4a5`            | 13 ARM          | 88.4            | 440 s                      | 133.8         |
| 14:16        | This PR, `02bc07930b`            | 9 ARM           | 70.6            | 864 s                      | 114.1         |
| 15:14        | This PR, `422ffe22df`, busiest   | 7 ARM           | 69.3            | 1,027 s                    | 142.8         |

When runners are free, 24 shards still finish up to 80 s sooner. The cost is every other PR's wait: the 12:52 push held 31 of 40 Linux slots, and the two that followed waited up to 177 and 360 s for a runner.

With three PRs active the planner [measured 11 free slots](https://github.com/zpyoung/quirky/actions/runs/51062753494) and chose 10 shards, which all started within 30 s.

The duplicate full suites above ran from 12:56 to 13:42. In the 13:06 and 13:23 rows, #1174 went green in 1,849 s and this PR in 1,199 s, although this PR also ran all the macOS lanes.

**In the busiest window, ordinary unit shards used 69.3 runner minutes, against 104 to 110 on the old workflows.** Five of those PRs had arrived 25 to 29 minutes before the 15:14 push and planned 23 shards each instead of 7. This PR's shards were done 1,895 s after its push, and theirs after 1,744 to 4,539 s. It came last, as the queue began to drain, so this is one case, not a rate.

**macOS is still the limit for heavy PRs.** This PR runs every macOS lane, so its totals sit above the baseline median. Lane by lane, the medians add up to 46.3 minutes against 52.3 in the baseline.

| Push         | macOS min | macOS queue p90 | All green |
| ------------ | --------- | --------------- | --------- |
| `bd8d2ee2f4` | 42.8      | 523 s           | 1,000 s   |
| `db15d1d768` | 53.4      | 673 s           | 1,678 s   |
| `d059966ae8` | 61.7      | 473 s           | 1,199 s   |
| `ed2f13bbaa` | 39.2      | 240 s           | 637 s     |
| `9c296bf4a5` | 57.1      | 206 s           | 1,170 s   |
| `02bc07930b` | 44.8      | 197 s           | 1,156 s   |

The iOS WebView job failed once on the second and fifth pushes and passed on retry. Everything else was done at 1,114 and 852 s. The second then waited 139 s for a Linux runner for its 4-second final gate. The third includes the 14.2 idle minutes above; every push after it has the wait that removes them.

The seventh push, `422ffe22df`, isn't in the table because its integration lane failed. The test helper added three Git worktrees at once, and one `git worktree add` read another's half-written metadata. That stage failed the same way in the shared-app trial, 2 of 47 runs since Dec 21 23:00Z, and each failure costs another macOS lane. The helper now registers worktrees one at a time and still writes their files in parallel. Linux figures below cover seven pushes, macOS and all-green figures six.

| Target for a heavy PR       | Median of this PR's pushes                  |
| --------------------------- | ------------------------------------------- |
| Linux under 100 min         | Missed: 123.4 (113.9–142.8), baseline 138.6 |
| macOS under 25 min          | Missed: 49.1 (39.2–61.7), baseline 43.3     |
| All green under 600 s       | Missed: 1,163 (637–1,678), baseline 1,396   |
| macOS queue p90 under 120 s | Missed: see the replay below                |

## What would need more capacity

A first-come replay of the baseline macOS jobs shows what each step buys. It understates real waits, so compare rows rather than reading them as forecasts.

| Baseline jobs, replayed          | PR macOS min | Queue p50 / p90 | Heavy lanes done p50 / p90 |
| -------------------------------- | ------------ | --------------- | -------------------------- |
| Before this PR                   | 1,154        | 86 / 583 s      | 746 / 922 s                |
| Chat proof split (this PR)       | 1,045        | 22 / 460 s      | 646 / 840 s                |
| And two qualification lanes      | 1,013        | 10 / 370 s      | 732 / 954 s                |
| Chat proof split, 8 macOS slots  | 1,045        | 0 / 134 s       | 601 / 688 s                |
| Chat proof split, 10 macOS slots | 1,045        | 0 / 51 s        | 580 / 661 s                |

The 120-second queue target needs about nine slots. The 25-minute macOS target needs shorter tests: in the four packaged jobs they take about 20 minutes on their own. Keeping the native helpers in a cache on `main` would save at most 14 of 1,154 minutes, so it isn't listed. These options are the owner's to decide; none is part of this change:

- **Two qualification lanes instead of three.** Free. Other PRs wait less, and heavy PRs finish later.
- **Startup checks folded into the three lanes.** Free. A separate replay cut queue p90 from 460 to about 375 s and macOS minutes by 1.5%, but packaging in the median heavy PR finished about 30 s later (n = 8).
- **Darwin-only unit tests inside the macOS Node server job.** Free. Saves 4% of macOS minutes, but the queue p90 only drops from 460 to 444 s, and it joins two workflows with different gates.
- **A plan with more concurrent macOS jobs.** Changes nothing in the workflows. Costs the plan price.
- **Larger hosted macOS runners.** Shorter packaging and tests, billed per minute even for public repositories.
- **A self-hosted Mac for these lanes.** Takes them out of the shared slots, but needs upkeep and is unsafe for untrusted PRs.

## Roll back

Set the repository variable `QUIRKY_UNIT_FULL_SHARD_COUNT` to a number to pin the width. Remove `runner` from the `test` job in `pr.yml` to return shards to x64. Revert #1182 for the rest; nothing outside the workflows changed.
