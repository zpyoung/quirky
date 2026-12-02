# Issues: a Linear-style replacement for the Quirky ledger

**Status:** Approved (2026-11-30) · Tech spec: authored (crosses main, renderer, shared and CLI)

## Status & amendments

**Amendments:**

- 2026-11-30: The old ledger _renderer UI_ is removed together with delivery step 2. The new Issues page, panel and openers replace every entry point it had, so keeping it would leave dead screens. Step 5 still owns removing the old ledger store code, the `ledger.*` RPC methods and the ledger CLI. Decided during the autonomous build run (owner away); noted in the PR.

## Conceptual model

Issues replaces the ledger. Agents file what they notice but don't fix. You triage it, and issues turn into worktrees, agent runs and PRs. Today's ledger has five typed records and a reviewed flag that agents reset. Its page and panel are built separately, and agent filings don't appear until you refresh. In this project's ledger, all 34 entries are unreviewed and every filer shows as unknown.

Each project has one issue list. A group shows a combined view of its projects. A folder workspace gets its own list, as a project does. Worktree is a filter, not a scope.

**An issue** has:

- a title
- an optional markdown description
- a kind: Bug, Task, Test gap or Idea
- a status
- a priority: Urgent, High, Medium, Low or No priority
- free-form colored labels
- an optional code location (path and line)
- relations
- linked work
- who filed it

Only title and kind are required, and no kind has fields of its own.

**Statuses** are Triage, Backlog, Todo, In Progress, Done and Canceled. Canceled carries a reason: won't do, duplicate, already fixed, or can't reproduce. There is no reviewed flag, because leaving Triage is the review.

**Relations** come in three kinds:

- **Duplicate of:** marking an issue as a duplicate cancels it with reason duplicate and points to the original.
- **Related.**
- **Blocks:** a blocked issue shows a marker and is never handed out as ready work.

**Activity** is one timeline per issue. It mixes comments from you and agents with every change, and records who made each.

**IDs** use one sequence per project, with a prefix you can change in project settings. The default prefix is derived from the project name, as in `QRK-42`.

**Decisions** live in a separate log with their own sequence (`QRK-D3`). Their statuses are Proposed, Accepted, Rejected and Superseded, where Superseded points to the replacement. Each decision has context, decision and consequences, and links to the issues it came from. Decisions never appear in work views or triage counts.

## Data flow

**Filing.** An agent runs `quirky issue create` with a title and kind. Quirky resolves the worktree to its project and attaches the filer:

- the agent and model, when the call comes from a Quirky-launched session
- otherwise "unknown agent"
- the worktree, branch and commit
- a link to the filing session

Before saving, Quirky compares the filing against the project's open and recently closed issues. On a likely match, nothing is saved and the matches go back to the agent. Otherwise the issue saves in Triage. Every open view updates within about a second, and the triage count goes up.

**Triage.** You accept an issue to Backlog or Todo, set its priority, mark it a duplicate, or cancel it with a reason. Agents can do the same.

**Work.** An issue becomes work in one of three ways:

- You choose Start work.
- An agent claims it.
- A branch or PR names its ID.

Start work and claiming move the issue to In Progress and link the session. A merged PR closes the issues it is linked to, as SC-8 describes.

**Staleness.** A Backlog issue untouched for the project's stale period (90 days by default) reappears in Triage, tagged stale.

**Mixed versions.** Clients and hosts update independently. The old `quirky ledger` commands translate onto issues. A new app can read an old host's ledger but can't edit it. A new CLI that reaches an old host gets a clear error.

## Key decisions & rationale

- **One issue type with a kind, not five typed records.** Per-type required flags made agents pick the wrong type or skip filing. The field schema was also copied in four places, so they could drift. Linear handles bugs and features the same way.
- **Decisions live in their own log.** An accepted decision isn't "Done" work, and decisions would clutter triage.
- **Triage replaces the reviewed flag.** One status line is easier to follow than state plus a flag that agent edits reset.
- **Duplicates are stopped at filing.** Today's ledger already has three duplicate pairs, and research found invalid or duplicate reports often outnumber valid ones in agent-filed backlogs. The agent has the context to decide, so it decides before anything is saved.
- **Agents have full rights, and you see what they did.** Agents can do everything you can. _Changed by agents_ with undo makes that safe without making every close wait on you.
- **Claiming is atomic.** Loops like the ledger loop pull work, and two loops must never take the same issue.
- **Body mentions close an issue only with a closing word.** A passing "see QRK-12" in a PR description must not close QRK-12.
- **Issues is built beside the ledger, and the old data is copied, never edited.** This removes the duplicated schema, the 16-operation request and the separate page and panel builds, rather than carrying them. Downgrades still find their data, because research shows on-upgrade migrations cause most of their damage on downgrade.
- **The feature is renamed Issues.** The word ledger also names the Heimdall, terminal-spawn and other internal records.
- **Agents learn from the skill plus an end-of-task step, with no injection.** Research found stale issue references steer agents off task. An end-of-task filing step addresses under-filing without putting unrelated issues in every session.

## Behavior & scenarios

1. **SC-1 An agent files a new bug**
   - **Given** a Claude session Quirky launched in worktree `ledger-feature-redesign`, and no similar issue exists
   - **When** it files a Bug titled "Reattach quarantine armed on 1 of 4 PTY-swap paths" with no location
   - **Then** ✓ the issue saves in Triage with the next ID; ✓ it records the agent, model, worktree, branch, commit and session link; ✓ the CLI prints a one-line hint that a bug without a location is harder to act on; ✓ open views show it and the triage count goes up by one
   - **Data before:** **Project quirky**: next ID QRK-41; triage count 3
   - **Walkthrough:**
     1. Claude runs `quirky issue create --kind bug --title "Reattach quarantine armed on 1 of 4 PTY-swap paths"`
     2. Quirky finds no similar open or recently closed issue
     3. The issue saves as QRK-41 in Triage, filed by Claude (opus*) in ledger-feature-redesign
   - **Data after:** **Issue QRK-41**: ✓ Triage; Bug; No priority; filed by Claude, with session link; **Project quirky**: ✓ triage count 4; ✓ next ID QRK-42

2. **SC-2 An agent's filing matches an existing issue**
   - **Given** QRK-7 "Remote install lock flake" was closed as Done 9 days ago
   - **When** a Codex session files "Remote install lock flakes on first pair"
   - **Then** ✗ nothing is saved; ✓ the CLI returns QRK-7 as a match, labeled a possible regression because it is closed; ✓ the agent can comment on QRK-7, or file again with the flag that says it's a different issue, which saves it in Triage
   - **Data before:** **Issue QRK-7**: Done, 9 days ago
   - **Walkthrough:**
     1. Codex runs `quirky issue create --kind bug --title "Remote install lock flakes on first pair"`
     2. Quirky returns the matches: QRK-7 (Done, possible regression)
     3. (a) Codex comments on QRK-7 with the new sighting; (b) Codex files again with the different-issue flag
   - **Data after:** (a) **Issue QRK-7**: ✓ new comment from Codex; no new issue; (b) **Issue QRK-47**: ✓ Triage; ✓ related to QRK-7

3. **SC-3 You triage an agent filing**
   - **Given** QRK-47 is in Triage
   - **When** you open the triage inbox and press A
   - **Then** ✓ QRK-47 moves to Backlog; ✓ the inbox shows the next issue; ✓ the triage count drops by one; ✓ later agent edits to QRK-47 never move it back to Triage
   - **Data before:** **Issue QRK-47**: Triage; **Project quirky**: triage count 4
   - **Walkthrough:**
     1. You open Triage, where QRK-47 is first
     2. You press A
   - **Data after:** **Issue QRK-47**: ✓ Backlog; activity shows "Accepted by you"; **Project quirky**: ✓ triage count 3

4. **SC-4 You file an issue yourself**
   - **Given** you have `LedgerPanel.tsx` open at line 140, and QRK-33 "Panel filters reset when the worktree changes" is in Todo
   - **When** you press the quick-create shortcut and type "Ledger panel loses filters on workspace switch"
   - **Then** ✓ the location is prefilled; ✓ a non-blocking hint shows QRK-33 as similar; ✓ pressing Enter creates the issue in Backlog with you as the filer
   - **Data after:** **Issue QRK-50**: ✓ Backlog; Bug*; location `src/renderer/src/components/ledger/LedgerPanel.tsx:140`; filed by you

5. **SC-5 A loop claims the next ready issue**
   - **Given** two ledger-loop agents, and these Todo issues: QRK-41 Urgent but blocked by QRK-44, QRK-38 Medium, and QRK-39 Low
   - **When** both agents run the claim command at the same moment
   - **Then** ✓ one agent gets QRK-38, In Progress and linked to its session; ✓ the other gets QRK-39; ✗ neither gets QRK-41, because it is blocked; ✗ no issue is handed to both
   - **Data before:** **Issue QRK-41**: Todo, Urgent, blocked by QRK-44; **Issue QRK-38**: Todo, Medium; **Issue QRK-39**: Todo, Low
   - **Walkthrough:**
     1. Loop A and Loop B each run `quirky issue next --claim`
     2. Loop A's claim lands first and takes QRK-38
     3. Loop B's claim takes the next ready issue, QRK-39
   - **Data after:** **Issue QRK-38**: ✓ In Progress, worked by Loop A; **Issue QRK-39**: ✓ In Progress, worked by Loop B; **Issue QRK-41**: Todo, unchanged

6. **SC-6 You start work in a new worktree**
   - **Given** QRK-38 "Evaluate whether focused handoffs open transcript refs" is in Todo, in a git project
   - **When** you choose Start work, keep the suggested worktree name, pick Claude Code and choose Start
   - **Then** ✓ worktree `qrk-38-focused-handoffs` is created; ✓ Claude starts in it with the issue, its description and its comments as the prompt; ✓ QRK-38 moves to In Progress and links the worktree and session; ✓ its row shows the live marker
   - **Data after:** **Issue QRK-38**: ✓ In Progress; ✓ linked worktree qrk-38-focused-handoffs; ✓ worked by Claude

7. **SC-7 Start work in a folder workspace**
   - **Given** a folder workspace `notes`, which is not a git repo, with issue NTS-4 in Todo
   - **When** you choose Start work
   - **Then** ✗ there is no new-worktree option; ✓ you can send the issue to an open session or start an agent in the folder; ✓ either way, NTS-4 moves to In Progress and links the session

8. **SC-8 A merged PR closes its issues**
   - **Given** PR #812 is on branch `qrk-41-reattach-quarantine`. It is titled "Arm reattach quarantine on all PTY swaps", and its body says "fixes QRK-35, see QRK-12"
   - **When** PR #812 merges
   - **Then** ✓ QRK-41, linked through its branch, moves to Done with PR #812 as evidence; ✓ QRK-35 moves to Done, because a closing word precedes it; ✗ QRK-12 stays as it is and only gains the link; ✗ a PR closed without merging changes no status
   - **Data before:** **Issue QRK-41**: In Progress; **Issue QRK-35**: Todo; **Issue QRK-12**: Backlog
   - **Walkthrough:**
     1. PR #812 is opened. It links to QRK-41 through the branch name, and to QRK-35 and QRK-12 through the body
     2. PR #812 merges
     3. Quirky closes the issues linked through a started worktree, branch name, title, or a body mention after a closing word
   - **Data after:** **Issue QRK-41**: ✓ Done, evidence PR #812; **Issue QRK-35**: ✓ Done, evidence PR #812; **Issue QRK-12**: Backlog, ✓ linked PR #812

9. **SC-9 A stale issue resurfaces**
   - **Given** QRK-14 has been in Backlog, untouched, for 94 days, and the project's stale period is 90 days
   - **When** the stale period passes
   - **Then** ✓ QRK-14 appears in the triage inbox tagged stale and counts toward the badge; ✓ Keep returns it to Backlog and restarts its clock; ✓ Cancel closes it with a reason; ✗ nothing closes on its own

10. **SC-10 An agent closes an issue and you undo it**
    - **Given** QRK-26 is in Todo
    - **When** a Claude session cancels QRK-26 with reason already fixed, and you open triage later
    - **Then** ✓ _Changed by agents_ lists "QRK-26 canceled, already fixed, by Claude"; ✓ Undo restores QRK-26 to Todo; ✓ both changes appear in its activity; ✓ the list doesn't count toward the badge
    - **Data before:** **Issue QRK-26**: Todo
    - **Walkthrough:**
      1. Claude cancels QRK-26 with reason already fixed
      2. You open triage, and _Changed by agents_ shows the change
      3. You choose Undo
    - **Data after:** **Issue QRK-26**: ✓ Todo; activity shows "Canceled by Claude" and then "Restored by you"

11. **SC-11 You and an agent edit the same field**
    - **Given** you are editing QRK-41's description in the side pane
    - **When** Claude saves a new description for QRK-41 before you finish
    - **Then** ✓ the pane shows both versions; ✓ you choose Keep yours or Take theirs; ✗ no edit is silently lost; ✗ no error is shown

12. **SC-12 Existing ledger entries convert on first launch**
    - **Given** the project's ledger holds bug-12, open, high severity, with a file; deferred-6, open, priority medium, with a why-deferred reason; and decision-1, status accepted
    - **When** the new version launches for the first time
    - **Then** ✓ each entry converts into an issue or a decision; ✓ the old ledger file stays untouched; ✓ old IDs keep resolving; ✓ a conversion summary lists what happened
    - **Data before:** **Ledger entry bug-12**: open; high; file `src/main/pty/reattach.ts:88`; **Ledger entry deferred-6**: open; priority medium; why deferred "needs a handoff spike"*; **Ledger entry decision-1**: accepted
    - **Walkthrough:**
      1. Quirky reads the old ledger without writing to it
      2. It maps each type: bug becomes Bug, deferred becomes Task, test-gap becomes Test gap, proposal becomes Idea, and decision becomes a decision record
      3. It maps each state: open becomes Backlog, resolved becomes Done, and archived becomes Canceled (won't do). Severity critical becomes Urgent, and other severities and priorities keep their level
      4. It moves type-specific text into labeled paragraphs in the description, and history into activity
    - **Data after:** **Issue QRK-12***: ✓ Backlog; Bug; High; location `src/main/pty/reattach.ts:88`; alias bug-12; **Issue QRK-6***: ✓ Backlog; Task; Medium; description has a "Why deferred" paragraph; alias deferred-6; **Decision QRK-D1***: ✓ Accepted; alias decision-1; **Old ledger file**: ✓ unchanged

13. **SC-13 Group ledger entries during conversion**
    - **Given** group `platform` holds projects quirky and quirky-mobile, and the group's own ledger has two entries
    - **When** conversion runs
    - **Then** ✓ the two entries go to the first project in the group, quirky, labeled `from-group`; ✓ the conversion summary says so, so you can move them. A group holding exactly one project merges its entries into that project without a label

14. **SC-14 An old agent uses the old commands against a new host**
    - **Given** a skill still runs `quirky ledger file --type deferred --title "Evaluate handoffs" --why-deferred "needs a spike" --priority medium`
    - **When** it runs against a host with Issues
    - **Then** ✓ it creates a Task in Triage with priority Medium and a "Why deferred" paragraph; ✓ the output has the old shape, with the new ID
    - **Data after:** **Issue QRK-51***: ✓ Triage; Task; Medium; filed by unknown agent*

15. **SC-15 A new app reaches an old host**
    - **Given** a paired remote host still runs a version without Issues
    - **When** you open that project's Issues page
    - **Then** ✓ the host's ledger entries show read-only in the new layout; ✓ a banner says the host needs an update to edit issues; ✗ every edit control is disabled; ✓ a new CLI's `quirky issue` calls to that host fail with a "host too old" error, while `quirky ledger` calls still work

16. **SC-16 You browse issues on the page**
    - **Given** project quirky has issues in several statuses
    - **When** you open Issues from the nav
    - **Then** ✓ the Active view lists issues grouped by status, one dense line each; ✓ the nav item shows the triage count; ✓ selecting a row opens the side pane, and the arrow keys move through issues with the pane following; ✓ the board toggle shows the same issues as columns, and dragging a card changes its status
    - **Screen states:**

      | Element       | Shown                                                                                     |
      | ------------- | ----------------------------------------------------------------------------------------- |
      | Row           | priority, ID, kind, title, labels, live marker, filed by, age                             |
      | Live marker   | ✓ "Codex working" while an agent works it; ✓ "PR #812 · checks passing" when a PR is open |
      | Nav badge     | ✓ triage count, stale included; ✗ nothing at zero                                         |
      | Notifications | ✗ never a toast or macOS notification                                                     |

## Screens

The signed-off mock is in [mock/mock.html](mock/mock.html), with its inventory in [mock/screens.md](mock/screens.md). It is the visual target. Execution rebuilds it in the app's own components and does not reuse mock code. The UX review closed as _Looks right_ at version 1, with no pins.

**Acceptance (each must match the mock):**

- [ ] Issues page, list: default
- [ ] Issues page, list: empty
- [ ] Issues page, list: loading
- [ ] Issues page, list: error (can't reach host, with Retry)
- [ ] Issue open in side pane: default
- [ ] Issue open in side pane: conflict
- [ ] Issues page, board: default (empty matches the list's empty state)
- [ ] Triage inbox: default
- [ ] Triage inbox: stale
- [ ] Triage inbox: empty
- [ ] Quick-create: default
- [ ] Quick-create: similar
- [ ] Start work: default (new worktree)
- [ ] Start work: existing (send to open session)
- [ ] Decisions: default
- [ ] Decisions: empty
- [ ] Right-sidebar Issues panel: default
- [ ] Right-sidebar Issues panel: empty

**Open questions.** These mocked elements have no matching component in `src/renderer/src/components/ui/`, so each needs a component designed under `docs/STYLEGUIDE.md`:

- Dense issue row
- Live marker
- Empty state
- Activity feed
- Properties rail entries (location, relations, linked work, filed by)
- Conflict picker
- Board column
- Triage queue and card
- Duplicate hint (triage and quick-create)
- Changed by agents list
- Inbox-empty state
- Decision list and detail
- Superseded-by link
- Open-session list
- Panel tab badge
- Compact panel row

## Scope & non-goals

**In scope:**

- The issue and decision model and its conversion
- The `quirky issue` CLI, with `quirky ledger` kept as an alias
- Claiming
- The desktop UI shown in the mock
- Live updates and the triage badge
- Start work, PR linking and close-on-merge
- Stale resurfacing and _Changed by agents_
- Mixed-version compatibility
- Mobile browse and triage, in a later phase

**Delivery order:**

1. The model, store and conversion, plus the `quirky issue` CLI with the `ledger` alias, claiming, and the updated skill. Today's ledger UI keeps working through the translation.
2. The desktop UI.
3. The workflow automation.
4. Mobile browse and triage.
5. Removal of the old ledger UI and store code once nothing supported depends on them. The `quirky ledger` alias stays.

**Not in scope:**

- Sub-issues, cycles, nested projects and assignees
- Custom statuses
- OS notifications and toasts
- Syncing with GitHub Issues or Linear
- Single-key navigation outside the triage inbox
- Start work and the board on mobile
- Injecting issue summaries into agent sessions
- Automatically canceling stale issues

**It worked if:**

- Triage stays near empty, because agent filings get a call within a few days.
- Duplicate pairs stop appearing, because repeat sightings land as comments.
- Most Done issues have a linked PR or commit.
- You look here daily for what's next, and loops pull their work through claiming.

## Decisions Locked

**Purpose and scope**

- Problems to solve: entries rot; the UI is hard to use; the types and fields don't fit; entries don't turn into work.
- Layers open for change: desktop UI, agent CLI and skill, model and storage, workflow automation.
- Target feel: like Linear or ClickUp.
- One design, delivered in phases.
- Approach: build Issues beside the ledger, convert it, then remove the ledger.

**Work-item model**

- One issue with a kind (Bug, Task, Test gap, Idea); no per-kind required fields.
- A separate decision log with ADR statuses.
- One priority field: Urgent, High, Medium, Low, No priority.
- Project prefix plus number (`QRK-42`), with old IDs as aliases. Decisions use `QRK-D` (my call, approved in design).
- Free-form project labels.
- Relations: duplicate, related, blocks. No sub-issues.
- Project lists only. Groups are combined views and worktree is a filter. Folder workspaces get their own list.
- Automatic conversion, with old IDs as aliases and history kept. Group ledgers follow SC-13 (my call, approved in design).

**Status workflow**

- Statuses: Triage, Backlog, Todo, In Progress, Done, and Canceled with a reason.
- Agent filings start in Triage, and yours start in Backlog.
- Agents can set any status.
- Stale Backlog issues resurface in Triage after 90 days, a period set per project. Nothing closes on its own.

**Agent filing**

- Title and kind are required, with a hint for bugs missing a location.
- Duplicates: the agent decides at filing time. Quick-create shows a non-blocking hint.
- An activity feed holds comments and changes.
- Filed by: the agent, model, worktree, branch, commit and session link, or "unknown agent" (my call, approved in design).

**Issue to work**

- Start work opens a new worktree or sends the issue to an open session. Folder workspaces get open session or an agent in the folder.
- Claiming takes the next ready issue atomically. There is no assignee field.
- Links come automatically from started worktrees and from branches or PRs that name the ID.
- On merge, an issue moves to Done. A body mention needs a closing word (my call, approved in design).

**Views and layout**

- An Issues page plus a compact right-sidebar panel built from the same parts.
- A list grouped by status, with a board toggle.
- A dedicated triage inbox with single-key actions.
- Built-in views plus saved filters.

**Density**

- One dense line per row.
- The issue opens in a side pane.
- Content on the left, with a properties rail on the right.

**Interaction**

- Basic shortcuts. The triage inbox keeps its single-key actions.
- A quick-create box.
- Editing in place, with a picker for concurrent edits.
- Default, rebindable shortcuts to open Issues and to quick-create.

**Live updates**

- Every view is live, on local and remote hosts.
- The triage count shows as a badge.
- No notifications.
- _Changed by agents_ has undo.

**Other**

- Success criteria: all four in Scope.
- Mobile gets browse and triage in a later phase.
- The feature is named Issues.
- Agents learn from the skill and AGENTS.md plus an end-of-task step.
- UX review: Looks right at version 1.

## Industry Insights

- **Filing outpaces fixing.** In one team's agent-filed tracker, 155 of 300 open issues were waiting on a human decision. This is why triage is first-class and stale issues resurface. ([Hutchison, 2026](https://allen.hutchison.org/2026/08/25/the-backlog-was-a-coping-mechanism/))
- **"Already fixed" must be a valid outcome.** Agents "fix" correct code 36 to 68% of the time unless "not present" is an explicit option. This is why Canceled has an _already fixed_ reason. ([ETH SRI](https://www.sri.inf.ethz.ch/blog/fixedcode))
- **Stale references steer agents.** Agents acted on TODO and FIXME bug references in 6% of encounters, using 77% more tokens. This is why nothing is injected into sessions. ([Google, Agent Distraction](https://developers.googleblog.com/agent-distraction/))
- **Search before filing, and let a human merge.** Agent filings without duplicate checks were noisy until a filing skill was added. Linear suggests duplicates and a person accepts them. ([vscode-dotnettools #3329](https://github.com/microsoft/vscode-dotnettools/issues/3329), [Linear Triage Intelligence](https://linear.app/now/how-we-built-triage-intelligence))
- **Keep provenance separate from blocking links, and claim atomically.** Beads separates "discovered-from" from "blocks", and `--claim` sets the assignee and in-progress in one step. ([Beads README](https://github.com/gastownhall/beads), [Beads architecture](https://martianlee.github.io/posts/2026-04-13-beads-architecture))
- **Decision logs decay without supersede links.** In a repo of 141 ADRs, 13 were superseded or reversed. This is why decisions have Superseded with a pointer. ([Connell](https://www.andrewconnell.com/articles/architecture-decision-records-ai-agents/), [MADR](https://adr.github.io/madr/))
- **Keep statuses few.** Guidance caps a workflow at 5 to 8 statuses, and says to add one only if you'd query on it. ([ONES](https://ones.com/blog/adding-custom-statuses-to-jira-workflows-5-common-mistakes-to-avoid/))
- **Replace beside, and stay safe on downgrade.** Strangler replacement beats rewriting in place. Most damage from on-upgrade migrations happens on downgrade, which is why the old ledger file is never edited. ([Fowler](https://martinfowler.com/bliki/StranglerFigApplication.html), [Stripe online migrations](https://stripe.com/blog/online-migrations), [quark #3127](https://github.com/autobutler-org/quark/issues/3127))
- **Negotiate capabilities, not versions.** A missing capability means unsupported, which is the model for mixed-version hosts. ([LSP 3.17](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/))
- **External trackers don't fit.** GitHub caps content writes at 80 a minute and 500 an hour, and it doesn't serve folder workspaces. Beads had 2026 reports of wiped and mis-migrated databases. ([GitHub rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [beads #2573](https://github.com/steveyegge/beads/issues/2573))

## Deferred Ideas

Discussion stayed within scope. These are build questions for the tech spec:

- `[tech-spec]` Storage engine for issues, activity and decisions. Embedded SQLite needs its Electron ABI checked. A bad file must not disable every project, as it does today.
- `[tech-spec]` How a duplicate is matched: title similarity, location, and the window for "recently closed".
- `[tech-spec]` The transport for live updates across local and remote hosts, and how they are coalesced.
- `[tech-spec]` How long the old-host and old-CLI translation layers stay, and the rule for retiring them.
- `[tech-spec]` Declaring the upstream-owned files the old ledger PR touched (DEFER-10), so an upstream sync doesn't revert the new feature's wiring.
- `[tech-spec]` Whether ID prefixes must be unique across projects, and how a prefix change keeps old IDs resolving.
- `[tech-spec]` How the session that filed or claimed an issue is verified, and what "unknown agent" covers.

## Glossary

- **Issue:** one piece of work or observation in a project's list.
- **Kind:** Bug, Task, Test gap or Idea. It sets the icon and template, not the required fields.
- **Triage:** the inbox status for agent filings and resurfaced stale issues. Leaving it is the review.
- **Ready:** in Todo and not blocked.
- **Claim:** an agent taking the next ready issue and moving it to In Progress in one step.
- **Linked work:** the worktrees, branches and PRs tied to an issue.
- **Closing word:** a word such as "fixes", "closes" or "resolves" before an ID in a PR body.
- **Changed by agents:** the triage inbox section that lists agent status changes since you last looked, each with undo.
- **Decision:** an ADR-style record in the separate decision log.
- **Translation:** the layer that lets old `quirky ledger` commands and old hosts work with Issues.
