---
name: quirky-ledger
description: >-
  The ledger is now Issues: for new work use the `quirky-issues` skill and
  `quirky issue ...`. This guide covers the older `quirky ledger ...` commands,
  which still work against hosts with Issues: file a bug, deferred item, test
  gap, proposal, or decision with `quirky ledger file --type`, list and show
  entries, edit or change state under `--if-revision`, triage with `quirky
  ledger review --json`, and import legacy BUGS.md, DEFERRED.md,
  TEST_BACKLOG.md, proposals.md and docs/adr files. Use when the user says
  "quirky ledger", "ledger entry", "file it in the ledger", "ledger review",
  "ledger triage", "ledger import", or hits a stale-revision conflict on a
  ledger entry.
---

# Quirky Ledger

This discovery stub loads the version-matched guide from the Quirky executable used for this session.

The ledger is now Issues. For new work, load the `quirky-issues` skill and use `quirky issue ...`;
the `quirky ledger ...` commands still work.

Engage Quirky's ledger CLI (`quirky ledger ...`) whenever an engineering observation needs to
outlive the current worktree: file a bug, deferred item, test gap, proposal, or decision;
list, show, and triage what is already recorded; edit content or change lifecycle state
under an optimistic revision precondition; revert to an earlier revision; and import legacy
BUGS.md, DEFERRED.md, TEST_BACKLOG.md, proposals.md, and docs/adr files. Ledgers live in the
Quirky profile rather than the git checkout, so entries survive worktree deletion and stay
visible to sibling worktrees of the same project.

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
QUIRKY skills get quirky-ledger
```

Prefer `--json`. Use the selected executable's `--help` for commands or flags the guide does
not cover. If a command reports that Quirky is not running, start it with `QUIRKY open --json`
and retry. If it fails with `runtime_access_denied`, your sandbox blocked the connection:
re-run it with escalated permissions, and do not run `QUIRKY open` or restart Quirky. If
`skills get` is unknown, explain that updating Quirky restores the guide; use `--help` for
read-only discovery and do not guess unsupported commands.
