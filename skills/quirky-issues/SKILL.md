---
name: quirky-issues
description: >-
  Use Quirky's Issues CLI through `quirky issue ...` commands to record what you
  noticed but did not fix, as a step before you finish a task: file a bug, task,
  test gap, or idea with `quirky issue create --kind`, comment on an existing
  issue when the filing matches one, list and show issues, read the triage
  inbox with `quirky issue triage`, change status with `quirky issue update`,
  claim the next ready issue in a loop with `quirky issue next --claim`, and
  log decisions with `quirky issue decision create`. Use when the user says
  "quirky issue", "file an issue", "file it in Quirky", "log this as an
  issue", "issue triage", "next issue", or when you are about to write
  "pre-existing", "out of scope", "future work", or "skipped for brevity" in
  prose. Issues replaces the ledger; `quirky ledger` commands still work. Issues
  live in the Quirky profile, not the git checkout, so they survive worktree
  deletion and stay visible to sibling worktrees of the same project.
---

# Quirky Issues

This discovery stub loads the version-matched guide from the Quirky executable used for this session.

Engage Quirky's Issues CLI (`quirky issue ...`) as a step before you finish any task: file what
you noticed but did not fix as a bug, task, test gap, or idea instead of writing "pre-existing",
"out of scope", or "future work" in prose. Also use it to comment on a matching issue when a
filing is reported as a duplicate, list and show issues, read the triage inbox, change status,
claim the next ready issue in a loop, and log decisions. Issues replaces the ledger, and `quirky
ledger` commands still work. Issues live in the Quirky profile rather than the git checkout, so
they survive worktree deletion and stay visible to sibling worktrees of the same project.

## Resolve the CLI for this session

Choose the executable once and reuse it for every later command:

- If the `QUIRKY_CLI_COMMAND` environment variable is set, use its value.
- Otherwise, in a dev checkout whose session exposes `QUIRKY_DEV_REPO_ROOT`, use `quirky-dev`.
- Otherwise, use `quirky`.

Below, `QUIRKY` is a placeholder for the executable you resolved. Substitute it before
running anything; do not create a shell variable or run `QUIRKY` literally.

If the selected executable cannot run, report its exact error and stop. Do not fall through
to another executable, which could silently target a different Quirky build.

## Load the version-matched guide before running Quirky commands

```text
QUIRKY skills get quirky-issues
```

Prefer `--json`. Use the selected executable's `--help` for commands or flags the guide does
not cover. If a command reports that Quirky is not running, start it with `QUIRKY open --json`
and retry. If it fails with `runtime_access_denied`, your sandbox blocked the connection:
re-run it with escalated permissions, and do not run `QUIRKY open` or restart Quirky. If
`skills get` is unknown, explain that updating Quirky restores the guide; use `--help` for
read-only discovery and do not guess unsupported commands.
