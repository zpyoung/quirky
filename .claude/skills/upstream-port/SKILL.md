---
name: upstream-port
description: Use when an upstream-review proposal has been approved (merged) and its "port" list needs porting into Quirky, or when asked to "run the upstream port", "port the approved upstream changes", "resume the port" or "start the port lanes". Coordinates the port as parallel omp lanes - writes lane briefs, launches worktrees, reviews each PR for security and data loss, merges green PRs, handles conflicts, and cleans up - until every approved item has landed.
---

# Upstream port

Ports an approved upstream-review proposal (stablyai/orca releases) into Quirky. You are the coordinator and the only Claude Code session. Every lane runs as an omp session in its own Quirky worktree. You write briefs, launch lanes, review PRs, merge them and clean up; lanes write the code.

**REQUIRED BACKGROUND:** the proposal comes from the upstream-review skill. This skill starts only after the owner merges that proposal.

Run state lives outside the repo in `$(git rev-parse --git-common-dir)/upstream-port/`: `config.env` (local machine settings), and one folder per run holding the lane rules, briefs, `reports/`, `review-*.md` and `green-seen.txt`. Scripts are in `scripts/` next to this file; run them by absolute path. `start-run.sh` copies them to `upstream-port/bin/`, which is the path lanes use. Copy `scripts/config.env.example` to `upstream-port/config.env` once per machine.

## 1. Start or resume a run

1. Run `scripts/run-status.sh`.
   - `live <dir>`: another coordinator is active (its heartbeat is under 30 minutes old). Stop, so two coordinators never share a run.
   - `resume <dir>`: a coordinator died mid-run. Empty `<dir>/green-seen.txt` so open green PRs report again, start the background loops (step 3), and continue at step 4 from the reports and open PRs.
   - `none`: go on.
2. Run `scripts/start-run.sh <date>`, where `<date>` is the newest proposal on main (`ls docs/upstream-review/` after `git fetch`). It exits 1 when last-port is already at or past last-review: report "nothing approved and unported" and stop. Otherwise it creates the run folder, writes `lane-rules.md` from [references/lane-rules.md](references/lane-rules.md) with the range filled in, records the range in `range`, and marks the run live.
3. Start the background loops right away. Both touch the heartbeat that keeps the run marked live:
   - `scripts/watch-green.sh`: 2-hour timeout; restart it every time it returns.
   - `scripts/nudge-idle.sh`: runs until the run finishes.
4. Read every proposal on main whose range is newer than the old last-port, plus their changes docs. One proposal is the usual case.

## 2. Settle open questions

The proposal's "Open questions" are the owner's. Read the merged PR's conversation (`gh pr list --state merged --search "docs(upstream-review) in:title"`, then `gh pr view <n> --comments`) for answers. For any still open, ask with `quirky ask --spec <json>` (see `quirky ask --help`), in the background with `--chunk-ms 43200000`. Meanwhile plan and launch the lanes that don't depend on the answer. Hold back only the lanes the answer changes. Record every answer in the run's `decisions.md`. Never guess an owner decision.

## 3. Plan and launch lanes

1. Group the "port" items into lanes by area; the proposal's section headings are a good first cut. Name lanes in lowercase with hyphens. Aim for lanes that land as one to four PRs of about 3,000 lines each. Give a lane a dependency only when it truly builds on another lane's code, and record it in `lanes.txt`.
2. Write `port-<lane>.md` in the run folder for each lane from [references/lane-brief.md](references/lane-brief.md). Before putting an item in a brief, grep the other briefs so no item has two owners.
3. Launch each lane whose dependencies are met with `scripts/launch-lane.sh <lane>`, once `scripts/slots.sh` says `ok`. It checks load, swap and running lane count.

## 4. Coordinate until everything lands

`watch-green.sh` prints `GREEN <pr> <sha> <mergeable> base=<base>` for each port PR (title starts with `port(`) that newly has every check done and none failed. Start a review whenever a new port PR appears; don't wait for green. When the watcher fires, find the first row that matches:

| Situation | Do this |
|---|---|
| PR not reviewed yet | Start a Sonnet review subagent with [references/review-prompt.md](references/review-prompt.md). It records the head it reviewed as `Head:` in `review-<n>.md`. |
| Review says block | Send the lane the exact finding and fix with `scripts/lane-send.sh <lane> "<text>"`. Don't merge. |
| Base isn't `main` | Don't merge; it would land in another branch. Tell the lane to retarget the PR to main. |
| `CONFLICTING` | Tell the lane to merge origin/main, run the check host, and push once. |
| `UNKNOWN` | GitHub is still computing. Check again in a minute. |
| One PR contains another | When `scripts/pr-contains.sh <small> <big>` says yes, merge the big one, then close the small one as landed in it. |
| Many overlapping PRs from one lane | Ask the lane for one integration PR from fresh main that merges them all. Review only its commits that aren't in the reviewed PRs. |
| Reviewed, `MERGEABLE`, base `main` | Run `git fetch origin pull/<n>/head:refs/review/<n>`, then `git log --no-merges <Head>..refs/review/<n>`. Merge from main, test-only commits and small fixes you've read are fine. A new feature, or anything outside the lane brief, needs its own review first: run a Sonnet review on those commits. Then merge with `unset GITHUB_TOKEN; gh pr merge <n> --squash --match-head-commit <sha>`. |

A check fails twice on retry: treat it as the PR's regression, not a flake, and have the lane reproduce it on the check host against main. After each merge, file every non-blocking review finding with `quirky issue create --label upstream-port`.

On each wake-up, also:
- Start any lane whose dependencies have all finished.
- Check that each lane with open work still has an omp terminal (`quirky terminal list`). If a terminal is gone and the lane still has unfinished work, run `scripts/unlanded.sh` on it, remove the old worktree, check `slots.sh`, and relaunch: `launch-lane.sh <lane>` to keep porting, or `launch-lane.sh <lane> --pr <n>` to finish one open PR.

## 5. Close each lane

A lane is finished when its report has `Status: ready for review` under the title and it has no open PRs. Then:

1. Get its merged PRs with `gh pr list --state merged --search "port(<lane>) in:title"`, plus any merged PR its report links. Run `scripts/unlanded.sh <lane> <PR numbers>`.
2. If the worktree has uncommitted changes or unlanded commits, ask the lane to confirm they're on main or open a small PR for them. If it doesn't answer within 30 minutes, check each "differs" file yourself: `git log origin/main -- <file>` shows whether main changed it later. Then relaunch the lane to land anything that's really missing.
3. Remove the lane's worktrees, including any `-pr<n>` ones: `quirky worktree rm --worktree path:<dir>`.

## 6. Finish the run

When every lane is closed:

1. Check that every "port" item in the proposal landed or is explained in a report.
2. Open a PR from your worktree that sets `docs/upstream-review/last-port.md` to the second version in the run's `range` file, and merge it when green.
3. Run `scripts/run-status.sh --finish`. The watcher and the nudge loop exit on their own after that; stop any still running with TaskStop.
4. Report to the owner: what merged, what was left out and why, the follow-up issues worth doing first, and anything the release notes need.

## Common mistakes

- **Filtering PRs by branch name.** Lanes and workers name branches freely (`perf-`, `ppf-`, `pbe-`). Match on the `port(` title, which `watch-green.sh` does.
- **Merging on a stale review.** A PR can gain a whole feature after review. Always list commits since the reviewed head.
- **Merging one PR in a stack.** It conflicts the rest, and each conflict costs a CI cycle. Check containment first and prefer the PR that contains the others.
- **Removing a worktree on commit-ID evidence.** Squash merges change IDs. Compare files, then ask the lane.
- **Heavy work on this Mac.** Many lanes share one machine. Only the scoped file checks `AGENTS.md` allows run here; tests, builds and app launches go to `scripts/remote-check.sh` and CI.
- **Starting extra Claude sessions.** Lanes and their workers are omp only. Reviewers are your in-process Sonnet subagents.
