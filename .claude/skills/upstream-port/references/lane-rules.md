# Upstream port: rules for every lane

You're porting a slice of upstream Orca (stablyai/orca, {{FROM}} to {{TO}}) into Quirky by hand. Read this file, then your lane brief (`{{RUN}}/port-<lane>.md`), then start.

## Where things are

- Upstream source: `{{UPSTREAM}}`. Read it with `git -C {{UPSTREAM}} show|diff|log` only; other lanes read it at the same time, so never check out, commit or fetch there.
- What changed upstream, by feature with PR links: `{{CHANGES}}` on main.
- What the owner approved, with notes: `{{PROPOSAL}}` on main, plus `{{RUN}}/decisions.md`.
- Find an upstream PR's commit with `git -C {{UPSTREAM}} log --oneline {{FROM}}..{{TO}} --grep '(#NNNNN)'`. Don't run `git log -S/-G` or repo-wide diffs over the range; scope every diff to the paths you port.

## How to port

- Port the behavior, not the diff. Read the upstream change, then make the matching change in Quirky's code; `git apply` mostly won't work.
- Leave out what Quirky removed: Windows, Linux, WSL, the hosted relay, Stably services and telemetry, Bitbucket, Gitea, Azure DevOps. Quirky is macOS only.
- Rename as you go: `orca` to `quirky` in CLI, binary, bundle, env var (`ORCA_*` to `QUIRKY_*`) and user-facing names. Match an existing Quirky counterpart when there is one.
- Follow `AGENTS.md` and `docs/STYLEGUIDE.md`. Reuse Quirky code before adding new code.

## Checks

Follow the "Checks Run on GitHub Actions" section of `AGENTS.md` for what may run on this Mac: scoped file checks only, and never tests, builds, `pnpm dev` or app launches. With several lanes running, those scoped checks contend for one shared lock. If it's busy, use the check host instead of waiting.

- Install with `pnpm install --frozen-lockfile --prefer-offline --ignore-scripts`.
- Format changed files as `AGENTS.md` says, then `git commit --no-verify`.
- Commit, then run broader checks on the check host from your worktree: `{{SCRIPTS}}/remote-check.sh typecheck node web cli`, `remote-check.sh test <files>`, `remote-check.sh lint <files>`, `remote-check.sh l10n`. Do this before every push.
- CI is the real gate. Open PRs as ready, not draft (drafts skip CI). Read results with `gh pr checks <n> -R {{REPO}}` and `gh run view --job <id> -R {{REPO}} --log-failed`. A cancelled macOS job isn't a failure. If you need a macOS result, dispatch the workflow on your branch with `gh workflow run <file> --ref <branch>`.
- For UI, pass `test_files` as a JSON array even for one spec. With `branch` set to your PR branch:

  ```sh
  gh workflow run e2e.yml -R {{REPO}} --ref "$branch" -f "ref=$branch" \
    -f 'test_files=["tests/e2e/headless-serve-mobile-markdown.spec.ts"]'
  ```

- Put every spec for one commit in one dispatch, and use `-f repeat_each=5` to sample a flaky spec. A request identical to one that is running or passed stops with a link to it.

- Batch pushes; every push queues several workflows.
- Port an upstream test only when it guards behavior Quirky keeps.

## PRs

- Base every PR on main. A PR based on another branch merges into that branch, not main.
- Before each push, merge origin/main.
- Title: `port(<lane>): <summary>`. The body lists each upstream PR ported (with links), what you left out and why, and how CI and the check host verified it.
- Aim for about 3,000 lines per PR. Don't merge your own PRs; the coordinator reviews and merges.
- In a review, only security and data-loss findings must be fixed before merge. File the rest with `quirky issue create`, or fix them in the same push if it's quick.

## Workers and sessions

- You and any workers are omp sessions in Quirky. Launch a worker with `quirky agent launch --agent omp --surface terminal --worktree path:<dir> --prompt "<brief>"`, at most two at a time. Never start Claude Code sessions.
- Merge workers' branches into your lane branch and remove their worktrees (`quirky worktree rm --worktree path:<dir>`) before you finish.
- Commit and push as you go. Quirky can end your session, and a fresh agent continues from your branch and report.
- Write shell commands that don't trigger permission prompts: literal paths or `"${VAR:?}"` in `rm`, and no zsh array tricks.

## Report and finish

Keep `{{RUN}}/reports/<lane>.md` current: each PR with its link and state, what landed, what didn't, risks for the reviewer, and notes for later lanes. Say what CI and the check host showed, not what you ran locally.

If a decision is genuinely the owner's (product behavior, dropping a whole feature), write it in the report as an open question and continue with the conservative choice.

When every PR for your brief is open and green, or merged, put `Status: ready for review` on the line under the report's title. File anything you noticed but didn't fix with `quirky issue create`. Then stop.
