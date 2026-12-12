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

Issues is Quirky's tracker for work you find but cannot finish in the current session. It
replaces the ledger. Issues live in the Quirky profile rather than the git checkout, so they
outlive the worktree and branch they were filed from. Each project has one sequence of ids with
a prefix, such as `QRK-42`.

Nothing is injected into your session. You learn about Issues from this guide and from the
repo's `AGENTS.md`, and you decide when to file.

## Start Here

`QUIRKY` is a placeholder for the executable you resolved in the stub; substitute it before
running. Do not create a shell variable or run `QUIRKY` literally.

```text
QUIRKY status --json
QUIRKY issue list --json
```

Prefer `--json` for agent-driven calls. With no target flag, commands resolve the Quirky-managed
worktree containing the current directory and use that worktree's project. Outside one, pass
`--workspace <sel>`, `--project <key>`, or `--group <sel>`.

## What An Issue Has

- **Kind**: `bug`, `task`, `test_gap`, or `idea`. No kind requires extra fields.
- **Status**: `triage`, `backlog`, `todo`, `in_progress`, `done`, `canceled`.
- **Cancel reason**, only on `canceled`: `wont_do`, `duplicate`, `already_fixed`,
  `cannot_reproduce`.
- **Priority**: `urgent`, `high`, `medium`, `low`, `none`.
- **Labels**: free-form per project. **Location**: `path` or `path:line`.
- **Activity**: comments and every change, each recording who made it.
- **Decisions**: a separate log (`QRK-D3`) with context, decision, consequences, and a status of
  `proposed`, `accepted`, `rejected`, or `superseded`. Decisions never appear in work views.

Agent filings land in `triage` for a person to accept. Your edits to an issue never move it back
to `triage`.

## When To File

File before you finish a task, not when you first notice. Before you write your final summary,
list what you saw but did not fix, and file each item. Do this instead of burying it in prose
with phrases like "pre-existing", "out of scope", "future work", "skipped for brevity", or
"architectural concern".

- A bug you found but did not fix: `--kind bug`.
- A test you skipped or cut short: `--kind test_gap`.
- Follow-up work or cleanup: `--kind task`.
- A design suggestion that needs a human call: `--kind idea`.
- A choice you made that someone will ask about later: `issue decision create`.

Do not file what you fixed in this session, and do not file the task you were given.

## File An Issue

Title and kind are required. A bug without a location or description is accepted, and the CLI
prints a hint, because those make it easier to act on.

```text
QUIRKY issue create --kind bug --title "Reattach quarantine armed on 1 of 4 PTY-swap paths" --location src/main/pty/reattach.ts:88 --description "Three swap paths skip the quarantine" --priority high --label terminal --json
QUIRKY issue create --kind test_gap --title "No coverage for empty CSV import" --location src/import/csv.ts --json
QUIRKY issue create --kind task --title "Extract merge into its own queue" --json
```

### When The Filing Matches An Existing Issue

Before saving, Quirky compares the filing against the project's open and recently closed issues.
On a likely match nothing is saved, the matches print, and the command exits **5**. A closed match
is labeled a possible regression.

1. If it is the same problem, add what you saw to the existing issue and stop:

   ```text
   QUIRKY issue comment QRK-7 --body "Seen again on first pair, 2026-11-30, with the install lock held" --json
   ```

2. If it is a different problem, file again with `--not-duplicate`. The new issue saves in
   `triage` and is related to the match.

   ```text
   QUIRKY issue create --kind bug --title "Remote install lock flakes on first pair" --not-duplicate --json
   ```

Read the matches before choosing. Do not add `--not-duplicate` just to get past the exit code.

## Read Issues

```text
QUIRKY issue list --json
QUIRKY issue list --status todo,in_progress --kind bug --priority urgent,high --json
QUIRKY issue list --label terminal --text "quarantine" --json
QUIRKY issue show QRK-42 --json
QUIRKY issue triage --json
```

`list` filters on `--status`, `--kind`, `--priority`, `--label` (each comma-separated) and
`--text`. `show` returns the issue with its activity, relations, and linked worktrees and PRs.
`triage` lists issues in `triage` plus `backlog` issues untouched for the project's stale period,
each with possible duplicates and a stale flag.

Old ledger ids, such as `bug-12`, resolve as aliases in `show` and `update`.

## Change An Issue

```text
QUIRKY issue update QRK-42 --status in_progress --json
QUIRKY issue update QRK-42 --status done --json
QUIRKY issue update QRK-42 --status canceled --cancel-reason already_fixed --json
QUIRKY issue update QRK-42 --priority high --label terminal --label flake --json
QUIRKY issue update QRK-42 --title "..." --description "..." --kind task --location src/a.ts:10 --json
QUIRKY issue comment QRK-42 --body "Reproduced on main at abc1234" --json
QUIRKY issue relate QRK-47 --duplicate-of QRK-7 --json
QUIRKY issue relate QRK-47 --blocks QRK-50 --json
QUIRKY issue relate QRK-47 --related QRK-7 --remove --json
```

Agents may set any status. Use `canceled --cancel-reason already_fixed` when you checked and the
problem is not present; do not "fix" code that is already correct. Pass `--if-revision <n>`, the
`revision` from `show`, when a concurrent edit would matter. A stale value fails with `conflict`;
re-read the issue and retry with the new revision.

`--duplicate-of` also cancels the source issue with reason `duplicate`. A blocked issue is not
ready until its blockers are `done` or `canceled`.

## Claim Work In A Loop

```text
QUIRKY issue next --json
QUIRKY issue next --claim --json
```

`next` shows the top ready issue without changing it. Ready means `todo` and not blocked;
highest priority comes first, then the lowest number. `next --claim` takes it atomically: the issue moves to `in_progress` and links your
session, and two loops never get the same issue. When nothing is ready it prints "No ready issue"
and exits 0, which is the signal to stop the loop. When you open a PR for a claimed issue, put its
id (`QRK-42`) in the PR title or branch name so Quirky links it and closes the issue on merge.

## Decisions

```text
QUIRKY issue decision create --title "Use SQLite for the local cache" --context "Need embedded storage with no server" --decision "Adopt better-sqlite3" --consequences "Adds a native dependency" --status accepted --json
QUIRKY issue decision list --json
QUIRKY issue decision show QRK-D3 --json
QUIRKY issue decision update QRK-D3 --status superseded --json
```

Only `--title` is required. A decision that replaces another is marked `superseded` and points to
its replacement.

## Issue Workflows

A workflow is a per-project rule file: when an issue matches its trigger, Quirky starts a run
that can ask for approval, launch work, wait, comment, and notify. Workflows are tried in list
order, and the first one that claims an issue takes it. `<workflow>` below is the slug.

```text
QUIRKY issue workflow list --json
QUIRKY issue workflow show hot-bugs --yaml
QUIRKY issue workflow show hot-bugs --rev 2 --json
QUIRKY issue workflow create --template fix-a-bug --name "Hot bugs" --json
QUIRKY issue workflow create --file hot-bugs.yaml --json
QUIRKY issue workflow edit hot-bugs --max-active 2 --if-revision 3 --json
QUIRKY issue workflow edit hot-bugs --file hot-bugs.yaml --json
QUIRKY issue workflow enable hot-bugs --json
QUIRKY issue workflow disable hot-bugs --json
QUIRKY issue workflow order hot-bugs notify-on-urgent --json
QUIRKY issue workflow archive hot-bugs --json
QUIRKY issue workflow restore hot-bugs --json
```

Starters are `fix-a-bug`, `route-to-a-workstream`, and `follow-up-after-merge`. `create` always
makes the workflow disabled, and refuses a file whose `id` names a workflow that exists (use
`edit`). `--file -` reads stdin. `edit` with `--name`, `--max-active`, `--approval <ask|auto>`, or
`--also-runs <true|false>` patches the text and keeps its comments; those flags and `--file` do not
combine.

**You are an agent, so you cannot turn a workflow on.** `enable`, and `edit` of an enabled
workflow, save a proposal and exit 0 with "Saved as rev N. It waits for review in Quirky and does
not run yet." A person accepts it in the app or on the phone. Do not wait for it or try to work
around it. `disable`, `archive`, `restore`, `order`, and edits to a disabled workflow take effect
at once. `--if-revision <n>` is the live revision from `show`; exit 5 means it moved.

### Test Before You Propose

```text
QUIRKY issue workflow test hot-bugs --issue QRK-42 --json
QUIRKY issue workflow test hot-bugs --issue QRK-42 --assume fix=failed --file hot-bugs.yaml
```

`test` starts nothing. It shows which workflow wins, the path the run would take, the approval
text, the cap, and any hold. `--file` tests an unsaved draft; unassumed steps end done.

### Runs

```text
QUIRKY issue workflow runs --state held,active --json
QUIRKY issue workflow runs --workflow hot-bugs --issue QRK-42 --limit 20 --json
QUIRKY issue workflow run hot-bugs --issue QRK-42 --json
QUIRKY issue workflow run hot-bugs --matches --json
QUIRKY issue workflow approve wfr_1 --json
QUIRKY issue workflow approve wfr_1 --offer wfo_7 --json
QUIRKY issue workflow dismiss wfr_1 --json
QUIRKY issue workflow retry wfr_1 --step fix --json
QUIRKY issue workflow cancel wfr_1 --json
```

- `run` previews first and starts only what it was shown: the revision, step, and plan hash go
  back with each issue, so an edit in between refuses the start (exit 5). `--issue` works for an
  issue that does not match the trigger. `--matches` runs on every open matching issue except
  those held on an unmerged branch. Issues that cannot start are named on stderr with exit 5; the
  others still start.
- `approve` prints the offer it approves. With `--offer` it approves exactly that offer, and exits
  5 with `offer_superseded` if the plan changed since you looked. Re-read the run before retrying.
- `cancel` lists the work the run leaves running; stopping that work is a separate action.
- A validation failure exits 2 with each problem as `<line>:<column> <message>` on stderr. A host
  without workflows exits 6 ("Update Quirky on this host to use issue workflows").

## The Old Ledger

`quirky ledger ...` commands still work against hosts that have Issues, so existing skills and
scripts keep running. Use `quirky issue` for new work. Existing ledger entries were converted into
issues and keep their old ids as aliases.

## Errors And Exit Codes

- **2**, `invalid_argument`: a missing or malformed flag, an unknown kind, status, or priority, or
  an ambiguous target. Fix the arguments.
- **3**, `not_found`: the issue, decision, or project does not exist. `list` first rather than
  guessing an id.
- **5**, `conflict`: a duplicate filing (matches printed), a stale `--if-revision`, or a workflow
  run that is stale, superseded, or already claimed.
- **6**, `unavailable`: the host is too old for Issues ("This host runs an older Quirky without
  Issues; update it, or use `quirky ledger`"), or its Issues store is read-only after a newer
  schema. Report it and stop; retrying will not help.

## Remote Hosts

Against a paired remote runtime, the current directory belongs to your machine, so pass an
explicit `--workspace <id>` naming a worktree on that runtime. Each host keeps its own issues.
Folder workspaces have their own issue list under a `folder:<id>` key.

## Next Action

Confirm `QUIRKY status --json` unless already checked this turn. Then `issue list` to see what is
recorded, and `issue create` for each thing you noticed but did not fix before you finish.
