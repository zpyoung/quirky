# Issue workflows

## Conceptual model

**Issue workflows let a project say "when an issue starts looking like this, do that, then keep going."** They separate when and what happens from how agents do the work. Pipelines stay the how. A workflow decides when a pipeline, a workstream or a bot gets an issue, and what follows.

A project has an **ordered list of workflows**. Each workflow is a small graph that you edit on a canvas or as a YAML file:

- **One issue trigger.** It fires when an issue goes from not matching to matching its criteria. The criteria are kind, priority, status, labels, filed-by, a location glob, and two time conditions. A built-in guard holds issues an agent filed from an unmerged branch until that branch merges.
- **Steps joined by labeled outputs:**
  - conditions, with Yes and No outputs
  - four start-work actions: worktree run, new workstream, feed a workstream, and hand to a bot
  - waits for a run to finish, a PR or branch to merge, an approval, or N days, each with a timeout
  - issue actions: comment, set fields, file an issue, relate issues
  - notify

  Any action can have a Failed path, and every path ends.

When an issue matches, the first claiming workflow in the list takes it. That creates exactly **one workflow run** for that workflow and that issue, ever. Workflows marked **also runs** can run alongside, but they can't start work. A run is pinned to the workflow revision it started with. It lives until it ends, fails, times out or you cancel it.

Approval and caps keep spend visible and bounded:

- **Approval:** each workflow defaults to "ask first" or "start automatically", and any start-work step can override that default.
- **Caps:** there's a cap per workflow and a global max. Both count only active work, so a run that's waiting doesn't hold a slot.

The workflow editor is meant to be Quirky's reusable editor for automation, with issues as its first trigger. A Schedule trigger that replaces today's Automations, and triggers on external trackers, fit the same format later.

## Data flow

**Workflows run inside the issues service, on whichever host owns the project's issue store**: the desktop app or `quirky serve`. Every issue change already passes through that store, so the engine never misses a transition, and no second scheduler decides whether something fired.

1. **Detect.** Every issue write records which issues it changed, in the same transaction as the write. The engine compares each changed issue's state before and after the write with the project's workflow triggers, in order. Two kinds of change never count as a match: writes made by the engine itself, and issues filed inside an automated run, unless the receiving trigger opts in.
2. **Record.** A new match creates the workflow run. There is at most one run per workflow and issue, so a duplicate can't exist. Everything after that is a state on the run and its steps: held, pending, queued, active, waiting, failed, dropped and done. The Automation view, the issue banner, mobile and the CLI all read those states.
3. **Advance.** The run walks its pinned revision one step at a time. A start-work step goes through approval, then the caps, then a re-check that the issue still matches. Only then is it handed to a launcher that already exists: the one-off pipeline run, workstream create, workstream todo, or the bot trigger queue. The step's identity travels with the launch, so a retry or restart reuses the launch instead of repeating it.
4. **Wait.** The run sleeps until something wakes it:
   - a run finishes
   - a PR or branch merges, as seen by the existing PR linker
   - an approval arrives
   - time passes

   A periodic tick handles time conditions, branch-guard releases, wait timeouts and freed cap slots.
5. **Report.** Every transition writes an issue activity entry that names the workflow. A launch claims the issue the same way Start work does. Changes reach desktop, remote, paired and mobile clients through the existing issues-changed event.

Workflow YAML files live in Quirky's data folder, one set per project, and are watched for changes. Saving from the editor or the CLI creates a new revision. If an edit made outside Quirky is invalid, Quirky shows the error, and the last valid revision keeps running.

**Compatibility.** Clients and hosts update independently, so the feature sits behind a runtime capability. An older client doesn't show the Automation view, and the engine never depends on a client being connected.

**Folder workspaces get every action.** A worktree run in a folder workspace runs in the folder itself, with a cap of 1, and the branch guard doesn't apply there.

## Key decisions and rationale

Three success criteria drive most of these decisions: **never a duplicate run**, **routine issues worked hands-off**, and **every outcome explainable**.

- **The engine lives in the issues service, not in Automations and not in a pull-based intake.**
  - It sees each issue's before and after state and who made the write. That makes edge triggering, the loop guard and the branch guard exact.
  - The Automations scheduler also runs on other hosts, so building on it would split ownership of whether something fired.
  - A pull model can't easily explain why an issue wasn't picked up.
- **One run per workflow and issue.** This makes "never a duplicate" a database guarantee that holds across restarts and approval races. **Step identities** carry the same guarantee to side effects, because an outbox alone only gives "exactly-once-ish" and needs idempotent handlers.
- **Edge trigger, once per issue, no automatic backfill.** This is Devin's documented pattern. It's what stops edits and label toggles from re-firing work. Backfill is always an explicit Run on these.
- **Ask first by default, and caps that count only active work.** Cost runaway is the top failure in reports on Copilot, Devin and Jira. Approval bounds the risk per issue. The caps bound concurrency without letting long waits starve new work.
- **Loop guards.** The engine's own writes never trigger a workflow. Chains are opt-in and capped at depth 3. This is GitHub's GITHUB_TOKEN rule plus a depth cap, because Jira's built-in loop protection only catches loops that happen quickly.
- **The branch guard is built in.** Agents file issues about code that isn't on the base branch yet, and a run started from base would chase it.
- **Reuse the pipelines editor; pipelines keep doing the work.** This gives one editing language without two workflow engines that overlap. "Also runs" workflows can't start work, so two workflows never compete over one issue.
- **Revision pinning and a last-valid fallback.** Editing a workflow never changes a run that's already in flight. A bad edit made outside Quirky never silently stops automation.

## Behavior and scenarios

### Triggering

1. **SC-1 An issue starts matching**
   - **Given** "Hot bugs" (kind bug, priority high or urgent, location src/main/**) is first in QRK's list and QRK-229 is a medium bug in src/main/quirkyd/locks.ts
   - **When** you raise QRK-229 to urgent
   - **Then** one workflow run is created for "Hot bugs" and QRK-229, and its activity says the workflow matched and why
   - **Data before:** **QRK-229***: bug; medium; src/main/quirkyd/locks.ts; no runs
   - **Walkthrough:**
     1. You set priority to urgent
     2. Before: medium ✗ priority. After: urgent ✓ priority; bug ✓; src/main/** ✓
     3. The match goes from no to yes, so the run is created
   - **Data after:** **QRK-229**: urgent; ✓ **Run "Hot bugs" × QRK-229** (rev 4*); activity "Workflow Hot bugs matched: priority raised to urgent"

2. **SC-2 Edits that keep it matching don't fire again**
   - **Given** QRK-229 already has a "Hot bugs" run
   - **When** you edit its description, or add a label that doesn't change the match
   - **Then** no new run is created and the existing run is unaffected

3. **SC-3 A workflow fires once per issue**
   - **Given** QRK-229's "Hot bugs" run has ended
   - **When** QRK-229 stops matching and later matches again
   - **Then** no second run is created; you can start the workflow again by hand from the issue
   - **Data before:** **Run "Hot bugs" × QRK-229**: done
   - **Walkthrough:**
     1. You lower QRK-229 to medium, so it stops matching
     2. You raise it to high, so it matches again
     3. The engine finds the existing run ✗ no new run
   - **Data after:** **Run "Hot bugs" × QRK-229**: done, unchanged; still one run

4. **SC-4 A time condition is crossed**
   - **Given** "Stale ideas" matches ideas untouched for 14 days, and QRK-198 was last touched 13 days 23 hours ago
   - **When** the periodic check runs after QRK-198 passes 14 days
   - **Then** QRK-198 counts as a new match, exactly as if an edit had made it match

5. **SC-5 A new workflow doesn't backfill**
   - **Given** 4 open issues already match a workflow you're creating
   - **When** you save it
   - **Then** nothing starts; the trigger shows "4 issues match today" with a Run on these action

6. **SC-6 Run on these**
   - **Given** "Hot bugs" has 4 current matches; 2 of its 2 slots are in use; 3 of 4 global slots are in use; one match, QRK-221, was filed from an unmerged branch
   - **When** you open Run on these, leave QRK-221 unticked and start the other 3
   - **Then** 3 runs are created as if each issue had just matched, and starting them counts as your approval; they wait in line for slots; the dialog said before you confirmed how many would start now and how many would wait
   - **Data before:** **Hot bugs**: 2 of 2 active; **Global**: 3 of 4 active; matches QRK-233*, QRK-229*, QRK-227*, QRK-221*
   - **Walkthrough:**
     1. You open Run on these from the trigger
     2. The dialog shows "3 selected. 0 start now, 3 wait in line"
     3. You press Start 3 runs
   - **Data after:** ✓ 3 runs created; each queued; QRK-221 has no run

### Choosing the workflow

7. **SC-7 The first claiming workflow wins; "also runs" workflows run alongside**
   - **Given** QRK's list is "Hot bugs", then "All bugs to triage bot", then "Notify on urgent" (also runs), and all three match QRK-229
   - **When** QRK-229 starts matching
   - **Then** "Hot bugs" gets a run and claims the issue; "All bugs to triage bot" gets none; "Notify on urgent" gets its own run
   - **Data after:** ✓ **Run "Hot bugs"**; ✗ no run for "All bugs to triage bot"; ✓ **Run "Notify on urgent"**

8. **SC-8 An "also runs" workflow can't start work**
   - **Given** you're editing "Notify on urgent" with Also runs on
   - **When** you add a Worktree run step
   - **Then** Save is blocked with "Also runs workflows can't start work, because another workflow may already have claimed the issue"

9. **SC-9 Reordering**
   - **Given** "Hot bugs" is above "All bugs to triage bot"
   - **When** you drag "All bugs to triage bot" above it
   - **Then** new matches go to "All bugs to triage bot"; existing runs are unchanged

### Guards

10. **SC-10 Filed from an unmerged branch: held until the merge**
    - **Given** an agent in worktree composer-ime on branch zpyoung/composer-ime files QRK-221, a high bug that matches "Hot bugs"
    - **When** the run is created
    - **Then** the run is held and the issue banner reads "Waiting for branch zpyoung/composer-ime to merge"; when that branch's PR merges, the engine re-checks the issue and the run moves on to approval; you can also press Release now at any time
    - **Data before:** **QRK-221***: filed by agent on zpyoung/composer-ime; PR #951* open
    - **Walkthrough:**
      1. The run is created and held
      2. PR #951 merges; the PR linker reports the merge
      3. The engine re-checks QRK-221 ✓ still matches
    - **Data after:** **Run "Hot bugs" × QRK-221**: ✓ pending approval

11. **SC-11 The branch is abandoned**
    - **Given** QRK-207's run is held on zpyoung/quirkyd-locks
    - **When** that PR closes without merging, or its worktree is deleted
    - **Then** the run stays held, marked "branch abandoned"; you choose Run against main or Dismiss; nothing launches on its own

12. **SC-12 Issues filed inside an automated run don't trigger workflows by default**
    - **Given** a bug-fix run started by "Hot bugs" files QRK-230, a test_gap, and "Test gaps" matches test_gap issues but doesn't accept automation-filed issues
    - **When** QRK-230 is created
    - **Then** no run is created, and Recent shows "Filed inside an automated run, so workflows don't apply"

13. **SC-13 An opted-in chain, capped at depth 3**
    - **Given** "Test gaps" accepts issues filed by automation
    - **When** (a) QRK-240 is filed by the run started for QRK-229; (b) an issue is filed four automation hops from the original issue
    - **Then** (a) QRK-240 matches at depth 1 and gets a run; (b) the match is held with "Chain depth 4 is over the limit of 3" until you release or dismiss it
    - **Data before:** **QRK-229**: original issue, depth 0
    - **Walkthrough:**
      1. The "Hot bugs" run for QRK-229 files QRK-240
      2. QRK-240 carries depth 1
      3. "Test gaps" accepts automation-filed issues ✓ match
    - **Data after:** **QRK-240***: depth 1; ✓ **Run "Test gaps" × QRK-240**

14. **SC-14 The engine's own changes never trigger**
    - **Given** a run's issue action sets QRK-229's label to auto-fixed, and another workflow matches label auto-fixed
    - **When** the label is set
    - **Then** that change doesn't count as a match for any workflow

### Starting work

15. **SC-15 Ask first, approve on mobile**
    - **Given** "Hot bugs" defaults to Ask first and QRK-229's run reaches its Worktree run step
    - **When** you tap Approve in Needs you on your phone
    - **Then** the step launches bug-fix in a new worktree from quirky/main; the issue moves to in progress and is claimed, with workedBy set to the launched agent; the approval card showed exactly what you authorized
    - **Data before:** **QRK-229**: todo; **Run**: pending approval at "Worktree run"
    - **Walkthrough:**
      1. The card reads "Worktree run · bug-fix · quirky/main · Claude Opus orchestrator"
      2. You tap Approve
      3. Cap check: 1 of 2 in use ✓; global 2 of 4 ✓; re-check ✓ still matches
    - **Data after:** **QRK-229**: ✓ in progress; worked by the launched agent; links to the worktree and session; **Run**: active

16. **SC-16 Dismiss**
    - **Given** QRK-214's run is pending approval to feed workstream "Test gaps"
    - **When** you press Dismiss
    - **Then** the run ends as dismissed; the issue is unchanged, apart from an activity entry

17. **SC-17 Start automatically**
    - **Given** a step overrides its workflow's Ask first with Start automatically
    - **When** the run reaches that step
    - **Then** it skips approval and goes straight to the cap check

18. **SC-18 Over the cap: queued, then re-checked**
    - **Given** "Hot bugs" allows 2 active and 2 are active
    - **When** (a) QRK-226 is approved; then a slot frees and QRK-226 still matches; (b) the same, but QRK-226 was canceled while it waited
    - **Then** (a) QRK-226 queues "1st in line" and launches when the slot frees; (b) it's dropped with "the issue was canceled while queued"
    - **Data before:** **Hot bugs**: 2 of 2 active; **QRK-226***: approved
    - **Walkthrough:**
      1. The cap is full, so QRK-226 is queued
      2. QRK-219's work finishes and frees a slot
      3. (a) Re-check ✓ still matches, so it launches; (b) Re-check ✗ canceled, so it's dropped
    - **Data after:** (a) ✓ **Run × QRK-226** active; (b) **Run × QRK-226** dropped, reason recorded

19. **SC-19 The global max**
    - **Given** the global max is 4 and 4 start-work steps are active across all projects
    - **When** any other run passes approval
    - **Then** it queues even if its own workflow has room, and the Automation view header shows "4 active"

20. **SC-20 Pause everything**
    - **Given** 3 runs are active and you turn on Pause issue automation
    - **When** 4 new matches arrive and a queued run's turn comes
    - **Then** active work continues; the new matches and the queued launch are held as "automation paused"; when you resume, you choose Resume and start held matches, or Resume and dismiss them

21. **SC-21 Feed a workstream**
    - **Given** "Test gaps" feeds workstream "Test gaps" and asks first
    - **When** you approve QRK-214
    - **Then** QRK-214 is added as a todo in that workstream; no workflow cap applies, because the workstream's own worker cap governs; the issue is claimed and linked to the workstream

22. **SC-22 Hand to a bot**
    - **Given** "Stale ideas" hands issues to bot Scout, with a cap of 3
    - **When** QRK-198's handoff is approved
    - **Then** Scout gets a new item carrying the issue; it counts as active work until Scout closes the item; Scout's own pause and queue still apply

23. **SC-23 Worktree run in a folder workspace**
    - **Given** a folder-workspace project with a worktree-run workflow
    - **When** two issues match at once
    - **Then** the first runs its pipeline in the folder itself; the second queues, because the cap there is always 1; the branch guard never holds anything there

### While a run is in progress

24. **SC-24 A long wait doesn't hold a slot**
    - **Given** QRK-219's bug-fix run is done and its run is waiting up to 14 days for PR #960 to merge
    - **When** another "Hot bugs" match is approved
    - **Then** the waiting run doesn't count against the cap, so the new match can launch

25. **SC-25 A wait times out**
    - **Given** the wait for PR #960 has a 14-day timeout and a Timed out path to "Notify: PR never merged"
    - **When** 14 days pass without a merge
    - **Then** the run takes the Timed out path, sends the notification and ends as timed out; without a Timed out path, it ends as timed out and shows in Recent

26. **SC-26 A launch fails**
    - **Given** "Tasks → feature" creates a workstream in repo quirky-docs, which isn't available on this host, and its step has a Failed path to "Comment reason, then Notify"
    - **When** the step launches
    - **Then** the comment is posted with the reason, you're notified, and the run ends as failed; the issue's status isn't changed and the slot is freed

27. **SC-27 Three failed runs pause the workflow**
    - **Given** "Tasks → feature" has 2 failed runs in a row
    - **When** a third run fails
    - **Then** the workflow pauses itself, the Workflows tab marks it "Paused after 3 failures", and you're told why; new matches for it are held until you turn it back on

28. **SC-28 Retrying from a step never duplicates work**
    - **Given** QRK-215's run failed at "New workstream"
    - **When** you press Retry from this step, or Quirky restarts in the middle of the launch
    - **Then** the launch runs again under the same step identity; if the first attempt had already created the workstream, that workstream is reused and no second one appears
    - **Data before:** **Run × QRK-215***: failed at step "New workstream" (attempt 1)
    - **Walkthrough:**
      1. You press Retry from this step
      2. The launch runs under the same step identity
      3. The launcher finds no workstream from attempt 1, so it creates one
    - **Data after:** **Run × QRK-215**: ✓ active; exactly one workstream linked

29. **SC-29 Cancel a run**
    - **Given** QRK-219's run is waiting
    - **When** you press Cancel run
    - **Then** the run ends as canceled; the work it already started is left alone, and you stop or archive it yourself

### Editing workflows

30. **SC-30 Edits don't change runs that are already in progress**
    - **Given** QRK-219's run started on "Hot bugs" revision 3 and is waiting
    - **When** you save revision 4, which removes the follow-up step
    - **Then** QRK-219 still files its follow-up under revision 3; new matches use revision 4

31. **SC-31 An invalid edit made outside Quirky**
    - **Given** hot-bugs.yaml is at revision 4
    - **When** someone edits the file so it no longer parses, or so a step points at a step that doesn't exist
    - **Then** the editor shows each problem with its line, and revision 4 keeps running; Show diff and Restore rev 4 are offered

32. **SC-32 Visual and YAML are the same graph**
    - **Given** a workflow open in the editor
    - **When** you switch between Visual and YAML
    - **Then** both show the same steps, outputs and ends; a change in one appears in the other

33. **SC-33 Test a workflow**
    - **Given** "Hot bugs" open in the editor
    - **When** you press Test workflow, pick QRK-229, and assume the worktree run ends Done and the PR merges
    - **Then** nothing starts, and the canvas highlights the path the run would take, with untaken paths dimmed; the panel explains each condition result, which workflow wins and which also runs, the approval card text, the cap outcome, and any hold
    - **Test panel:**

      | Shown | Value |
      |---|---|
      | Winner | ✓ "Hot bugs", 1st of 3 that match; "Notify on urgent" also runs |
      | Guard | ✓ filed on main |
      | Approval | Ask first: "Worktree run · bug-fix · quirky/main · Claude Opus orchestrator" |
      | Cap | 2 of 2 active, so it would queue 1st in line |
      | Path | Comment, wait up to 14 days for merge, file test_gap, end |

34. **SC-34 Starter templates**
    - **Given** a project with no workflows
    - **When** you open Automation
    - **Then** the empty state offers Fix a bug, Route to a workstream and Follow up after merge, each opening the editor prefilled; Start from scratch opens it empty

### Where you see it

35. **SC-35 The issue banner shows what's happening**
    - **Given** an issue with a run
    - **When** you open the issue
    - **Then** the banner shows the run's current state, with the one action that fits it; every transition is in the issue's activity, naming the workflow
    - **Banner states:**

      | Run state | Banner | Action |
      |---|---|---|
      | Pending approval | Workflow "Test gaps" wants to add this as a todo in workstream "Test gaps" | Approve, Dismiss |
      | Held on branch | Waiting for branch zpyoung/composer-ime to merge | Release now |
      | Branch abandoned | The branch this was filed from was closed without merging | Run against main, Dismiss |
      | Queued | Queued: 1st in line for "Hot bugs" | Remove from queue |
      | Active | Workflow "Hot bugs", step 3 of 6: bug-fix is running | Open workflow run |
      | Failed | Couldn't start: repo "quirky-docs" isn't available on this host | Retry, Edit workflow |
      | Dropped | Not started: the issue was canceled while it was queued | none |

36. **SC-36 Run view**
    - **Given** QRK-219's run is waiting on its merge
    - **When** you open the run
    - **Then** it opens on the canvas of its pinned revision, with completed, active, failed and untaken paths marked; selecting a step shows its inputs, outputs, attempts and, for a wait, its timeout; a Timeline tab lists the same history in order

37. **SC-37 Notifications and mobile**
    - **Given** a run is waiting for approval
    - **When** it becomes pending
    - **Then** a desktop notification is raised, and the paired phone's Needs you lists it under Workflow approvals with Approve and Dismiss

38. **SC-38 The CLI**
    - **Given** an agent or script in the project
    - **When** it runs `quirky issue workflow list|show|create|edit|pause|order|test` or `quirky issue workflow runs`, `approve`, `dismiss` or `retry`
    - **Then** it sees and changes the same workflows and runs as the UI, under the same rules

39. **SC-39 An older client**
    - **Given** a host with issue workflows and a client from before them
    - **When** the client connects
    - **Then** it shows no Automation view and nothing breaks; workflows keep running on the host

## Screens

Mock: [mock/mock.html](mock/mock.html). Inventory: [mock/screens.md](mock/screens.md). The mock was signed off at v3. The neutral styling is a review device, so the build uses STYLEGUIDE.md tokens and node-type icons.

- **Automation view** (Issues sidebar)
  - Default: Workflows tab with order, toggle, summary and caps, plus the Pending, Held, Queued, Active and Recent tabs, the global pause and the global max. Acceptance: matches mock.
  - Empty: starter templates. Acceptance: matches mock.
  - Paused: a held notice with both resume choices. Acceptance: matches mock.
- **Workflow editor**
  - Visual: canvas with labeled outputs, + insert, palette, Zoom and Fit, and the branch guard on the trigger, with the trigger inspector open. Acceptance: matches mock.
  - Action selected: start-work inspector with the approval override. Acceptance: matches mock.
  - Test: dry-run path and explanation panel. Acceptance: matches mock.
  - YAML: the same graph, with explicit ends. Acceptance: matches mock.
  - Invalid: per-line problems with the last-valid fallback. Acceptance: matches mock.
  - Also runs blocked: save blocked by a start-work step. Acceptance: matches mock.
- **Run on existing matches**
  - Default: checklist with the "now vs wait in line" summary. Acceptance: matches mock.
- **Workflow run**
  - Waiting: pinned canvas with the step inspector. Acceptance: matches mock.
  - Timeline: ordered history. Acceptance: matches mock.
  - Failed: failed step with attempts and Retry from this step. Acceptance: matches mock.
- **Issue banner.** One state each for pending, held on branch, abandoned, queued, active, failed and dropped. Acceptance for each state: matches mock.
- **Mobile Needs you**
  - Default: Workflow approvals cards. Acceptance: matches mock.
  - Empty. Acceptance: matches mock.

**Open questions from the mock.** These mocked elements have no repo component today, and the tech spec decides how each one is built. Most will likely extend the pipeline canvas parts.

- the workflow row and drag reorder
- starter template cards
- labeled outputs and + insert
- the node palette
- the on-failure path styling
- the branch guard badge
- the match preview
- the invalid-file notice
- the also-runs error
- the dry-run panel
- the cap summary
- the run timeline
- the wait step and node detail inspector
- the issue banner
- the mobile approval card and its Approve button

## Scope and non-goals

**In v1:**

- **Trigger:** the issue trigger, with the two time conditions and the branch guard.
- **Steps:** conditions, the four start-work actions, waits, issue actions and notify, with Failed and Timed out paths.
- **Editor:** Visual and YAML tabs, Test workflow, and starter templates.
- **Views:** the Automation view, run views (canvas and timeline), and issue banners.
- **Notifications:** mobile approvals in Needs you, and desktop notifications.
- **CLI:** the `quirky issue workflow` commands.
- **Controls:** approval defaults and overrides, per-workflow caps, the global max, and the global pause.
- **Hosts:** folder workspaces and remote hosts, behind a capability flag.

**Not in v1:**

- **Shell-command nodes.** No arbitrary code runs unattended.
- **Free-text criteria** on the title or description.
- **A Schedule trigger.** The format leaves room for it, and a follow-up spec adds it and migrates today's Automations.
- **External trackers as triggers.** Linear, GitHub and GitLab come in a follow-up spec on the same engine.
- **Rewriting pipelines or Automations.**

## Decisions Locked

### Rule criteria and triggers
- Fires when an issue goes from not matching to matching, whether on create or on any edit.
- Criteria are kind, priority, status, labels (any, all or none of), filed-by, and a location path glob.
- Two time conditions, checked periodically: untouched for N days, and in its current status for N days. Crossing one counts as a new match.
- No automatic backfill. The editor shows current matches with an explicit Run on these.
- Workflows belong to one project or folder workspace.

### Firing once and guardrails
- A workflow fires once per issue. Reruns are manual.
- Approval is a workflow default (Ask first or Start automatically) that any start-work step can override. New workflows ask first, and the approval card shows exactly what's being authorized.
- Each workflow has a cap, and there's a configurable global max across all projects. Only active work counts, and work over the cap waits in line.
- Workflows are ordered. The first claiming workflow that matches takes the issue, and "also runs" workflows run alongside it.
- Issues filed by automation trigger nothing by default. A trigger can opt in, and chain depth is capped at 3, with deeper matches held.
- There's a toggle per workflow plus a global pause. Matches that arrive while paused are held, and active work continues.
- A queued launch is re-checked just before it starts, and it's dropped and logged if the issue no longer matches or is closed.
- Built-in branch guard: a match on an issue filed from an unmerged branch is held until that branch merges, then re-checked. It can be released early by hand. An abandoned branch stays held and is flagged, and you release or dismiss it.

### What the action creates
- The four start-work actions are worktree run (one-off pipeline), new workstream with a pipeline, adding a todo to an existing workstream, and handing to a bot.
- The pipeline is either a named one or "default for the issue's kind", and it's snapshotted at launch.
- The repo and base branch are set on the action. A single-repo project defaults to its repo and default branch.
- Stage agents come from the pipeline's cast. The action picks only the orchestrator, with a project default.
- A bot handoff goes through the same approval and caps, and stays active until the bot closes the item.
- Feeding a workstream needs approval, but no workflow cap applies.
- In a folder project, a worktree run runs in the folder itself, with the cap fixed at 1 and no branch guard.

### Feedback on the issue and failures
- A launch moves the issue to in progress and claims it, as Start work does, and the activity entry names the workflow.
- Feedback appears in a banner on the issue and in the Automation view (Pending, Held, Queued, Active, Recent). Pending approvals add to the triage badge.
- Pending approvals raise a desktop notification and can be approved or dismissed on mobile.
- A failed launch is marked failed with its reason, the issue's status is left alone, the slot is freed, and Retry is offered. A workflow auto-pauses after 3 failed runs in a row.
- Changes the automation makes never trigger a workflow.

### Workflows and editor
- The editor is a general workflow editor (canvas plus YAML tabs) that reuses the pipelines editor's parts, alongside a CLI.
- The YAML files live in Quirky's data folder, per project, and are watched. A last-valid fallback covers bad edits.
- v1 has only the issue trigger. The format carries a trigger type so a Schedule trigger, replacing Automations, and external trackers can follow.
- Node types: issue trigger, conditions and branches, the four start-work actions, Wait (run done, PR or branch merge, approval, N days), issue actions, and Notify. There are no shell nodes.
- Each wait has a timeout, 7 days by default, with an optional Timed out path. Waits survive restarts.
- Each action can have an optional Failed path. Without one, the run stops, is marked failed, and offers Retry from this step.
- "Also runs" workflows don't claim the issue and can't start work.
- Each run is pinned to the workflow revision it started with.
- Test workflow is a dry run against a chosen issue with assumed outcomes.
- A run opens on its pinned canvas, with a timeline tab.
- Each step has a stable identity, so a retry or restart never creates a second worktree, workstream or bot item.

### Scope and success
- Out of v1: shell nodes and free-text criteria. External trackers and the Schedule trigger come in follow-up specs.
- Success criteria: never a duplicate run; routine issues reach a draft PR with no human step beyond the approval you chose; every outcome explainable.

### Process
- Gray areas came from the standard set, without adhd.
- Approach: a workflow runtime inside the issues service.
- UX review: Looks right at v3, with no open pins. Astra's peer review fed into v3.

## Industry Insights

- **Fire on the transition into a match, and only once.** Devin's Linear automations fire only when a ticket goes from not matching to matching. Linear's triage rules run top-down in order. ([Devin: Linear integration](https://docs.devin.ai/integrations/linear.md), [Linear: Triage](https://linear.app/docs/triage.md))
- **Self-triggering is the main failure in rule automation.** Jira's loop protection stops a flow only after 10 quick re-triggers, so slower loops get through. GitHub doesn't start new workflow runs for events caused by its own token. ([Atlassian: service limits](https://support.atlassian.com/cloud-automation/docs/automation-service-limits/), [GitHub: triggering a workflow](https://docs.github.com/en/actions/using-workflows/triggering-a-workflow))
- **Cost runaway is the top risk when agents start from issues.** Copilot moved to token-based credits with budgets and caps in 2026. Devin bots stop at their usage limit, and Linear added spend limits at the workspace, user and loop level. ([GitHub: usage-based billing](https://blog.github.com/news-insights/company-news/github-copilot-is-moving-to-usage-based-billing/), [Devin: bot usage limits](https://docs.devin.ai/work-with-devin/bots/usage-limits), [Linear changelog](https://linear.app/changelog))
- **Agents see the issue only at assignment.** Copilot ignores comments added after it's assigned, so the quality of the issue decides the quality of the run. That supports asking first by default. ([GitHub: kick off a task](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/kick-off-a-task))
- **On SQLite, record changes in the same transaction and key effects uniquely.** A trigger-written outbox gives "exactly-once-ish" delivery, so handlers must be idempotent. Without AUTOINCREMENT, rowid reuse can skip events. External side effects need their own idempotency keys. ([cdc-outbox-demo](https://github.com/frankfross/cdc-outbox-demo), [SQLite: autoincrement](https://sqlite.org/autoinc.html), [Burning Monk: inbox and outbox](https://theburningmonk.com/2026/05/inbox-outbox-patterns-for-reliable-event-processing/))
- **Time-based conditions need a reconciler.** Jira's scheduled trigger re-selects matching issues on a timer and disables itself after 10 failures. ([Atlassian: Jira automation triggers](https://support.atlassian.com/cloud-automation/docs/jira-automation-triggers/))
- **Bolting events onto a tick scheduler goes wrong.** n8n users reported duplicate executions from a single webhook, and Airflow tells subscribers to be idempotent because delivery is at-least-once. This is why the engine doesn't extend Automations. ([n8n #31837](https://github.com/n8n-io/n8n/issues/31837), [Airflow: event-driven scheduling](https://airflow.apache.org/docs/apache-airflow/stable/authoring-and-scheduling/event-scheduling.html))
- **Pull intake makes "why wasn't this picked up?" hard to answer.** Pull handles crashes well, but approvals become eligibility filters, and you have to record a reason for every skip. ([Trinity #1081](https://github.com/Abilityai/trinity/issues/1081), [Retasc](https://retasc.com/guides/linear-vs-jira-vs-agent-first))

## Deferred Ideas

- **A Schedule trigger that replaces today's Automations**, migrating their run history and the quirkyd and ssh-bridge scheduler owners. This is a follow-up spec.
- **External trackers as triggers** (Linear, GitHub, GitLab), each with its own criteria and change detection. This is a follow-up spec on the same engine.
- **Shell-check nodes.**
- **Free-text criteria.**
- **[tech-spec] Change recording.** How issue writes record changed issues: extending the commit scope, or a trigger-written outbox with AUTOINCREMENT.
- **[tech-spec] Waking waits.** How the PR linker and the run-completion watcher wake waits.
- **[tech-spec] Workflow file storage.** The data-folder layout for workflow files, and moving it when a project is renamed or re-keyed.
- **[tech-spec] CLI.** The exact verbs, flags and output for `quirky issue workflow`.
- **[tech-spec] Step identity.** How it reaches each launcher (one-off run, workstream create, workstream todo, bot trigger) so the launcher reuses work instead of repeating it.
- **[tech-spec] Shared editor components.** Which pipeline canvas parts become shared workflow-editor components.

## Glossary

- **Workflow.** A named, ordered, per-project graph stored as a YAML file. It has one trigger and its steps. Each save creates a new **revision**.
- **Issue trigger.** The workflow's entry point. It fires on the change that turns an issue from not matching to matching, and never on edits that leave it matching.
- **Branch guard.** Part of every issue trigger. A match on an issue filed from an unmerged branch is held until that branch merges.
- **Claiming workflow.** The default kind. The first claiming workflow that matches an issue takes it.
- **Also runs.** A workflow that doesn't claim the issue and can't start work.
- **Workflow run.** One run of one workflow revision for one issue. There's at most one per workflow and issue.
- **Step.** One node in a run. It has a stable identity, so a retry or restart never repeats a side effect.
- **Start-work step.** A worktree run, new workstream, feed workstream or hand-to-bot step.
- **Active work.** A start-work step whose work is still going. Only active work counts against caps.
- **Held.** Waiting on something outside the workflow: a branch merge, the global pause, the chain-depth limit, or a workflow that paused itself.
- **Dropped.** A start-work step that didn't launch because the issue no longer matched when its turn came.
- **Chain depth.** How many automation hops an issue is from the original one.
- **Test workflow.** A dry run against a chosen issue that starts nothing.

## Status & amendments

**Status:** Draft, awaiting review.

**Amendments:** none.
