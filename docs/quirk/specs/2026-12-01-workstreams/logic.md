# Workstreams: one entry point for a task that spans repos

**Status:** Approved (2026-12-01) · Tech spec: authored (crosses main, renderer, shared, CLI and mobile)

## Status & amendments

**Amendments:**

- 2026-12-01: After sign-off, three gaps were closed with the user. (1) Branches: the first worker in a repo uses the workstream's shared branch; each additional worker in the same repo, on any host, gets its own worktree on a suffixed branch, which the orchestrator merges into the shared branch before opening the draft PR. SC-2 and SC-8 are updated, and SC-13 is added. (2) Todo behavior: the orchestrator creates, assigns and completes todos; a todo you add, edit or reorder wakes it; you may tick one done yourself; "waiting on you" mirrors an open escalation on that todo's worker. SC-14 is added. (3) Examples use made-up repo, ticket and branch names because the repo is public.
- 2026-12-01 (tech spec): The write boundary has two layers, because Quirky can only gate actions that go through its own API. Quirky actions that change a non-member always ask you, whatever your approval settings. The orchestrator's direct file edits are limited by its agent's own permission settings to the workstream folder, so an edit elsewhere surfaces as that agent's normal permission request in the orchestrator chat. SC-6 and the autonomy decision are updated. Chosen by the user.

## Conceptual model

A **workstream** is one task that spans repos. You start it from a name or a tracker item and work it through one agent, the orchestrator. The orchestrator creates the worktrees and agent sessions the task needs, in whichever repos and on whichever hosts they live. It replaces the hand-run `task-workspace` skill, which gives each ticket a folder plus a worktree per repo, with a Quirky-native version that has an orchestrator on top.

A workstream has five parts:

- **A record.** It is owned by the host the workstream was created on, and holds the name, an optional tracker link, the shared branch name, settings (worker cap, default worker agent), members and todos.
- **A folder** on that host (`~/quirky/workstreams/<slug>/`), outside any repo, seeded with `brief.md`, `plan.md` and `log.md`. It is the orchestrator's working directory. Anything you drop in it is context.
- **An orchestrator.** One agent session runs in the folder and carries the workstream's identity. It is your entry point, and with you it is the only writer of the docs and todos.
- **Members.** These are workspaces, either git worktrees or folders, on any connected host. Each is _owned_, because the workstream created it, or _attached_, because it existed already. A workspace belongs to at most one workstream.
- **Workers.** These are agent sessions the orchestrator starts in members. Each starts with a self-contained brief. A worker is an ordinary Quirky session that you can open and talk to.

The tree is flat. The orchestrator sits at the root, with its workers under it grouped by repo. There are no sub-workstreams.

Two things make this more than a sidebar grouping. Quirky enforces the workstream's rules itself (the worker cap, the write boundary and escalation), so a confused orchestrator can't exceed them. And the task's state lives outside the orchestrator's session, so the work survives the orchestrator crashing or running out of context.

## Data flow

**Starting.** You enter a name or a tracker key. Quirky creates the record and the folder and seeds `brief.md`. When there is a tracker item, the seed comes from its title, description and acceptance criteria. Quirky then starts the orchestrator in the folder with standing instructions: read the docs, keep the todos and `log.md` current, brief every worker, and report milestones.

**Delegating.** The orchestrator asks Quirky to create an owned worktree, on whichever host has that repo. The first worker in a repo uses the shared branch; a second worker in the same repo, on any host, gets its own worktree on a suffixed branch (`…-2`, or a named suffix). It then asks Quirky to start a worker there with a brief and any files it attaches. Quirky copies those files to the worker's host. Quirky refuses a launch that would exceed the worker cap. The new worker becomes a member session and appears in the sidebar and the workstream panel at once.

**Waiting.** The orchestrator ends its turn instead of polling. Quirky wakes it when a worker finishes, asks a question, hits a permission prompt, or stops. Each wake carries a short summary, never the worker's transcript.

**Escalating.** For each worker prompt, the orchestrator either answers it, when your _Agent may confirm_ setting allows, or escalates it to you. An escalation appears as a question card in the orchestrator chat, flags the worker and the roll-up as _needs you_, and sends a notification. Answering it on desktop, on mobile, or in the worker itself settles it everywhere.

**Todos.** The orchestrator creates, assigns and completes todos through Quirky. A todo shows _waiting on you_ while its worker has an open escalation. A todo you add, edit or reorder wakes the orchestrator, which picks it up or asks you about it. You can tick a todo done yourself, and the orchestrator is told.

**Recording.** The orchestrator updates todos and appends decisions to `log.md`. Quirky writes every structural action (worktree created, worker started, todo changed, PR opened, worktree removed) to the workstream's activity, which the orchestrator chat shows inline.

**Recovering.** If the orchestrator's session ends, Quirky resumes that conversation. If resuming fails, Quirky starts a fresh orchestrator, which reads the docs, the todos and each member's status before it acts. Workers keep running throughout.

**Opening PRs.** Before opening a repo's draft PR, the orchestrator merges each suffixed branch in that repo into the shared branch, so each repo gets one PR.

**Closing.** The close sheet reads each member's git and PR state. Quirky removes only the owned members you leave checked, detaches attached members, and moves the record and folder to the archive. Reopening an archived workstream starts a fresh orchestrator from its docs.

## Key decisions & rationale

- **Quirky enforces the rules, not the prompt.** The worker cap, the write boundary and escalation all run through Quirky's API. A rule written in a prompt is only a preference, while a rule the tool enforces always holds (see Industry Insights).
- **It is built on the existing orchestration layer.** Worker launch, durable mailboxes and wake-on-event already exist in Quirky's orchestration runtime. A workstream adds a scope around them rather than a parallel system, which follows the repo's reuse-before-reimplementing rule. The alternatives were a folder workspace that parents its members through lineage, and the agents' own team features. The first leaves every rule in the prompt. The second ties workers to one vendor, doesn't survive a resume, and its workers aren't Quirky sessions.
- **Todos live in the workstream record, not in `plan.md`.** The panel, mobile and the roll-up need structured state, and agents are less likely to clobber a structured list than free Markdown. `plan.md` keeps the narrative: the approach and the reasoning behind it.
- **One branch per worktree.** Git can't check out one branch in two worktrees, and two hosts pushing one branch diverge, so a second worker in a repo gets a suffixed branch that the orchestrator merges back. The cost is a merge step; the gain is parallel workers without file collisions.
- **Shared state has one agent writer.** Only you and the orchestrator write the docs and todos. Workers report back instead of writing, which avoids the stale and conflicting shared notes that multi-writer setups produce.
- **The folder is plain files, not git.** You can edit it with any tool, and nothing is pushed anywhere. The cost is that there is no history, so `log.md` is append-only by convention.
- **The orchestrator has full autonomy inside the workstream and goes through a gate outside it.** Inside its members, the orchestrator may even remove a worktree that holds unsaved work, and Quirky logs every removal. Outside the workstream, Quirky actions always ask you, and the orchestrator's own file edits are limited by its agent's permissions to the workstream folder (amended 2026-12-01).
- **Workers on other hosts get copies, not sync.** A worker on another host receives its brief plus the files the orchestrator attaches, copied once. Nothing keeps those copies in sync.
- **Older clients degrade quietly.** A client that doesn't know about workstreams shows the members as ordinary workspaces in their repo groups, and hides the Workstreams section.
- **The UI says "workstream", never "task".** In the sidebar, _Tasks_ already means tracker items, and in orchestration _task_ already means a unit of work.

## Behavior & scenarios

1. **SC-1 Start a workstream from a ticket**
   - **Given** a Jira item ACME-412 "Charge sales tax at checkout" assigned to you
   - **When** you enter `ACME-412` in New workstream and create it with Claude Code as orchestrator
   - **Then** the workstream is named from the ticket, linked to it, and its `brief.md` is seeded from the ticket; the folder holds `brief.md`, `plan.md` and `log.md`; the orchestrator is running in the folder; the workstream appears under Workstreams in the sidebar and its home opens
   - **Data before:** **Jira item ACME-412**: "Charge sales tax at checkout", In progress; **Workstreams**: ACME-398 webhook retries
   - **Walkthrough:**
     1. You type `ACME-412`; the dialog shows the matched item
     2. You choose Create workstream
     3. Quirky creates the record and the folder `~/quirky/workstreams/acme-412-checkout-tax`* and seeds `brief.md`
     4. Quirky starts the orchestrator (Claude Code) in the folder
   - **Data after:** **Workstream "ACME-412 checkout tax"**: ✓ linked to ACME-412; ✓ branch `you/acme-412-checkout-tax`*; ✓ docs brief.md, plan.md, log.md; ✓ orchestrator working; 0 members; **Workstreams**: ACME-412 checkout tax, ACME-398 webhook retries

2. **SC-2 Fan out across repos and hosts**
   - **Given** the ACME-412 workstream with no members
   - **When** the orchestrator decides it needs api locally, web locally, and a second web worker on the devbox
   - **Then** the first worker in each repo gets an owned worktree on the shared branch; the second web worker gets its own owned worktree on the devbox on a suffixed branch; three workers start, each with its own brief; each appears as a member session in the sidebar and the panel; the panel shows the cap in use
   - **Data before:** **Workstream "ACME-412 checkout tax"**: 0 members; cap 4
   - **Walkthrough:**
     1. The orchestrator creates the api worktree on `you/acme-412-checkout-tax`, and starts tax-calc (Claude) there with a brief
     2. The orchestrator creates the web worktree on the same branch, and starts tax-ui (Codex) there
     3. The orchestrator creates a web worktree on the devbox on `you/acme-412-checkout-tax-2`, and starts tax-e2e (Claude) there over SSH, attaching `tax-rates-2027.csv`*, which Quirky copies to the devbox
   - **Data after:** **Workstream "ACME-412 checkout tax"**: ✓ members api (owned, shared branch), web (owned, shared branch), web on devbox (owned, branch -2); ✓ workers tax-calc, tax-ui, tax-e2e; ✓ "Workers 3 of 4"

3. **SC-3 The worker cap holds**
   - **Given** a workstream with a cap of 4 and four workers running
   - **When** the orchestrator tries to start a fifth worker
   - **Then** ✗ Quirky refuses the launch with a cap error; the orchestrator is told it must wait for, or stop, a worker; no worktree or session is created
   - **Data before:** **Workstream "ACME-412 checkout tax"**: 4 running workers; cap 4
   - **Walkthrough:**
     1. The orchestrator asks Quirky to start "tax-docs"*
     2. Quirky checks the cap: 4 of 4
   - **Data after:** **Workstream "ACME-412 checkout tax"**: ✗ launch refused; still 4 running workers

4. **SC-4 An escalation reaches your phone and you answer it there**
   - **Given** tax-ui asks to add a new production dependency, and your _Agent may confirm_ setting doesn't let the orchestrator decide that
   - **When** the orchestrator escalates it, and you answer on Quirky Mobile
   - **Then** the orchestrator chat shows a question card; the tax-ui row and the workstream roll-up show _needs you_; you get a notification; your answer reaches tax-ui; the card, the flags and the notification clear on every device
   - **Data before:** **Workstream "ACME-412 checkout tax"**: roll-up 0 needs you, 3 working; **tax-ui**: working
   - **Walkthrough:**
     1. tax-ui asks to add decimal.js
     2. The orchestrator escalates with two options: "Write the helper instead" or "Allow decimal.js"
     3. Your phone notifies you; you open the workstream and pick "Write the helper instead"
   - **Data after:** **Workstream "ACME-412 checkout tax"**: ✓ roll-up 0 needs you, 3 working; **tax-ui**: ✓ working, told to write the helper; **log.md**: ✓ "No new dependency; local half-even helper"*

5. **SC-5 Step into a worker directly**
   - **Given** tax-ui is a member session
   - **When** you open tax-ui from the panel and send it a message
   - **Then** it opens in its own workspace (its chat, terminal and changes) with a breadcrumb back to the workstream; your message goes straight to tax-ui; the orchestrator learns what changed on its next wake
   - **Screen states:**

     | Element       | Shown                                                                     |
     | ------------- | ------------------------------------------------------------------------- |
     | Breadcrumb    | ✓ "ACME-412 checkout tax / web" links back to the workstream home         |
     | First message | ✓ the brief, labelled "Brief from the ACME-412 orchestrator"              |
     | Composer hint | ✓ "Message tax-ui directly… (the orchestrator sees it on its next check)" |

6. **SC-6 Writes outside the workstream go through the gate**
   - **Given** the orchestrator wants to edit a worktree that is not a member of its workstream
   - **When** it makes the change
   - **Then** (a) a Quirky action that changes it (creating or removing a worktree there, starting a worker, sending to its terminal, a Quirky file write) asks you first, whatever your approval settings; (b) a direct file edit with the orchestrator's own tools surfaces as the agent's normal permission request in the orchestrator chat; reading that worktree needs no approval; once you approve, the action is attributed to the orchestrator
   - **Data before:** **Worktree quirky/main**: not a member
   - **Walkthrough:**
     1. The orchestrator reads a file in quirky/main, and no prompt appears
     2. The orchestrator tries to start a worker there through Quirky
     3. Quirky shows an approval prompt naming the orchestrator and the change
   - **Data after:** **Worktree quirky/main**: ✓ worker started after you approve; ✗ nothing started if you deny

7. **SC-7 The orchestrator dies and a new one carries on**
   - **Given** the orchestrator's context fills up and Quirky can't resume its conversation
   - **When** Quirky starts a fresh orchestrator
   - **Then** the home shows a restarting banner; the new orchestrator reads `brief.md`, `plan.md`, `log.md`, the todos and each member's status before acting; workers keep running throughout; work continues from the next open todo
   - **Data before:** **Todos**: 2 of 5 done; **Workers**: tax-calc done, tax-ui working, tax-e2e working
   - **Walkthrough:**
     1. The orchestrator session ends and the resume fails
     2. Quirky starts a new orchestrator in the folder; the banner appears
     3. The new orchestrator reads the docs and todos and checks the 3 workers; tax-ui finished during the gap
   - **Data after:** **Todos**: ✓ 2 of 5 done, nothing lost; **Orchestrator**: ✓ working on "Tax row in the order summary" (reviewing tax-ui's diff); **Workers**: ✓ unchanged

8. **SC-8 Draft PRs, never a PR merge**
   - **Given** the workers' changes pass their checks
   - **When** the orchestrator finishes the code
   - **Then** it merges each suffixed branch into its repo's shared branch, pushes the shared branches, and opens one draft PR in each repo, each linking the others and the ticket; you get a milestone notification; ✗ it never marks a PR ready and never merges a PR
   - **Data after:** **api**: ✓ draft PR #881*; **web**: ✓ draft PR #1204*; **Jira item ACME-412**: ✓ both PRs linked

9. **SC-9 Close with unsafe work**
   - **Given** two owned worktrees, one merged and clean and one with unpushed commits, and one attached folder
   - **When** you close the workstream
   - **Then** the sheet preselects the clean merged worktree for removal; it leaves the unpushed one unchecked, with a warning that the work exists only there; the attached one shows "Detach only"; on confirm, only checked worktrees are removed, the others stay on disk detached, and the workstream and its folder move to the archive
   - **Data before:** **api/acme-412-checkout-tax**: owned, PR merged, clean; **web/acme-412-checkout-tax**: owned, 3 unpushed commits; **docs/main**: attached
   - **Walkthrough:**
     1. You choose Close workstream…
     2. The sheet shows api checked, web unchecked with a warning, and docs as Detach only
     3. You choose "Remove 1 and close"
   - **Data after:** **api/acme-412-checkout-tax**: ✓ removed; **web/acme-412-checkout-tax**: ✓ kept, detached; **docs/main**: ✓ detached; **Workstream "ACME-412 checkout tax"**: ✓ archived

10. **SC-10 Reopen from the archive**
    - **Given** an archived workstream whose folder is intact, with one former member still on disk
    - **When** you choose Reopen
    - **Then** the workstream returns to the sidebar; a fresh orchestrator starts from its docs; the member still on disk rejoins; the orchestrator recreates removed worktrees only if the work needs them
    - **Data before:** **Archived "ACME-377 refund webhooks"**: folder intact; web worktree still on disk*
    - **Data after:** **Workstream "ACME-377 refund webhooks"**: ✓ active; ✓ orchestrator working; ✓ web rejoined

11. **SC-11 The orchestrator removes a worktree that holds unsaved work**
    - **Given** an owned member with uncommitted changes, and an orchestrator that decides the work is superseded
    - **When** the orchestrator removes it
    - **Then** Quirky removes it without asking, because full autonomy inside the workstream includes this; the removal and what was lost are written to the activity and to `log.md`
    - **Data after:** **web/tax-ui-spike***: ✓ removed; **Activity**: ✓ "Removed web/tax-ui-spike (2 modified files discarded)"*

12. **SC-12 An older client sees ordinary workspaces**
    - **Given** a Quirky Mobile build that predates workstreams, paired with a desktop that has the ACME-412 workstream
    - **When** you open the mobile app
    - **Then** the members appear as ordinary workspaces in their repo groups; no Workstreams section appears; nothing errors

13. **SC-13 A second worker in the same repo merges back**
    - **Given** tax-ui on web's shared branch and tax-e2e on web's suffixed branch `-2`, both done
    - **When** the orchestrator prepares web's draft PR
    - **Then** it merges `-2` into the shared branch; a merge conflict is resolved by the orchestrator or escalated to you; the PR is opened from the shared branch only; the `-2` worktree stays a member until you close the workstream
    - **Data before:** **web, shared branch**: tax-ui's 4 commits*; **web, branch -2**: tax-e2e's 2 commits*
    - **Walkthrough:**
      1. The orchestrator merges `you/acme-412-checkout-tax-2` into `you/acme-412-checkout-tax`
      2. The orchestrator pushes the shared branch and opens the draft PR
    - **Data after:** **web, shared branch**: ✓ 6 commits plus a merge; **Draft PR #1204***: ✓ from the shared branch

14. **SC-14 You add a todo**
    - **Given** the orchestrator is idle, waiting on workers
    - **When** you add "Update the release notes" in the workstream panel
    - **Then** the todo appears unassigned; the orchestrator wakes, and either assigns it (to itself or a new worker) or asks you about it in the chat; ticking a todo done yourself tells the orchestrator without reopening the work
    - **Data before:** **Todos**: 2 of 5 done
    - **Walkthrough:**
      1. You add "Update the release notes"
      2. Quirky wakes the orchestrator with "You added a todo"
      3. The orchestrator assigns it to itself
    - **Data after:** **Todos**: ✓ 2 of 6 done; ✓ "Update the release notes" in progress, orchestrator

## Screens

The signed-off mock (v3) is [`mock/mock.html`](mock/mock.html), with the inventory in [`mock/screens.md`](mock/screens.md) and the review history in [`mock/review.json`](mock/review.json). It shows the visual target in Quirky's dark theme. Execution rebuilds it from the app's own components and never lifts mock code.

Acceptance:

- [ ] Workstream home, default: matches mock (Workstreams section above Projects with roll-up; orchestrator chat with inline activity rows; right-panel Workstream tab with header, Todos, Sessions, Context, Close)
- [ ] Workstream home, needs you: matches mock (question card in the chat, amber roll-up, needs-you on the worker and its todo)
- [ ] Workstream home, orchestrator restarting: matches mock (banner; read and checked activity rows)
- [ ] Workstream home, empty: matches mock (call to action; empty Workstreams section)
- [ ] New workstream, default: matches mock
- [ ] New workstream, from ticket: matches mock (matched tracker item preview)
- [ ] New workstream, error: matches mock (ticket already has a workstream, with a link to it; Create disabled)
- [ ] Member workspace, default: matches mock (breadcrumb; brief as first message)
- [ ] Close workstream, default: matches mock
- [ ] Close workstream, unsafe: matches mock (unsafe member unchecked and flagged)
- [ ] Archived workstreams, default: matches mock
- [ ] Archived workstreams, empty: matches mock
- [ ] Quirky Mobile, default: matches mock (list with roll-ups)
- [ ] Quirky Mobile, chat: matches mock (member strip; escalation card; composer)

Open questions from the inventory's gaps (mocked elements with no existing component):

- Collapsed workstream row with roll-up: a new row type, or an extension of the project-group header?
- Workstream header in the panel (ticket badge, branch, cap bar): a new panel section.
- Orchestrator activity rows in the chat: a new transcript row kind, or tool rows with a workstream glyph?
- Orchestrator restarting banner: reuse an existing notice component in the chat?
- New workstream inline error: the dialog's error treatment.
- Member breadcrumb: a new header element on member workspaces.
- Close sheet "Detach only" note: an extension of the delete-worktree dialog's rows.
- Archived workstream row: a new list row.
- Mobile workstream list, orchestrator chat and member strip: new mobile surfaces.

## Scope & non-goals

**In scope:**

- The workstream record, folder and seeded docs
- The sidebar section and roll-ups
- The home and its right-panel tab (todos, sessions, context)
- Create from a name or a tracker item
- Orchestrator start, resume and restart
- Worker launch with briefs and attached files, across hosts
- The enforced worker cap
- Escalation and notifications
- The write boundary
- Draft PRs
- The close sheet, archive and reopen
- The mobile list, orchestrator chat and member status
- Folder workspaces as members
- Quiet degradation on older clients

**Non-goals:**

- Sub-workstreams or nested orchestrators
- Merging PRs or marking them ready
- Creating, closing or editing docs on mobile
- Importing existing task-workspace tickets
- Syncing the workstream folder to other hosts (workers get copies of attached files only)
- Versioning the folder in git, or sharing workstreams with teammates
- A workspace in two workstreams at once
- Token budgets or cost caps beyond the worker count

## Decisions Locked

**Framing**

- The feature is a Quirky-native version of the task-workspace skill, with an orchestrator on top
- The spec covers the full feature; the build may be staged in the plan
- The UI calls it **Workstreams** (one is a workstream)

**Membership**

- The tree is flat: one orchestrator and its workers, grouped by repo, with no subtasks
- Members are created (owned) or attached; attached members are only detached on close
- A workspace belongs to at most one workstream
- Members can be any workspace kind (git worktree or folder) on any connected host; the workstream and its orchestrator live on one host
- Owned worktrees share one branch name derived from the workstream; a second worker in the same repo gets its own worktree on a suffixed branch, merged back before the draft PR (amended 2026-12-01)
- A tracker link is optional; a workstream can start from a tracker item through the existing task providers
- Closing opens a review sheet with safe defaults; the workstream and its docs are archived, not deleted

**UI**

- A Workstreams section sits above Projects; members nest under their workstream and leave their repo group
- The home is the orchestrator chat plus a right-panel Workstream tab (todos, sessions, context)
- A collapsed row shows a roll-up (needs you, working, done), with needs you highlighted
- Creating asks for a name or ticket only; the orchestrator creates worktrees as needed
- A member opens in its own workspace with a breadcrumb back
- Mobile has the list with roll-ups, the orchestrator chat, member status, and jumping into members; docs are read-only there, and creating and closing stay desktop-only
- Todos sit at the top of the workstream panel and are structured items in the record; `plan.md` keeps the narrative
- The orchestrator owns todos; a todo you add, edit or reorder wakes it; you can tick one done; _waiting on you_ mirrors an open escalation (amended 2026-12-01)
- UX review: signed off at mock v3

**Context**

- The folder is a plain folder that Quirky manages on the workstream's host; it is the orchestrator's working directory and is not in git
- The starter docs are `brief.md`, `plan.md` and `log.md`
- You and the orchestrator write the docs; workers report back and may read them
- A worker starts with a self-contained brief plus the folder path
- A worker on another host gets its brief plus files the orchestrator attaches, copied rather than synced
- A dead orchestrator is resumed when possible, otherwise restarted from the docs, todos and member status
- Closed workstreams can be searched; the folder stays readable; Reopen starts a fresh orchestrator

**Orchestrator control**

- The orchestrator may do anything inside its workstream, including destructive actions
- Inside the workstream it may remove worktrees even with unsaved or unpushed work, and the removal is logged
- Reads are allowed anywhere; Quirky actions outside its members always ask you; its own file edits are limited by its agent's permissions to the workstream folder (amended 2026-12-01)
- It answers routine worker prompts and escalates the rest, following _Agent may confirm_
- It pushes and opens linked draft PRs, and never merges
- Quirky enforces a worker cap, 4 concurrent per workstream by default, adjustable
- You pick the orchestrator agent (your default agent is preselected), and it picks each worker's agent and model from your enabled agents
- Only needs-you events and reported milestones notify you

**Essentials**

- Success means:
  - a real multi-repo ticket goes from start to linked draft PRs without the skill
  - one place shows status and what needs you
  - nothing is lost across restarts
  - you can unblock from your phone
- An older client shows members as ordinary workspaces
- There is no import of existing tickets

**Approach**

- A Workstream entity on Quirky's orchestration layer (app-enforced rules, wake on events)

## Industry Insights

- **Enforce limits in the tool, not the prompt.** One orchestrator burned 1–2M tokens per task until its budget rule moved into a hook: "A budget rule in a prompt is a preference. A budget rule in a PreToolUse hook is an invariant." ([postmortem](https://dev.to/akashy/my-agent-orchestrator-burned-1-2m-opus-tokens-per-task-heres-the-postmortem-2k7g))
- **The orchestrator's own context is the scarce resource.** Status checks that pull back full transcripts were the largest cost. Keep worker returns compact, and prefer 2–4 agents per wave. ([Fowler, The Orchestrator's Tax](https://martinfowler.com/articles/orchestrator-tax.html); [Vantaige](https://vantaige.io/blog/orchestrator-workers-multi-agent-pattern-2026))
- **Wake, don't poll.** A lead that polls misses updates. In one system, 15 workers produced a single update turn. ([monocode #112](https://github.com/caisergan/monocode/pull/112))
- **Delegate with self-contained briefs, scaled to the job.** Vague delegation duplicated work, and early versions spawned 50 subagents for simple queries. ([Anthropic, multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system))
- **Workers don't see the lead's conversation.** They get only their spawn prompt, and team state outside a task list doesn't survive the session. ([Claude Code agent teams](https://code.claude.com/docs/en/agent-teams))
- **Durable plan state and a fixed resume order.** Keep the plan in a structured file the model is less likely to overwrite. On resume, read state first, then verify before new work. ([Anthropic, harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents))
- **Stale state files are the main drift risk.** "A stale entry is worse than a missing one." ([AGENTS.md drift](https://ayinla10.github.io/toolnotes/2026/08/08/agents-md-drift-catching-it-deterministically.html))
- **Writers collide without lanes.** Concurrent edits and duplicate features happened until a task board with lanes was added. Use a worktree per writer. ([21 agents, 3 failure modes](https://dev.to/seakai/the-3-failure-modes-we-hit-running-21-ai-agents-on-one-codebase-p09))
- **Agent-native teams lock in a vendor and don't resume.** ([Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents); [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams))

## Deferred Ideas

- Retiring the task-workspace skill, or turning it into a thin wrapper, once workstreams replace it
- `[tech-spec]` How the workstream scope maps onto orchestration runs (one run per workstream, or a new scope above runs)
- `[tech-spec]` Where the record lives, and how it reaches mobile and remote clients across mixed versions
- `[tech-spec]` Where the folder lives on each host, and how attached files are copied to a worker's host
- `[tech-spec]` How a worker on a remote host is launched and woken under a local orchestrator

## Glossary

- **Workstream:** a cross-repo task with its own record, folder, orchestrator and members.
- **Orchestrator:** the workstream's lead agent session, and your entry point.
- **Worker:** an agent session the orchestrator started for one piece of the work.
- **Member:** a workspace in the workstream. It is _owned_ if the workstream created it and _attached_ if it was added.
- **Brief:** the self-contained instructions a worker starts with.
- **Todo:** one item of the workstream's plan, with an owner (the orchestrator, a worker, or nobody) and a state (open, in progress, waiting on you, done).
- **Roll-up:** the counts on a collapsed workstream row: needs you, working, done.
- **Escalation:** a worker's question or permission prompt that the orchestrator passes to you instead of answering.
- **Write boundary:** the line between the workstream's members, where the orchestrator acts freely, and everything else, where writes go through Quirky's approval gate.
