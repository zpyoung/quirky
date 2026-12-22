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

The [first run](https://github.com/zpyoung/quirky/actions/runs/51059185983) took 266 macOS seconds and added 192 Linux seconds. The same three tests passed.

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

## What would need more capacity

These are options, not changes. All need an owner's decision.

| Option                             | Helps                                                                  | Cost                                            |
| ---------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------- |
| Higher hosted plan                 | More concurrent macOS and Linux jobs                                   | Plan price                                      |
| Larger hosted macOS runners        | Shorter packaging and tests                                            | Billed per minute, even for public repositories |
| Self-hosted Mac for these lanes    | Removes them from the five slots                                       | Upkeep; unsafe for untrusted PRs                |
| Two qualification lanes, not three | One more free slot and an estimated 4 fewer macOS minutes per heavy PR | A heavy PR finishes later when macOS is quiet   |

## Roll back

Set the repository variable `QUIRKY_UNIT_FULL_SHARD_COUNT` to a number to pin the width. Remove `runner` from the `test` job in `pr.yml` to return shards to x64. Revert #1182 for the rest; nothing outside the workflows changed.
