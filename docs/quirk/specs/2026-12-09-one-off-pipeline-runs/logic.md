# One-off pipeline runs from a worktree

## Conceptual model

A **one-off run** applies a pipeline to one worktree in a single step, without building a workstream by hand.

Underneath, a one-off run is a workstream with a **one-off origin**:

- one member, which is the worktree you picked, attached and never owned
- one orchestrator agent
- the liaison off
- the pipeline applied when it's created

The pipeline engine works unchanged: stage launches, gates, rounds, the monitor, decisions, handoff notes, remote members and the phone status strip.

The one-off origin changes only how the run appears and when it ends:

- It never appears in the Workstreams section, workstream counts or the workstream switcher. Its home folder exists, but its folder workspace isn't listed in the sidebar.
- It appears as a **stage chip** on its worktree row, with a decision count badge beside the chip when something needs you.
- It archives itself when its last gate passes, when you stop it, or when its worktree is removed.
- Its decisions land in Needs me like any workstream's.

## Data flow

You start a run from the worktree menu's Run pipeline… dialog, or an agent or script starts one with `quirky pipeline run`. Both go through the same create path, so they get the same guards and the same errors.

The create path first checks the guards. It then creates the one-off workstream with the worktree as its only member, builds the brief from the goal and any linked issue with the brief builder New workstream uses, starts the orchestrator, and applies the pipeline at the chosen start stage.

From there the existing engine takes over. The orchestrator launches stages and Quirky gates them. Decisions flow to Needs me and to the row badge, and the chip follows the current stage. When the last gate passes, or the run is stopped, Quirky archives the workstream and the chip clears. The archived record is what Pipeline runs… lists.

A run lives on the host that owns the worktree, so a remote worktree's run is hosted on that remote Quirky.

## Key decisions and rationale

- **A flagged workstream, not a new engine.** This reuses every pipeline behavior and the phone and remote support. The cost is that every surface that lists or counts workstreams must skip one-offs. A worktree-homed variant was rejected because the orchestrator and stage agents would share one checkout. A visible-workstream shortcut was rejected because agent-started runs would crowd the Workstreams section.
- **Same orchestrator as workstreams.** This keeps one driver mode, and you can steer the run by chatting with the orchestrator.
- **Agents may start and stop runs without approval.** The guard against pile-up is one active run per worktree, plus auto-archive on finish.
- **Stages work in the picked worktree**, uncommitted changes included. The run continues your work. Nothing is committed, reset or reverted for you.
- **The goal is required**, so stage 1 gets a real brief.

## Behavior and scenarios

### Starting from the menu

1. **SC-1 Start a run from the worktree menu**
   - **Given** a clean git worktree with no active run, a linked bug issue, and the Bug pipeline in the library
   - **When** you pick Run pipeline…, keep the preselected Bug pipeline, enter a goal and press Run
   - **Then** a one-off run is created with that worktree as its only member, its orchestrator starts, stage 1 opens, the dialog closes, and the worktree row shows the stage chip; no other dialog or page opens, and the run isn't listed under Workstreams
   - **Data before:** **Worktree** fix-login-redirect*: clean; no run; linked issue QRK-41* (bug)
   - **Walkthrough:**
     1. You right-click fix-login-redirect and pick Run pipeline…
     2. The dialog preselects Bug "(from linked issue QRK-41)"
     3. You enter the goal "Fix the login redirect loop when the session cookie is expired" and press Run
     4. Quirky creates the run, starts the orchestrator and opens stage 1, Reproduce
   - **Data after:** **Worktree** fix-login-redirect: ✓ chip "Reproduce 1/4"; **One-off run** "fix-login-redirect · Bug": ✓ active, started by you; Workstreams section ✓ unchanged

2. **SC-2 Pipeline preselection**
   - **Given** the Run pipeline dialog opens
   - **When** the worktree has a linked issue
   - **Then** (a) the pipeline that issue kind defaults to is preselected, using the existing issue-kind rule; (b) with no linked issue, the pipeline you ran last is preselected; (c) when neither applies, the first pipeline in the library is preselected

3. **SC-3 Goal is required**
   - **Given** the Run pipeline dialog is open
   - **When** the goal field is empty and no issue link is given
   - **Then** Run is disabled with the hint "Add a goal to run"; ✓ text alone, an issue link alone, or both enable it

4. **SC-4 Options**
   - **Given** the Run pipeline dialog is open
   - **When** you expand Options
   - **Then** you can change the start stage (default: the first stage) and the orchestrator agent (default: your workstream orchestrator default); collapsed, both use their defaults

### Starting from the CLI

5. **SC-5 Agent starts a run**
   - **Given** an agent session working in a worktree with no active run
   - **When** it runs `quirky pipeline run --worktree . --pipeline feature --goal "Add CSV export to reports" --json`
   - **Then** the command returns at once with the run id and the opened stage; the run starts without asking you; the run records the agent session as its starter
   - **Walkthrough:**
     1. The agent runs the command above in add-csv-export*
   - **Data after:** stdout ✓ `{"runId": "run_7f3c*", "stage": "spec", "stageIndex": 1, "stageCount": 4}` (field names illustrative); row ✓ chip "Spec 1/4"

6. **SC-6 Waiting on a run**
   - **Given** a script starts a run with `--wait`
   - **When** the run finishes, is stopped, or raises a decision
   - **Then** the command returns at the first of these: exit code 0 when the run finished, 1 when it was stopped, 3 when it needs a decision; `quirky pipeline wait <run-id>` resumes waiting with the same codes

### Guards

7. **SC-7 One active run per worktree**
   - **Given** a worktree already has an active one-off run
   - **When** you open its menu, or anyone runs `quirky pipeline run` on it
   - **Then** (a) the menu shows Run pipeline… disabled with "Bug pipeline is running here (Review, 2 of 4)" and an Open current run item; (b) the CLI exits non-zero, naming the existing run id; (c) a create that loses a race in the dialog shows "Couldn't start: an agent started the Feature pipeline on this worktree a moment ago. Open that run"

8. **SC-8 Uncommitted changes**
   - **Given** the worktree has uncommitted changes
   - **When** the Run pipeline dialog opens
   - **Then** it shows "3 uncommitted files will be part of this run:" followed by the file names; Run is not blocked; nothing is committed, stashed or reset when the run starts or ends

9. **SC-9 Busy worktree**
   - **Given** (a) a live agent session is open in the worktree; (b) the worktree is a member of an active workstream
   - **When** you open the dialog, or start a run through the CLI
   - **Then** (a) the dialog shows a warning naming the session and doesn't block Run, and the CLI prints the same warning to stderr and starts the run; (b) Run pipeline… is disabled with "In workstream Checkout revamp. Use its pipeline instead.", and the CLI exits non-zero with the same reason

10. **SC-10 Folder workspace**
    - **Given** a folder workspace with no git
    - **When** you open Run pipeline…
    - **Then** pipelines with a gate that needs git (base-commit check, draft PR) are disabled in the picker, each with its reason, such as "needs git (draft PR gate)"; any other pipeline runs normally; the CLI refuses a git-only pipeline with the same reason

11. **SC-11 Remote host too old**
    - **Given** a worktree on a remote host whose Quirky lacks one-off run support
    - **When** you open the worktree's menu
    - **Then** Run pipeline… is disabled with "Update Quirky on mini.local* to run pipelines there"; Pipeline runs… stays available

12. **SC-12 Invalid pipeline file**
    - **Given** a pipeline YAML in the library that fails validation
    - **When** the picker lists pipelines
    - **Then** that pipeline is disabled with "Fix this pipeline in Settings › Pipelines"

### While it runs

13. **SC-13 Row chip and badge**
    - **Given** an active one-off run
    - **When** the run moves through stages and raises decisions
    - **Then** the chip shows the current stage name and position; the tooltip gives the pipeline, the stage and the start time; a stuck or out-of-attempts stage shows the error style; open decisions show as a count badge beside the chip; clicking the chip opens the run dashboard
    - **Screen states:**

      | Run state             | Chip                           | Badge     |
      | --------------------- | ------------------------------ | --------- |
      | Stage 1 running       | "Reproduce 1/4"                | none      |
      | Handoff approval open | "Review 3/4"                   | "1"       |
      | Stage stuck           | "Fix 2/4 · stuck", error style | "1"       |
      | Finished              | ✗ cleared                      | ✗ cleared |

14. **SC-14 Run dashboard**
    - **Given** you click the chip
    - **When** the dashboard opens
    - **Then** it is the existing workstream dashboard and pipeline card, with a header reading "One-off run · fix-login-redirect · Bug pipeline · started by you 14 min ago" in place of the workstream breadcrumb; chatting with the orchestrator works as in a workstream

15. **SC-15 Decisions in Needs me**
    - **Given** a one-off run raises a stage decision
    - **When** you open Needs me
    - **Then** the decision is listed there like any workstream decision, labeled with the run's name, and answering it there or from the dashboard clears the row badge

### Ending

16. **SC-16 Finish**
    - **Given** an active one-off run
    - **When** its last stage's gate passes
    - **Then** sessions end, the run archives with outcome Finished, the chip clears, and the worktree, branch and any PR are left as they are
    - **Data before:** **One-off run** "fix-login-redirect · Bug": active, stage 4 of 4 (Draft PR); **Worktree** fix-login-redirect: chip "Draft PR 4/4"
    - **Walkthrough:**
      1. The Draft PR gate passes with PR #212* open
      2. Quirky ends the orchestrator and stage sessions and archives the run
    - **Data after:** **One-off run**: ✓ archived, outcome Finished, PR #212; **Worktree**: ✓ chip cleared; ✓ draft PR #212 shown as usual

17. **SC-17 Stop run**
    - **Given** an active one-off run
    - **When** you press Stop run on the dashboard and confirm, or anyone runs `quirky pipeline stop <run-id>`
    - **Then** the orchestrator and stage sessions stop, open decisions are withdrawn, and the run archives with outcome Stopped; every file and commit in the worktree stays as it is
    - **Confirmation copy:**

      "Stop this run? The orchestrator and the Review session stop, and its open decision is withdrawn. Every change in fix-login-redirect stays as it is." Buttons: Keep running, Stop run.

18. **SC-18 Worktree removed while running**
    - **Given** an active one-off run
    - **When** its worktree is deleted
    - **Then** the run stops and archives with outcome Worktree removed; its record stays readable from `quirky pipeline runs --all` and from the workstream archive page under a One-off runs filter

19. **SC-19 Quirky restarts mid-run**
    - **Given** an active one-off run
    - **When** Quirky restarts
    - **Then** the run resumes the same way a workstream pipeline does, and the chip comes back on the row

### History

20. **SC-20 Pipeline runs…**
    - **Given** a worktree with past one-off runs
    - **When** you pick Pipeline runs… from its menu, or run `quirky pipeline runs --worktree <path> --json`
    - **Then** runs are listed newest first, each with its pipeline, outcome (Finished, Stopped, Worktree removed), time, who started it, stages reached and PR link; Open shows a read-only run details view inside the dialog (each stage with its outcome, handoff notes and the PR link), and one-off runs have no Reopen; with no runs, the dialog says "No pipeline has run on this worktree yet." and offers Run pipeline…

### Other clients

21. **SC-21 Phone**
    - **Given** a one-off run on a worktree visible on the phone
    - **When** you open the phone app
    - **Then** the worktree shows the stage chip, stage decisions can be answered from Needs me, and handoff notes are readable; ✗ the phone has no way to start or stop a run

22. **SC-22 Older desktop client**
    - **Given** a host with one-off runs, and a desktop client that predates them
    - **When** the older client lists workstreams
    - **Then** the run appears as an ordinary workstream named "fix-login-redirect · Bug", and everything else works as for any workstream

## Screens

The signed-off mock is `mock/mock.html`, with its inventory in `mock/screens.md`. Each item below must match the mock.

- Worktree right-click menu, default: Run pipeline… and Pipeline runs… present
- Worktree right-click menu, run active: Run pipeline… disabled with the running stage named; Open current run present
- Worktree right-click menu, remote too old: Run pipeline… disabled with "Update Quirky on <host>…"
- Run pipeline dialog, default: pipeline, goal, collapsed Options, Run
- Run pipeline dialog, dirty and busy: uncommitted-files note and busy warning; Run disabled until a goal is entered
- Run pipeline dialog, folder: git-only pipelines disabled with reasons
- Run pipeline dialog, error: race-lost message with Open that run
- Worktree row with stage chip, running: chip with stage and position; not listed under Workstreams
- Worktree row with stage chip, needs you: chip plus decision badge
- Worktree row with stage chip, stage failed: error-style chip plus badge
- Worktree row with stage chip, finished: chip cleared
- Run dashboard, default: one-off header, pipeline card, Stop run
- Run dashboard, stop confirm: confirmation copy as in SC-17
- Pipeline runs dialog, default: past runs with outcome, starter, stages and PR
- Pipeline runs dialog, empty: empty copy and Run pipeline…

**Open questions (mocked elements with no existing component):**

- [ASK: The uncommitted-files note in the Run pipeline dialog has no existing component. Reuse DeleteWorktreeDirtyChangeHint, or add a new one?]
- [ASK: The busy warning in the Run pipeline dialog has no existing component. Reuse the delete dialog's warning panels, or add a new one?]
- [ASK: The past-run row in Pipeline runs… has no existing component. What should it be built from?]

## Scope and non-goals

**In scope:**

- Run pipeline… and Pipeline runs… in the worktree menu
- The Run pipeline dialog and its guards
- `quirky pipeline run`, `quirky pipeline stop` and `quirky pipeline runs`
- The one-off origin on workstreams, kept out of every workstream list and count
- The row chip and decision badge, auto-archive, Stop run
- Folder workspaces, remote worktrees, and follow-and-answer on the phone

**Non-goals:**

- Starting or stopping runs from the phone
- A command palette entry
- Running on a fresh worktree forked from the picked one
- Promoting a one-off to a full workstream
- Several runs on one worktree at once, or queueing a second run
- Unsaved pipelines, or pipelines edited for one run
- Automatic triggers on an issue, a PR or a schedule
- Approval before agent-started runs
- Reverting the worktree on stop

## Decisions Locked

**Scope**

- A one-off is a single-member workstream that Quirky creates for you
- Gray areas clarified: entry and inputs, who drives the stages, visibility and lifecycle, target and conflicts. The standard set was used, without adhd.

**Entry and inputs**

- Runs start from the worktree menu and from `quirky pipeline run`
- The form asks for a pipeline and a goal. Options holds the start stage and the orchestrator.
- The goal is required, as text or a linked issue
- The default pipeline comes from the issue kind, otherwise the last one used

**Who drives the stages**

- Each run gets one orchestrator, the same as a workstream
- Agent-started runs are allowed without approval
- Decisions go to Needs me, plus a badge on the worktree row

**Visibility and lifecycle**

- The run shows only as a stage chip on the worktree row
- On finish it archives itself, and the worktree, branch and PR stay
- Stop ends sessions, withdraws decisions and keeps every change
- History is under Pipeline runs… in the worktree menu

**Target and conflicts**

- Stages work in the picked worktree and branch
- Uncommitted changes are included, and the form says how many files there are
- One run per worktree. Live agents get a warning. A worktree already in an active workstream is refused (amended 2026-12-10).
- Folder workspaces are allowed, and pipelines with git-only gates are greyed out

**Other**

- Remote worktrees are supported, like remote workstream members, and disabled on hosts that are too old
- The phone can follow a run and answer its decisions, but can't start one
- The CLI returns the run id at once, with `--wait` and `--json`
- Success means going from a right-click to a running stage 1 in one form, with no workstream left to clean up
- Approach: a workstream marked one-off
- UX review: Looks right at v1, with no pins
- `quirky pipeline stop` and `quirky pipeline runs` were added during design and approved with it

## Industry Insights

- **Manual runs are a branch picker plus a short typed form**, and the run then shows where every other run shows. Sources: GitHub's `workflow_dispatch` and GitLab's Run pipeline. ([GitHub docs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow), [GitLab docs](https://docs.gitlab.com/ci/pipelines/))
- **Two agents writing to one checkout is the most-reported failure**, which is why there is one active run per worktree and a warning when another agent is live. ([zylos.ai](https://zylos.ai/research/2026-02-22-git-worktree-parallel-ai-development/), [AppX Lab](https://blog.appxlab.io/2026/04/01/parallel-ai-coding-agents-git-worktrees/))
- **Uncommitted work is what gets lost**, so nothing is reset or reverted by a run or by Stop. ([zylos.ai](https://zylos.ai/research/2026-02-22-git-worktree-parallel-ai-development/))
- **Unwatched runs and processes pile up**, which is why runs archive themselves and there is a clear Stop. ([zylos.ai](https://zylos.ai/research/2026-02-22-git-worktree-parallel-ai-development/))
- **Agent runs work best with a cap on time or cost.** Here the existing per-stage limits cover time, and cost caps stay a non-goal, as in the workstream pipelines spec. ([deep-agent-action](https://www.dipjyoti.dev/blog/2026-06-25-deep-agent-action/))
- The approaches were compared against the code, not with option-by-option web research, because outside tools have no equivalent of Quirky's workstream model.

## Deferred Ideas

- `[tech-spec]` Where the one-off origin is stored, and the full list of workstream surfaces that must filter it out: the sidebar, counts, the switcher, the liaison, workstream CLI lists and mobile lists
- `[tech-spec]` The new runtime capability name, and how a client detects that a host supports one-off runs
- `[tech-spec]` How the "pipeline you ran last" is remembered: per profile, or per repo
- Promoting a one-off run to a full workstream
- A command palette entry and starting runs from the phone

## Glossary

- **One-off run**: a pipeline applied to one worktree through Run pipeline… or `quirky pipeline run`. It is backed by a workstream with a one-off origin.
- **One-off origin**: the marker that keeps such a workstream out of workstream lists and makes it archive itself.
- **Stage chip**: the label on a worktree row showing an active run's current stage and its position.
- **Goal**: the text or issue link that becomes the run's brief.
- **Starter**: who started a run, either you or a named agent session.

## Status & amendments

**Status:** Approved 2026-12-10. Tech spec authored (tech.md: crosses subsystems). The Screens component `[ASK]` items carry into the tech spec.

**Amendments:**

- 2026-12-10: SC-6 settled. `--wait` returns at the first decision or at run end (exit 0 finished, 1 stopped, 3 needs a decision), and `quirky pipeline wait` was added.
- 2026-12-10: SC-9 changed. A worktree in an active workstream is refused rather than warned about, because Quirky keeps a worktree in at most one active workstream.
- 2026-12-10: SC-20 changed. Open shows a read-only run details view in the Pipeline runs dialog instead of the archived dashboard, because archived workstreams have no dashboard. One-off runs are never reopened.
- 2026-12-10: SC-18 settled. Runs on deleted worktrees are listed on the workstream archive page under a One-off runs filter. The status now carries only the Screens component questions into the tech spec.
