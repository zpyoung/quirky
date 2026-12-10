---
name: upstream-port
description: Use when an upstream-review proposal has been approved (merged) and its "port" list needs porting into Quirky, or when asked to "run the upstream port", "port the approved upstream changes", "resume the port" or "start the port lanes". Coordinates the port as parallel omp lanes - writes lane briefs, launches worktrees, reviews each PR for security and data loss, merges green PRs, handles conflicts, and cleans up - until every approved item has landed.
---

# Upstream port

Ports an approved upstream-review proposal (stablyai/orca releases) into Quirky. You are the coordinator and the only Claude Code session. Every lane runs as an omp session in its own Quirky worktree. You write briefs, launch lanes, review PRs, merge them and clean up; lanes write the code.

**REQUIRED BACKGROUND:** the proposal comes from the upstream-review skill. This skill starts only after the owner merges that proposal.

Run state lives outside the repo in `$(git rev-parse --git-common-dir)/upstream-port/`: `config.env` (local machine settings), and one folder per run holding the lane rules, briefs, `reports/`, `review-*.md` and `green-seen.txt`. Scripts are in `scripts/` next to this file; run them by absolute path. `start-run.sh` copies them to `upstream-port/bin/`, which is the path lanes use. Copy `scripts/config.env.example` to `upstream-port/config.env` once per machine.

## 1. Decide whether there is work

1. Compare the versions in `docs/upstream-review/last-review.md` and `docs/upstream-review/last-port.md` on `origin/main`. If last-port is at or past last-review, nothing is approved and unported: report that and stop.
2. Run `scripts/run-status.sh`. It prints `live` when another coordinator heartbeat is under 30 minutes old: stop, so two coordinators never share a run. It prints `resume <dir>` for a run whose coordinator died: skip to step 4 and pick it up from its reports and open PRs.
3. Otherwise read the newest proposal (`docs/upstream-review/<date>.md`) and its changes doc (`<date>-orca-changes.md`) from main.

## 2. Settle open questions

The proposal's "Open questions" are the owner's. If the PR conversation answered them, use those answers. For any still open, ask with `quirky ask` (run it in the background with `--chunk-ms 43200000`) and keep planning lanes that don't depend on the answer. Never guess an owner decision; record each answer in the run's `decisions.md`.

## 3. Plan and start lanes

1. `scripts/start-run.sh <proposal-date>` creates the run folder, writes `lane-rules.md` from [references/lane-rules.md](references/lane-rules.md) with this run's range and paths, and marks the run live.
2. Group the "port" items into lanes by area (the proposal's section headings are a good first cut). Aim for lanes that land as one to four PRs of about 3,000 lines each. Give a lane dependencies only when it truly builds on another lane's code.
3. Write `port-<lane>.md` in the run folder for each lane from [references/lane-brief.md](references/lane-brief.md). Before writing an item into a brief, check that no earlier lane already claimed it (grep the other briefs).
4. Launch lanes with no unmet dependencies: `scripts/launch-lane.sh <lane>`. Before each one, `scripts/slots.sh` must say `ok`. It checks load, swap and running lane count.

## 4. Coordinate until everything lands

Keep `scripts/watch-green.sh` running in the background (Bash `run_in_background`, 2-hour timeout; restart it each time it returns or times out). It prints `GREEN <pr> <sha> <mergeable> base=<base>` for each port PR that newly has all checks done with no failures. When it fires:

| Situation | Do this |
|---|---|
| PR not reviewed yet | Start a Sonnet review subagent with [references/review-prompt.md](references/review-prompt.md). Start reviews as soon as a PR opens; don't wait for green. |
| Review says block | Send the lane the exact finding and fix with `scripts/lane-send.sh <lane> "<text>"`. Don't merge. |
| Reviewed, green, `MERGEABLE`, base `main` | List commits added since the reviewed head. Merge only when they are merges from main, test-only changes, or small fixes you've read. New features need another look first. Then `unset GITHUB_TOKEN; gh pr merge <n> --squash --match-head-commit <sha>`. |
| Green but `CONFLICTING` | Tell the lane to merge origin/main, run the check host and push once. |
| Base isn't `main` | Don't merge; it would land in another branch. Tell the lane to retarget to main. |
| One PR contains another | `scripts/pr-contains.sh <small> <big>` says yes: merge the big one, then close the small one as landed in it. |
| Many overlapping PRs from one lane | Ask the lane for one integration PR from fresh main that merges them all, and review its unique commits. |
| A check fails | Read the failing job. Retried and failed again: treat it as the PR's regression and have the lane reproduce it on the check host against main. |

After each merge, file every non-blocking review finding with `quirky issue create` (label `upstream-port`).

Also, on each wake-up:
- Lanes stop after each step. Nudge any lane titled "OMP ready" that still has a red or conflicting PR. `scripts/nudge-idle.sh` does this every 15 minutes when you run it in the background.
- Start any lane whose dependencies have all finished.
- If a lane's terminal is gone but its PR is open, start a new worktree for that PR with `launch-lane.sh <lane> --pr <n>`.

## 5. Close each lane

A lane is finished when its report has `Status: ready for review` under the title and it has no open PRs. Then:

1. Run `scripts/unlanded.sh <lane> <merged PR numbers>`. It lists every lane branch commit missing from main and the merged PRs, and compares each one's files with main.
2. If anything is listed, ask the lane to confirm it's on main or open a small PR for it. Wait for that answer.
3. `quirky worktree rm --worktree path:<dir>`.

## 6. Finish the run

When every lane is closed:

1. Open a PR that sets `docs/upstream-review/last-port.md` to the proposal's last version, and merge it when green.
2. Run `scripts/run-status.sh --finish`, and stop the watchers.
3. Report to the owner: what merged, what was left out and why, the open follow-up issues worth doing first, and anything the release notes need.

## Common mistakes

- **Filtering PRs by branch name.** Lanes and workers name branches freely (`perf-`, `ppf-`, `pbe-`). Match on the `port(` title, which `watch-green.sh` does.
- **Merging on a stale review.** A PR can gain a whole feature after review. Always list commits since the reviewed head.
- **Merging one PR in a stack.** It conflicts the rest, and each conflict costs a CI cycle. Check containment first and prefer the PR that contains the others.
- **Removing a worktree on commit-ID evidence.** Squash merges change IDs. Compare files, then ask the lane.
- **Heavy work on this Mac.** No tests, typechecks, lint, builds or app launches here, for lanes or for you. Use `scripts/remote-check.sh` and CI.
- **Starting extra Claude sessions.** Lanes and their workers are omp only. Reviewers are your in-process Sonnet subagents.
