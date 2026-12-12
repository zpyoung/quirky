# Issue workflows

## Conceptual model

**Issue workflows let a project say "when an issue starts looking like this, do that, then keep going."** They separate when and what happens from how agents do the work. Pipelines stay the how. A workflow decides when a pipeline, workstream or bot gets an issue, and what follows.

A project has an **ordered list of workflows**. Each workflow is a small acyclic graph, edited on a canvas or as a YAML file:

- **One issue trigger.** It fires when an issue goes from not matching to matching its criteria: kind, priority, status, labels, filed-by, a location glob, and two time conditions. A built-in guard holds issues an agent filed from an unmerged branch until that branch merges.
- **Conditions** with Yes and No outputs.
- **Four start-work actions:** worktree run, new workstream, feed a workstream, and hand to a bot. A start-work action finishes when its work finishes, and then takes its Done or Failed output.
- **Waits:** for a PR or branch to merge, for an approval, or for N days. Each has a timeout and takes Met or Not met.
- **Issue actions** (comment, set fields, file an issue, relate issues) and **notify**.

Every path through a workflow reaches an end.

When an issue matches, the first claiming workflow in the list takes it, unless the issue already has work in flight. That creates **one automatic run** for that workflow and issue. A workflow never fires on its own for that issue again, though you can start new runs by hand. Workflows marked **also runs** can run alongside it but can't start work. A run is pinned to the workflow revision it started with, and each start-work step is pinned to the plan you approved.

Two controls keep spend visible and bounded:

- **Approval.** Each workflow has a default, "ask first" or "start automatically", and a start-work step can override it.
- **Caps.** Each workflow has its own cap, and each execution host has a global max. Both count only work that's actually running, so a run waiting on a merge doesn't hold a slot.

Agents can use everything through the CLI. Any agent change that would enable a workflow, or change one that's already enabled, waits for your review.

The workflow editor is meant to be Quirky's reusable editor for automation, and issues are its first trigger. A Schedule trigger that replaces today's Automations, and triggers on external trackers, fit the same format later.

## Data flow

**Workflows run inside the issues service, on whichever host owns the project's issue store**: the desktop app or `quirky serve`. Every issue change already passes through that store, so the engine never misses a transition, and there's no second scheduler deciding whether something fired.

1. **Detect.** Every issue write records which issues it changed, in the same transaction. The engine compares each changed issue's state before and after the write against the project's workflow triggers, in order. Two kinds of change never count as matches:
   - writes made by the engine itself
   - issues filed by automation, unless the receiving trigger opts in. They also carry a chain depth.
2. **Record.** A new match creates the workflow's automatic run. There's at most one automatic run per workflow and issue, and only one claiming run at a time per issue. Everything after that is a state on the run and its steps: held, pending, queued, active, waiting, failed, dropped, skipped, done and canceled. The Automation view, the issue banner, mobile and the CLI all read these states.
3. **Advance.** The run walks its pinned revision one step at a time. A start-work step goes through four gates in order:
   1. **Approval.** Approving pins the resolved plan: pipeline revision, repo, base and agent.
   2. **The caps.**
   3. **A re-check that the issue still matches.** This happens only before the run's first start-work step.
   4. **A launcher that already exists:** one-off pipeline run, workstream create, workstream todo, or bot trigger.

   Each step's identity travels with the launch. A retry, or a restart after a crash, reconciles with whatever the launch already created instead of creating it again.
4. **Wait.** The run sleeps until something wakes it: the launched work ends, a PR or branch merges, an approval arrives, or time passes. A wait whose event has already happened passes at once. A periodic tick handles time conditions, branch-guard releases, wait timeouts and freed cap slots, and catches up on anything that came due while the host was down.
5. **Report.** Every transition writes an issue activity entry naming the workflow. A launch claims the issue, as Start work does. Changes reach desktop, remote, paired and mobile clients through the existing issues-changed event.

Workflow YAML files live in Quirky's data folder, per project, and are watched. Saving from the editor or the CLI creates a new revision once it passes validation. Validation rejects cycles, paths that never reach an end, steps that don't exist, and pipelines a folder project can't run. If someone edits a file outside Quirky and it becomes invalid, Quirky shows the problems, and the last valid revision keeps running.

**Compatibility.** Clients and hosts update independently, so the feature sits behind a runtime capability. An older client simply doesn't show the Automation view. The engine never depends on a client being connected.

**Folder workspaces.** They get every action. A worktree run in a folder runs in the folder itself with a cap of 1, the branch guard doesn't apply, and pipelines whose gates need git can't be chosen.

## Key decisions and rationale

Three success criteria drive most of these decisions: **never a duplicate run**, **routine issues worked hands-off**, and **every outcome explainable**.

- **The engine lives in the issues service.** Neither Automations nor pull-based intake would do the job. The issues service sees each issue's state before and after a write, and who made it, which makes edge triggering, the loop guard and the branch guard exact. Automations' scheduler also runs on other hosts, so it would split ownership of "did this fire". A pull model can't explain why an issue wasn't picked up.
- **One automatic run per workflow and issue, and one claiming run per issue at a time.** Together these make "never a duplicate" hold across restarts, approval races, and two workflows matching days apart. Manual starts stay possible because they're deliberate.
- **Step identities plus launch reconciliation.** A unique run only stops duplicate *runs*. Side effects need their own guarantee, because a crash can land between creating a worktree and recording it. An outbox alone gives "exactly-once-ish" delivery and needs idempotent handlers.
- **Edge trigger, no automatic backfill.** This is Devin's documented pattern. It's what stops edits and label toggles from re-firing work. Backfill is always an explicit Run on these.
- **Ask first by default, approval pins the plan, and caps count only running work.** Cost runaway is the top failure in the Copilot, Devin and Jira reports. Approval bounds risk per issue, and what you approved is what runs. Caps bound concurrency without long waits starving new work. The global max is per host, because separate hosts can't enforce a shared limit without coordinating.
- **Loop guards.** The engine's own writes never trigger anything, chains are opt-in, and chain depth is capped at 3. This combines GitHub's GITHUB_TOKEN rule with a depth cap, because Jira's built-in loop protection only catches fast loops. Graphs are acyclic in v1, so a single workflow can't loop either.
- **Agents can do everything, but reviewed.** Agents work through the same CLI you do. Turning a workflow on, or changing one that's on, is the one action that changes what runs unattended, so an agent's change there waits for you.
- **The branch guard is built in.** Agents file issues about code that isn't on base yet, and a run started from base would chase it.
- **Reuse the pipelines editor; pipelines keep doing the work.** One editing language, without two overlapping workflow engines. "Also runs" workflows can't start work, so two workflows never compete over one issue.
- **Revision pinning and the last-valid fallback.** Editing a workflow never changes a run in flight. A bad external edit never stops automation silently.

## Behavior and scenarios

### Triggering

1. **SC-1 An issue starts matching**
   - **Given** "Hot bugs" (kind bug, priority high or urgent, location src/main/**) is first in QRK's list and QRK-229 is a medium bug in src/main/quirkyd/locks.ts with nothing in flight
   - **When** you raise QRK-229 to urgent
   - **Then** "Hot bugs" gets its automatic run for QRK-229, and the activity says the workflow matched and why
   - **Data before:** **QRK-229***: bug; medium; src/main/quirkyd/locks.ts; no runs
   - **Walkthrough:**
     1. You set priority to urgent
     2. Before: medium ✗ priority. After: urgent ✓ priority; bug ✓; src/main/** ✓
     3. The issue goes from not matching to matching, so the run is created
   - **Data after:** **QRK-229**: urgent; ✓ **Run "Hot bugs" × QRK-229** (automatic, rev 4*); activity "Workflow Hot bugs matched: priority raised to urgent"

2. **SC-2 Edits that keep it matching don't fire again**
   - **Given** QRK-229 already has a "Hot bugs" run
   - **When** you edit its description, or add a label that doesn't change the match
   - **Then** no new run is created and the existing run is unaffected

3. **SC-3 Automatic once; manual any time**
   - **Given** QRK-229's automatic "Hot bugs" run has ended
   - **When** (a) QRK-229 stops matching and later matches again; (b) you choose Run workflow… on QRK-229 and pick "Hot bugs"
   - **Then** (a) nothing starts; (b) a new manual run starts with its own history, and starting it counts as approval for its first start-work step only
   - **Data before:** **Run "Hot bugs" × QRK-229** (automatic): done
   - **Walkthrough:**
     1. (a) QRK-229 drops to medium and back to high, so it matches again; the automatic run already exists ✗ no new run
     2. (b) You pick Run workflow… › Hot bugs
   - **Data after:** (a) one run, unchanged; (b) ✓ **Run "Hot bugs" × QRK-229** (manual, 2nd run)

4. **SC-4 A time condition is crossed**
   - **Given** "Stale ideas" matches ideas untouched for 14 days, and QRK-198 was last touched by a person 13 days 23 hours ago; a workflow comment on it since then doesn't count as a touch
   - **When** the periodic check runs after QRK-198 passes 14 days, or runs at the next start after the host was down when the threshold passed
   - **Then** QRK-198 counts as a new match, exactly once, as if an edit had made it match

5. **SC-5 A new workflow doesn't backfill**
   - **Given** 4 open issues already match a workflow you're creating
   - **When** you save it
   - **Then** nothing starts, and the trigger shows "4 issues match today" with a Run on these action

6. **SC-6 Run on these**
   - **Given** "Hot bugs" has 4 current matches; 2 of its 2 slots are in use; this host has 3 of 4 in use; one match, QRK-221, was filed from an unmerged branch
   - **When** you open Run on these, leave QRK-221 unticked, and start the other 3
   - **Then** 3 manual runs are created. Starting them approves only the first start-work step the dialog previewed. Later start-work steps follow their own approval setting. The runs wait in line for slots.
   - **Data before:** **Hot bugs**: 2 of 2 active; **This host**: 3 of 4 active; matches QRK-233*, QRK-229*, QRK-227*, QRK-221*
   - **Walkthrough:**
     1. You open Run on these from the trigger
     2. The dialog says "For each selected issue you approve Worktree run · bug-fix · quirky/main · Claude Opus orchestrator" and "3 selected. 0 start now, 3 wait in line"
     3. You press Start 3 runs
   - **Data after:** ✓ 3 manual runs, each queued with its plan pinned; QRK-221 has no run

### Choosing the workflow

7. **SC-7 The first claiming workflow wins; "also runs" workflows run alongside**
   - **Given** QRK's list is "Hot bugs", "All bugs to triage bot", then "Notify on urgent" (also runs), and all three match QRK-229
   - **When** QRK-229 starts matching
   - **Then** "Hot bugs" gets a run and claims the issue; "All bugs to triage bot" is skipped; "Notify on urgent" gets its own run
   - **Data after:** ✓ **Run "Hot bugs"** (claiming); "All bugs to triage bot" skipped, "claimed by Hot bugs"; ✓ **Run "Notify on urgent"** (also runs)

8. **SC-8 A second claiming workflow matches later**
   - **Given** QRK-229's "Hot bugs" run is waiting on its PR merge
   - **When** two days later you add label triage-bot, and "All bugs to triage bot" now starts matching
   - **Then** it's skipped and logged "Skipped: already being worked by Hot bugs"; the skip doesn't use up its automatic run, so a later, new transition into a match after "Hot bugs" ends can fire it; you can also start it by hand
   - **Data before:** **QRK-229**: claiming run "Hot bugs" waiting
   - **Walkthrough:**
     1. You add label triage-bot
     2. "All bugs to triage bot" matches; the issue has a claiming run in flight ✗
   - **Data after:** **QRK-229**: still one claiming run; Recent shows the skip with its reason; "All bugs to triage bot" still has no automatic run

9. **SC-9 Already being worked by hand**
   - **Given** you started work on QRK-231 yourself with Start work, and its session is open
   - **When** QRK-231 starts matching "Hot bugs"
   - **Then** "Hot bugs" is skipped and logged "Skipped: already being worked by your session", and its automatic run isn't used up. If instead a "Hot bugs" run was matched but hadn't launched yet when you pressed Start work, that run is dropped. If it had already launched, Start work is refused with "Workflow Hot bugs is already working this issue" and a link to the run. Your Start work and an automated launch can never both start: whichever reserves the issue first wins.

10. **SC-10 An "also runs" workflow can't start work**
    - **Given** you're editing "Notify on urgent" with Also runs on
    - **When** you add a Worktree run step
    - **Then** Save is blocked with "Also runs workflows can't start work, because another workflow may already have claimed the issue"

11. **SC-11 Reordering**
    - **Given** "Hot bugs" is above "All bugs to triage bot"
    - **When** you drag "All bugs to triage bot" above it
    - **Then** new matches go to "All bugs to triage bot"; existing runs are unchanged

### Guards

12. **SC-12 Filed from an unmerged branch: held until it merges**
    - **Given** an agent in worktree composer-ime on branch zpyoung/composer-ime files QRK-221, a high bug that matches "Hot bugs"
    - **When** the run is created
    - **Then** the run is held, and the banner reads "Waiting for branch zpyoung/composer-ime to merge". The branch counts as merged when its PR merges by any method, or when its head is in the base branch. Then the engine re-checks the issue, and the run moves on to approval. You can press Release now at any time.
    - **Data before:** **QRK-221***: filed by agent on zpyoung/composer-ime in repo quirky; PR #951* open
    - **Walkthrough:**
      1. The run is created and held
      2. PR #951 is squash-merged
      3. The engine re-checks QRK-221 ✓ still matches
    - **Data after:** **Run "Hot bugs" × QRK-221**: ✓ pending approval

13. **SC-13 Abandoned or can't tell**
    - **Given** QRK-207's run is held on zpyoung/quirkyd-locks
    - **When** (a) its PR closes unmerged, or the branch is deleted without reaching base; (b) the worktree is deleted but the branch and PR remain; (c) the remote can't be reached
    - **Then** (a) the run stays held, marked "branch abandoned", and you choose Run against main or Dismiss; (b) it keeps waiting on the branch; (c) it stays held, marked "can't check the branch right now", and retries on the next tick. Nothing launches on its own in any case.

14. **SC-14 Issues filed inside an automated run don't trigger workflows by default**
    - **Given** a bug-fix run started by "Hot bugs" files QRK-230, a test_gap, and "Test gaps" matches test_gap issues but doesn't accept automation-filed issues
    - **When** QRK-230 is created
    - **Then** no run is created, and Recent shows "Filed by automation, so workflows don't apply"

15. **SC-15 A workflow's own File issue node, and an opted-in chain**
    - **Given** "Hot bugs" ends with File test_gap, and "Test gaps" accepts automation-filed issues
    - **When** (a) "Hot bugs" files QRK-240 for QRK-229; (b) an issue is filed four automation hops from the original issue
    - **Then** (a) filing QRK-240 doesn't count as a change to QRK-229; QRK-240 is automation-filed at depth 1, so it matches "Test gaps" and no other workflow; (b) the match is held with "Chain depth 4 is over the limit of 3" until you release or dismiss it
    - **Data before:** **QRK-229**: original issue, depth 0
    - **Walkthrough:**
      1. "Hot bugs" files QRK-240
      2. QRK-240 carries depth 1, filed by automation
      3. "Test gaps" accepts automation-filed issues ✓ match; "Hot bugs" ✗ no opt-in
    - **Data after:** **QRK-240***: depth 1; ✓ **Run "Test gaps" × QRK-240**

16. **SC-16 The engine's own changes never trigger**
    - **Given** a run's issue action sets QRK-229's label to auto-fixed, and another workflow matches label auto-fixed
    - **When** the label is set
    - **Then** that change doesn't count as a match for any workflow

### Starting work

17. **SC-17 Ask first, approve on mobile**
    - **Given** "Hot bugs" defaults to Ask first, and QRK-229's run reaches its Worktree run step
    - **When** you tap Approve in Needs you on your phone
    - **Then** the plan on the card is pinned and launched: bug-fix in a new worktree from quirky/main. The issue moves to in progress and is claimed, with workedBy set to the launched agent.
    - **Data before:** **QRK-229**: todo; **Run**: pending approval at "Worktree run"
    - **Walkthrough:**
      1. The card reads "Worktree run · bug-fix rev 7* · quirky/main · Claude Opus orchestrator"
      2. You tap Approve, and the plan is pinned
      3. Cap check: 1 of 2 in use ✓; host 2 of 4 in use ✓; first start-work step, so re-check ✓ still matches
    - **Data after:** **QRK-229**: ✓ in progress; worked by the launched agent; links to the worktree and session; **Run**: active

18. **SC-18 Two devices approve at once**
    - **Given** QRK-229's step is pending
    - **When** you tap Approve on your phone and click Approve on the desktop at the same moment
    - **Then** one approval wins and launches once; the other device shows "Already approved"

19. **SC-19 The pipeline changes while approval is pending, or after**
    - **Given** QRK-229's step uses bug-fix rev 7
    - **When** (a) bug-fix is saved as rev 8 while the step is still pending; (b) bug-fix becomes rev 8 after you approved and while the step is queued
    - **Then** (a) the card updates to rev 8 and marks what changed before you approve; (b) the queued launch runs rev 7, the version you approved

20. **SC-20 Dismiss**
    - **Given** QRK-214's run is pending approval to feed workstream "Test gaps"
    - **When** you press Dismiss
    - **Then** the run ends as dismissed, and the issue is unchanged apart from an activity entry

21. **SC-21 Start automatically**
    - **Given** a step overrides its workflow's Ask first with Start automatically
    - **When** the run reaches that step
    - **Then** its plan is pinned at that moment, and it goes straight to the cap check

22. **SC-22 Over the cap: queued, then re-checked**
    - **Given** "Hot bugs" allows 2 active and 2 are active
    - **When** QRK-226's first start-work step is approved, and later a slot frees; (a) QRK-226 still matches; (b) QRK-226 was canceled while it waited
    - **Then** QRK-226 queues "1st in line" until the slot frees; then (a) it launches; (b) it's dropped with "the issue was canceled while queued"
    - **Data before:** **Hot bugs**: 2 of 2 active; **QRK-226***: approved
    - **Walkthrough:**
      1. The cap is full, so QRK-226 is queued
      2. QRK-219's pipeline finishes, which frees a slot
      3. (a) Re-check ✓, so it launches; (b) Re-check ✗ canceled, so it's dropped
    - **Data after:** (a) ✓ **Run × QRK-226** active; (b) **Run × QRK-226** dropped, with its reason

23. **SC-23 Later start-work steps don't re-check the trigger**
    - **Given** a workflow triggered on status todo whose second start-work step (feed workstream "Test gaps") follows a worktree run, which moved the issue to in progress when it launched
    - **When** the run reaches the second step
    - **Then** the step proceeds without re-checking the trigger, because the run already owns the issue

24. **SC-24 The host's max**
    - **Given** this host's max is 4, and 4 start-work steps are active across its projects
    - **When** any other run on this host passes approval
    - **Then** it queues even if its workflow has room, and the setting and header read "Max active runs on this host"

25. **SC-25 Pause everything**
    - **Given** 3 runs are active and you turn on Pause issue automation
    - **When** 4 new matches arrive and a queued run's turn comes
    - **Then** active work continues; the new matches and the queued launch are held as "automation paused"; when you resume, you choose Resume and start held matches, or Resume and dismiss them

26. **SC-26 Feed a workstream**
    - **Given** "Test gaps" feeds workstream "Test gaps" and asks first
    - **When** you approve QRK-214
    - **Then** QRK-214 becomes a todo in that workstream. No workflow cap applies, because the workstream's worker cap governs. The issue is claimed, and the banner and run view link to the workstream. No new kind of issue link is added, because older builds read issue links strictly. Feeding counts toward no cap, including the host max. The step ends Done when the todo is done, or Failed if the workstream is archived first.

27. **SC-27 Hand to a bot**
    - **Given** "Stale ideas" hands issues to bot Scout with a cap of 3
    - **When** QRK-198's handoff is approved
    - **Then** Scout gets a new item carrying the issue, and it counts as active until Scout closes the item. Closed done means Done. Closed canceled, or capped out, means Failed. Scout's own pause and queue still apply. Hand to bot can't be chosen for a project whose host is `quirky serve`, because bots don't run there.

28. **SC-28 Worktree run in a folder workspace**
    - **Given** a folder-workspace project with a worktree-run workflow
    - **When** (a) two issues match at once; (b) you pick a pipeline with a draft-PR gate
    - **Then** (a) the first runs its pipeline in the folder itself, and the second queues because the cap there is always 1; the branch guard never holds anything; (b) the editor won't save, with "This pipeline needs git (draft PR gate), and this project is a folder"

### While a run is in progress

29. **SC-29 What Done and Failed mean**
    - **Given** QRK-229's worktree run is active
    - **When** (a) bug-fix finishes with all stages passed and draft PR #960; (b) it finishes passed with no PR; (c) it's stopped, or can't start; (d) the pipeline monitor flags it stuck
    - **Then** (a) the step takes Done with the PR attached, and its cap slot frees; (b) it takes Done with no PR; (c) it takes Failed with the reason; (d) the step shows "Needs attention" on the banner, in the Active tab and in Needs you, and keeps its cap slot until you stop it (Failed) or it recovers
    - **Action outputs:**

      | Action | Done when | Failed when |
      |---|---|---|
      | Worktree run | its pipeline finishes passed | it can't start, its pipeline is stopped, or its worktree is removed |
      | New workstream | its pipeline finishes passed | it can't start, its pipeline is stopped, or the workstream is archived first |
      | Feed workstream | the todo is marked done | the workstream is archived first |
      | Hand to bot | the bot closes the item as done | the bot closes it canceled, or a bot cap stops it |

30. **SC-30 A long wait doesn't hold a slot**
    - **Given** QRK-219's worktree run took Done, and the run is now waiting up to 14 days for PR #960 to merge
    - **When** another "Hot bugs" match is approved
    - **Then** the waiting run doesn't count against the cap, so the new match can launch

31. **SC-31 A wait isn't met**
    - **Given** the wait for the PR merge has a 14-day timeout and a Not met path to "Notify: PR never merged"
    - **When** (a) 14 days pass; (b) the PR closes unmerged; (c) the step before it took Done with no PR
    - **Then** in each case the wait takes Not met and records why: timed out, closed unmerged, or no PR. Without a Not met path, the run ends "not met" and shows in Recent.

32. **SC-32 The event happened before the wait**
    - **Given** PR #960 merges while the run is still posting its "Draft PR is up" comment
    - **When** the run reaches the merge wait
    - **Then** it sees the merge has already happened and takes Met at once

33. **SC-33 A launch fails**
    - **Given** "Tasks → feature" creates a workstream in repo quirky-docs, which isn't available on this host, and its step has a Failed path to "Comment reason, then Notify"
    - **When** the step launches
    - **Then** the comment is posted with the reason, you're notified, and the run ends failed; the issue's status isn't changed, and the slot is freed

34. **SC-34 Three failed runs pause the workflow**
    - **Given** "Tasks → feature" has 2 failed runs in a row
    - **When** a third run fails
    - **Then** the workflow pauses itself, the Workflows tab marks it "Paused after 3 failures", and you're told why; new matches are held until you turn it back on

35. **SC-35 Retry or crash never duplicates work**
    - **Given** QRK-215's step "New workstream" was launching
    - **When** (a) Quirky crashes after the workstream was created but before the step recorded it; (b) the step failed, and you press Retry from this step
    - **Then** in both cases the launch reconciles under the same step identity. It finds the workstream if one exists and carries on with it, and creates one only if none exists. There's never a second workstream, worktree, bot item or issue action running at the same time or created by a crash. A one-off run or bot item that has already ended can't be reopened. In that case Retry starts the next one under the same step identity, only after the first one's end is recorded, and the run view shows both attempts.
    - **Data before:** **Step "New workstream" × QRK-215***: launching; **Workstream** qrk-215-settings-aliases*: created, not recorded
    - **Walkthrough:**
      1. Quirky restarts and finds the step still launching
      2. Reconcile finds qrk-215-settings-aliases for this step identity
      3. The step records it and moves on
    - **Data after:** **Step**: ✓ active; exactly one workstream linked

36. **SC-36 Cancel a run**
    - **Given** QRK-219's worktree run is active
    - **When** you press Cancel run
    - **Then** the workflow run ends as canceled, and the dialog lists what keeps running: "bug-fix in qrk-219-folder-rename", with a link to stop it. That work keeps its cap slot until it ends.

### Editing workflows

37. **SC-37 Edits don't change runs that are already in flight**
    - **Given** QRK-219's run started on "Hot bugs" revision 3 and is waiting
    - **When** you save revision 4, which removes the follow-up step
    - **Then** QRK-219 still files its follow-up under revision 3; new matches use revision 4

38. **SC-38 Validation**
    - **Given** a workflow in the editor or a YAML file
    - **When** it has a loop, a path that never ends, a step pointing at a step that doesn't exist, or an unknown action
    - **Then** it can't be saved, and the editor shows each problem; if the file was edited outside Quirky, the last valid revision keeps running, with Show diff and Restore offered

39. **SC-39 Visual and YAML are the same graph**
    - **Given** a workflow open in the editor
    - **When** you switch between Visual and YAML
    - **Then** both show the same steps, outputs and ends, and a change in one appears in the other

40. **SC-40 Test a workflow**
    - **Given** "Hot bugs" is open in the editor
    - **When** you press Test workflow, pick QRK-229, and assume the worktree run ends Done and the PR merges
    - **Then** nothing starts. The canvas highlights the path the run would take and dims the rest. The panel explains each condition result, which workflow wins and which also runs, any skip for an existing claim, the approval card text, the cap outcome, and any hold.
    - **Test panel:**

      | Shown | Value |
      |---|---|
      | Winner | ✓ "Hot bugs", 1st of 3 that match; "Notify on urgent" also runs |
      | Guard | ✓ filed on main |
      | Condition | Labelled needs-design? → No |
      | Approval | Ask first: "Worktree run · bug-fix · quirky/main · Claude Opus orchestrator" |
      | Cap | 2 of 2 active, so it would queue 1st in line |
      | Path | Comment, wait up to 14 days for the merge, file test_gap, end |

41. **SC-41 Starter templates**
    - **Given** a project with no workflows
    - **When** you open Automation
    - **Then** the empty state offers Fix a bug, Route to a workstream and Follow up after merge, each opening the editor prefilled; Start from scratch opens it empty

42. **SC-42 Agent changes that need your review**
    - **Given** an agent uses the CLI
    - **When** (a) it creates a disabled workflow, tests it, approves a pending run, or reads runs; (b) it enables a workflow, or edits one that's enabled
    - **Then** (a) the action takes effect, and the activity names the agent; (b) the change is saved as a proposed revision that doesn't run. It shows under Workflows as "Change waiting for your review", with the diff. The enabled revision keeps running until you accept, and nothing changes if you reject.
    - **Data before:** **Hot bugs**: enabled, rev 4
    - **Walkthrough:**
      1. An agent runs `quirky issue workflow edit hot-bugs` and raises max active to 5
      2. Rev 5 is saved as proposed; rev 4 keeps running
      3. You open the review and accept
    - **Data after:** **Hot bugs**: enabled, ✓ rev 5 live; activity "Rev 5 proposed by Claude in qrk-250*, accepted by you"

### Where you see it

43. **SC-43 The issue banner**
    - **Given** an issue with runs
    - **When** you open the issue
    - **Then** the banner shows the claiming run's state with the one action that fits it, and lists "also runs" runs in a collapsible row. Every transition is in the issue's activity, naming the workflow.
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

44. **SC-44 Run view**
    - **Given** QRK-219's run is waiting on its merge
    - **When** you open the run
    - **Then** it opens on the canvas of its pinned revision, with completed, active, failed and untaken paths marked. Selecting a step shows its inputs, outputs and attempts, and, for a wait, its timeout. Continue without waiting is recorded as your manual override, never as the event. A Timeline tab lists the same history in order.

45. **SC-45 Notifications and mobile**
    - **Given** a run step, or an agent's workflow change, is waiting for you
    - **When** it becomes pending
    - **Then** a desktop notification is raised, and the paired phone's Needs you lists it under Workflow approvals with Approve and Dismiss

46. **SC-46 The CLI**
    - **Given** a person, script or agent in the project
    - **When** it runs `quirky issue workflow list|show|create|edit|enable|disable|order|test|run`, or `quirky issue workflow runs|approve|dismiss|retry|cancel`
    - **Then** it sees and changes the same workflows and runs as the UI, under the same rules, including the review rule in SC-42

47. **SC-47 An older client**
    - **Given** a host with issue workflows and a client from before them
    - **When** the client connects
    - **Then** it shows no Automation view and nothing breaks; workflows keep running on the host

48. **SC-48 Archive a workflow**
    - **Given** "Tasks → feature" has one run in flight
    - **When** you archive it
    - **Then** it stops matching and leaves the list. It stays viewable, with its runs and revisions, under Archived. The run in flight finishes on its pinned revision. Restore puts it back in its old place, disabled.

49. **SC-49 A stale approval card**
    - **Given** your phone shows QRK-229's card for bug-fix rev 7, and the step's offer has since changed to rev 8
    - **When** you tap Approve on the phone
    - **Then** the approval is rejected with "This changed since you opened it", and the card reloads showing rev 8 and what changed; nothing launches until you approve the new offer. Run on these works the same way, applying only to the plans it previewed.

## Screens

Mock: [mock/mock.html](mock/mock.html). Inventory: [mock/screens.md](mock/screens.md). The mock was signed off at v3, and v4 applies Astra's spec-review adjustments:

- a reachable example condition
- "Continue without waiting" recorded as a manual override
- the exact approval shown in Run on these
- also-runs runs listed on the banner
- "Not met" outputs

The mock's neutral styling is only for review. The build uses STYLEGUIDE.md tokens and node-type icons.

- **Automation view**
  - Default: Workflows tab plus Pending, Held, Queued, Active and Recent, with the global pause and this host's max. Acceptance: matches mock.
  - Empty: starter templates. Acceptance: matches mock.
  - Paused: held notice with both resume choices. Acceptance: matches mock.
- **Workflow editor**
  - Visual: canvas with labeled outputs, + insert, palette, Zoom and Fit, and the branch guard on the trigger. Acceptance: matches mock.
  - Action selected: start-work inspector with the approval override. Acceptance: matches mock.
  - Test: dry-run path and panel. Acceptance: matches mock.
  - YAML: the same graph, with explicit ends. Acceptance: matches mock.
  - Invalid: per-line problems with the last-valid fallback. Acceptance: matches mock.
  - Also runs blocked. Acceptance: matches mock.
- **Run on existing matches**
  - Default: checklist, exactly what's approved, and now vs wait in line. Acceptance: matches mock.
- **Workflow run**
  - Waiting: pinned canvas with step inspector and manual override. Acceptance: matches mock.
  - Timeline. Acceptance: matches mock.
  - Failed: attempts and Retry from this step. Acceptance: matches mock.
- **Issue banner.** Pending, held on branch, abandoned, queued, active (with also-runs list), failed and dropped. Acceptance for each state: matches mock.
- **Mobile Needs you**
  - Default: Workflow approvals cards. Acceptance: matches mock.
  - Empty. Acceptance: matches mock.

**Open questions from the mock:**

- **Elements with no component in the repo today.** The tech spec decides how each is built, most likely by extending the pipeline canvas parts:
  - the workflow row and drag reorder
  - starter template cards
  - labeled outputs and + insert
  - node palette
  - on-failure path styling
  - branch guard badge
  - match preview
  - invalid-file notice
  - also-runs error
  - dry-run panel
  - approval scope and cap summary
  - run timeline
  - wait step and node detail inspector
  - issue banner
  - mobile approval card and its Approve button
- **Behavior with no mocked UI:**
  - **Run workflow… on an issue (SC-3).** The menu entry and its picker aren't mocked.
  - **"Change waiting for your review" (SC-42).** The review screen, with its diff, accept and reject, isn't mocked.
  - **The Cancel run dialog (SC-36).** The dialog that lists continuing work isn't mocked.
  - **Archive and the Archived list (SC-48).** Not mocked.
  - **"Needs attention" for a stuck step (SC-29).** The banner, Active-tab and Needs you states aren't mocked.
  - **The stale-card rejection (SC-49).** Not mocked.

## Scope and non-goals

**In v1:**

- **Trigger:** the issue trigger with the two time conditions and the branch guard.
- **Steps:** conditions, the four start-work actions, waits, issue actions and notify, with Failed and Not met paths. Graphs are acyclic.
- **Editor:** Visual and YAML tabs, validation, Test workflow, and starter templates.
- **Views:** the Automation view, run views (canvas and timeline), issue banners, and manual Run workflow….
- **Notifications:** mobile approvals in Needs you, and desktop notifications.
- **CLI:** the `quirky issue workflow` commands, with review for agent changes to enabled workflows.
- **Controls:** approval defaults and overrides with pinned plans, per-workflow caps, the per-host max, and the global pause.
- **Platforms:** folder workspaces and remote hosts, behind a capability flag.

**Not in v1:**

- **Shell-command nodes.** No arbitrary code runs unattended.
- **Free-text criteria.**
- **Loops inside a workflow.**
- **A Schedule trigger.** The format has room for it. A follow-up spec adds it and migrates today's Automations.
- **External trackers as triggers.** Linear, GitHub and GitLab triggers are a follow-up spec on the same engine.
- **A max shared across hosts.**
- **Rewriting pipelines or Automations.**

## Decisions Locked

### Rule criteria and triggers
- A workflow fires when an issue goes from not matching to matching, whether on create or on any edit.
- Criteria are kind, priority, status, labels (any, all or none of), filed-by, and a location path glob.
- Two time conditions: untouched for N days, and in current status for N days. They're checked periodically, and crossing one counts as a new match. The engine's own writes don't count as touches.
- No automatic backfill. Run on these is the explicit action.
- Workflows belong to one project or folder workspace.

### Firing once and guardrails
- One automatic run per workflow and issue. Manual starts create new runs, and retries reuse the run and its step identities.
- Approval is set per workflow (Ask first or Start automatically) and can be overridden per start-work step. New workflows ask first. The approval card shows exactly what's authorized, and approving pins that plan.
- Each workflow has a cap. Each execution host has a configurable max. Only running work counts, and the rest waits in line.
- Workflows are ordered, and the first claiming workflow that matches takes the issue. "Also runs" workflows run alongside it. There's one claiming run per issue at a time: held, pending, queued, active and waiting runs count, and so does manual Start work. Later claiming matches are skipped and logged.
- Issues filed by automation trigger nothing by default. A trigger can opt in. Chain depth is capped at 3, and deeper matches are held.
- Each workflow has a toggle, and there's a global pause. Matches during a pause are held, and active work continues.
- The issue is re-checked before a run's first start-work step only. If it no longer matches, or it's closed, the step is dropped and logged.
- The branch guard is built in. A match on an issue filed from an unmerged branch is held until that branch merges, meaning its PR merged by any method or its head is in base. It's then re-checked, and you can release it early by hand.
  - An abandoned branch (PR closed unmerged, or the branch deleted without reaching base) stays held and is flagged.
  - An unreachable remote keeps the match held.

### What the action creates
- There are four start-work actions:
  - worktree run (one-off pipeline)
  - new workstream with a pipeline
  - todo in an existing workstream
  - hand to a bot
- Each action finishes when its work finishes. Done carries the PR, if any. Failed covers couldn't start, failed, stopped and canceled.
- The pipeline is a named one, or the default for the issue's kind. The resolved revision is pinned at approval.
- The repo and base are set on the action. A single-repo project defaults to its repo and default branch.
- Stage agents come from the pipeline's cast. The action only picks the orchestrator, with a project default.
- A bot handoff uses the same approval and caps, and stays active until the bot closes the item.
- Feeding a workstream needs approval. No workflow cap applies.
- In a folder project, a worktree run happens in the folder itself, with a cap of 1 and no branch guard. Pipelines that need git can't be chosen.

### Feedback on the issue and failures
- A launch moves the issue to in progress and claims it. The activity names the workflow.
- An issue shows a banner for its claiming run and lists any also-runs runs. The Automation view has Pending, Held, Queued, Active and Recent tabs. Pending approvals add to the triage badge.
- Pending approvals raise a desktop notification, and you can approve or dismiss them on mobile.
- A failed launch is marked failed with its reason. The issue's status is left alone, the slot is freed, and Retry is offered. A workflow pauses itself after 3 failed runs in a row.
- Changes the automation makes never trigger a workflow.

### Workflows and editor
- It's a general workflow editor (canvas plus YAML tabs) that reuses the pipelines editor's parts, alongside a CLI.
- YAML files live in Quirky's data folder, per project. They're watched and validated, with a last-valid fallback.
- v1 has the issue trigger only. The format carries a trigger type so a Schedule trigger (replacing Automations) and external trackers can follow.
- Node types are conditions and branches, the four start-work actions, Wait (PR or branch merge, approval, N days), issue actions and Notify. There are no shell nodes, and graphs are acyclic.
- Each wait has a timeout (7 days by default) and Met and Not met outputs. Not met covers timeouts, a PR closed unmerged, and no PR. Waits survive restarts and pass at once if their event already happened.
- Each action can have a Failed path. Without one, the run stops, is marked failed, and offers Retry from this step.
- "Also runs" workflows don't claim the issue and can't start work.
- Each run is pinned to its workflow revision.
- Test workflow is a dry run against a chosen issue with assumed outcomes.
- A run opens on its pinned canvas, with a timeline tab. Continue without waiting is recorded as a manual override.
- Step identities and launch reconciliation mean a retry or crash never creates a second worktree, workstream, bot item or issue action.
- Cancelling a run lists the work that continues, links to stop it, and that work keeps its cap slot until it ends.
- Agents can do everything through the CLI. Any CLI change that enables a workflow, or updates an enabled one, is saved as a proposed revision and waits for your review in the app or on mobile. Quirky can't tell you at a terminal apart from an agent, so this applies to your CLI changes too. A valid edit made outside the app to an enabled workflow's file is handled the same way.
- Workflows can be archived and restored. There's no hard delete.
- A stuck pipeline keeps its slot and shows "Needs attention".
- A skipped match doesn't use up the automatic run.

### Scope and success
- Out of v1: shell nodes, free-text criteria, loops inside a workflow, and a max shared across hosts. External trackers and the Schedule trigger come in follow-up specs.
- Success criteria:
  - never a duplicate run
  - routine issues reach a draft PR with no human step beyond the approval you chose
  - every outcome can be explained

### Process
- Gray areas came from the standard set, without adhd.
- Approach: a workflow runtime inside the issues service.
- UX review: Looks right at v3, and v4 applies Astra's spec-review adjustments. Astra's peer reviews of mock v2 and of logic.md fed into v3, v4 and this revision.

## Industry Insights

- **Fire on the transition into a match, and only once.** Devin's Linear automations fire only when a ticket goes from not matching to matching. Linear's triage rules run top-down in order. ([Devin: Linear integration](https://docs.devin.ai/integrations/linear.md), [Linear: Triage](https://linear.app/docs/triage.md))
- **Self-triggering is the main failure in rule automation.** Jira's loop protection stops a flow only after 10 quick re-triggers, and slower loops get through. GitHub doesn't start workflow runs for events caused by its own token. ([Atlassian: service limits](https://support.atlassian.com/cloud-automation/docs/automation-service-limits/), [GitHub: triggering a workflow](https://docs.github.com/en/actions/using-workflows/triggering-a-workflow))
- **Cost runaway is the top risk when agents start from issues.** In 2026 Copilot moved to token-based credits with budgets and caps. Devin bots stop at their usage limit. Linear added spend limits for the workspace, each user, and each loop. ([GitHub: usage-based billing](https://blog.github.com/news-insights/company-news/github-copilot-is-moving-to-usage-based-billing/), [Devin: bot usage limits](https://docs.devin.ai/work-with-devin/bots/usage-limits), [Linear changelog](https://linear.app/changelog))
- **Agents see the issue only at assignment.** Copilot ignores comments added after assignment, so issue quality decides run quality. That's an argument for asking first by default. ([GitHub: kick off a task](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/kick-off-a-task))
- **On SQLite, record changes in the same transaction and key effects uniquely.** A trigger-written outbox is "exactly-once-ish", so handlers have to be idempotent. Without AUTOINCREMENT, rowid reuse can skip events. External effects need their own idempotency keys, or a claim with a lock and later reconciliation. ([cdc-outbox-demo](https://github.com/frankfross/cdc-outbox-demo), [SQLite: autoincrement](https://sqlite.org/autoinc.html), [Burning Monk: inbox and outbox](https://theburningmonk.com/2026/05/inbox-outbox-patterns-for-reliable-event-processing/))
- **Time-based conditions need a reconciler.** Jira's scheduled trigger re-selects matching issues on a timer and disables itself after 10 failures. ([Atlassian: Jira automation triggers](https://support.atlassian.com/cloud-automation/docs/jira-automation-triggers/))
- **Bolting events onto a tick scheduler goes wrong.** In n8n, one webhook produced duplicate executions. Airflow tells subscribers to be idempotent because delivery is at-least-once. That's why this doesn't extend Automations. ([n8n #31837](https://github.com/n8n-io/n8n/issues/31837), [Airflow: event-driven scheduling](https://airflow.apache.org/docs/apache-airflow/stable/authoring-and-scheduling/event-scheduling.html))
- **Pull intake makes "why wasn't this picked up?" hard to answer.** Pull recovers well from crashes, but approvals turn into eligibility filters, and every skip needs a recorded reason. ([Trinity #1081](https://github.com/Abilityai/trinity/issues/1081), [Retasc](https://retasc.com/guides/linear-vs-jira-vs-agent-first))

## Deferred Ideas

- **Schedule trigger.** A Schedule trigger that replaces today's Automations, migrating their run history and the quirkyd and ssh-bridge scheduler owners. This is a follow-up spec.
- **External trackers as triggers.** Linear, GitHub and GitLab triggers, each with its own criteria and change detection. This is a follow-up spec on the same engine.
- **More node types:** shell-check nodes, free-text criteria, and loops inside a workflow.
- **A max shared across hosts.**
- **[tech-spec] Recording issue changes.** How issue writes record changed issues: extend the commit scope, or use a trigger-written outbox with AUTOINCREMENT.
- **[tech-spec] Merge tracking for the branch guard.** Record the filing repo, branch and PR independently of worktree links, because the PR linker today finds issues through linked worktrees and issue references. It has to handle squash merges, deleted worktrees and unreachable remotes.
- **[tech-spec] Launch reconciliation.** How each launcher (one-off run, workstream create, workstream todo, bot trigger, issue actions) is reconciled with step identity. One-off creation provisions several resources before it returns and takes no idempotency key today. Crash tests go between each effect and its acknowledgement.
- **[tech-spec] Waking waits and step completion.** How the PR linker, the run-completion watcher, workstream todos and bot item closes wake waits and complete steps.
- **[tech-spec] Workflow file storage.** The data-folder layout for workflow files, and moving it when a project is renamed or re-keyed.
- **[tech-spec] CLI.** The exact verbs, flags and output for `quirky issue workflow`, and how a caller is identified as an agent for the review rule.
- **[tech-spec] Shared components.** Which pipeline canvas parts become shared workflow-editor components.

## Glossary

- **Workflow.** A named, ordered, per-project acyclic graph stored as a YAML file. It has one trigger and its steps. Each save that passes validation creates a new **revision**.
- **Issue trigger.** The workflow's entry point. It fires on the change that turns an issue from not matching to matching, and never on edits that leave it matching.
- **Branch guard.** Part of every issue trigger. A match on an issue filed from an unmerged branch is held until that branch merges.
- **Claiming workflow.** The default kind. Only one claiming run can be in flight for an issue at a time.
- **Also runs.** A workflow that doesn't claim the issue and can't start work.
- **Automatic run.** The run a workflow creates on its own when an issue starts matching. There's at most one per workflow and issue.
- **Manual run.** A run you start with Run workflow… or Run on these. Starting it approves its first start-work step.
- **Step.** One node in a run. Its stable identity lets a retry or restart reconcile with work already created.
- **Start-work step.** A worktree run, new workstream, feed workstream or hand-to-bot step. It finishes when its work finishes.
- **Active work.** A start-work step whose work is still running. Only active work counts against caps.
- **Pinned plan.** What an approval authorizes: the action, pipeline revision, repo, base and agent. It's what launches, even if the pipeline changes later.
- **Held.** Waiting on something outside the workflow: a branch merge, the global pause, the chain-depth limit, or a paused workflow.
- **Skipped.** A match that didn't start because the issue already had claiming work in flight, or was filed by automation without an opt-in.
- **Dropped.** A first start-work step that didn't launch because the issue no longer matched when its turn came.
- **Met / Not met.** A wait's two outputs. Not met records why: timed out, PR closed unmerged, or no PR.
- **Chain depth.** How many automation hops separate an issue from the original one.
- **Proposed revision.** An agent's change to an enabled workflow, or an agent enabling one. It doesn't run until you accept it.
- **Test workflow.** A dry run against a chosen issue that starts nothing.

## Status & amendments

**Status:** Approved (2026-12-11).

**Amendments:**

- **2026-12-11, after tech-spec review.** These answer conflicts the tech spec found between this spec and the code, plus Astra's review of it:
  - **Stuck pipelines.** Pipelines have no failed state. A stuck pipeline keeps its slot and shows "Needs attention" (SC-29).
  - **Skipped matches.** A skipped match doesn't use up the automatic run (SC-8, SC-9).
  - **Manual Start work.** Start work and automated launches share one reservation, and Start work drops a run that hasn't launched yet (SC-9).
  - **Feeding a workstream.** It counts toward no cap, and it fails only if the workstream is archived (SC-26).
  - **Bots.** Hand to bot isn't available on `quirky serve` hosts (SC-27).
  - **Archiving workflows.** Workflows can be archived and restored (SC-48).
  - **CLI changes are treated as an agent's.** Any CLI enable, or edit to an enabled workflow, becomes a proposal. So does a valid edit made outside the app to an enabled workflow's file (SC-42, SC-46).
  - **Approval offers.** An approval applies to the exact offer you saw, so a stale card is rejected (SC-49).
  - **Pinned revision numbers.** These come from workflow-owned pipeline snapshots, so they don't appear in Pipelines settings.
  - **Start work on a launched run.** Start work on an issue whose automated run has already launched is refused, with a link to the run (SC-9).
  - **Retry after the work ended.** For a one-off run or bot item that has ended, Retry starts the next attempt only after the first one's end is recorded (SC-35).
  - **Workstream link.** A fed issue's workstream link is the run's resource, shown on the banner (SC-26).
