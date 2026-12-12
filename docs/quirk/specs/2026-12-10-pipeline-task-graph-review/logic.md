# Pipelines that run SDD: the Task graph stage and the upgraded Review stage

**Status:** Approved (2026-12-10) · Tech spec: authored ([tech.md](tech.md); crosses main, shared, renderer, CLI and mobile) · Builds on [workstream pipelines](../2026-12-07-workstream-pipelines/logic.md)

## Status & amendments

**Amendments:**

- 2026-12-11: round 1 of a Review stage reviews from the branch merge-base, not from the commit the stage started on (which made round 1 an empty diff). Found while building the Review stage; decided through the run's question (default taken). Affects [A Review stage: entry, range and criteria](#a-review-stage-entry-range-and-criteria) and SC-8.

## Conceptual model

A pipeline can now run subagent-driven development (SDD) the way the `quirk:subagent-driven-development` skill does. The difference is that Quirky holds SDD's rules instead of a prompt. Two things change on the pipeline canvas:

- **Task graph** is a new stage kind. When it opens, the orchestrator breaks the work into a task graph and submits it. Quirky then runs the graph:
  - dispatches each task as soon as its dependencies have merged green, up to the stage's width
  - keeps tasks that share a file apart
  - audits each returned tree, commits exactly what passed, and merges onto the last green commit
  - runs a targeted gate after each merge pass
  - opens checkpoints that hold dependents' merges, and runs a final gate at the end
- **Review** is today's Review stage, upgraded. Its lenses run in parallel, each finding carries a severity, the orchestrator rules on every finding, and **fix packets** fix the accepted ones. The stage passes when a review round leaves nothing accepted above the stage's threshold. Every pipeline can use it, after a Task graph stage, a plain Implement stage, or any other stage.
- **The SDD preset** in the Add stage menu inserts both stages, configured like the SDD skill. Once inserted, they're two ordinary stages, and you can edit or remove either one.

The two stages never call each other. Both use one capability inside Quirky, the **scoped worker**: a session in its own worktree with a declared file scope, audited when it returns, then committed and merged under the same rules. Task graph tasks, checkpoint fixes and Review fix packets are all scoped workers.

Findings and rulings live in a **rulings ledger** on the workstream, not on a stage. A finding dismissed at a checkpoint therefore stays dismissed when the Review stage sees it again.

Who does what:

- **Quirky** schedules, locks, audits, commits, merges, gates, counts rounds, and keeps the ledger.
- **The orchestrator** decomposes the work, handles violations and stopped tasks, rules on findings, groups fix packets, and decides contract-based rework.
- **You** see everything on the stage sheets. A card reaches you only when a stage stalls, when a floor decision is due, or when the orchestrator escalates.

The SDD skill itself doesn't change. A Task graph stage refuses to load it, so two schedulers never run one branch.

## Data flow

### Submitting and amending the graph

When a Task graph stage opens, the orchestrator decomposes the tech spec and submits a task file through a new stage command. Quirky validates the file before anything dispatches. Every task needs:

- a contract
- literal acceptance commands
- `scope.files`
- exactly one member (repo)
- its dependencies

An edge is either a **dependency edge**, where the target needs the source's output, or an **ordering edge**, where the two only share a file. Quirky rejects the file, giving the reason, when:

- the edges form a cycle
- a required field is missing
- a task spans more than one member

Once the graph passes, the stage sheet and the orchestrator's wake both show its projected shape:

- task count and edges
- the critical path
- which tasks will open checkpoints
- peak width against the cap

If the stage sets **Require graph approval** (off by default), the shape becomes an approval decision before anything dispatches.

The orchestrator may amend **pending** tasks at any time. It can add tasks, revise a contract, reclassify an edge, or widen a scope, subject to the floor below. Quirky records every change. Running, accepted and merged tasks are fixed.

### The scheduling loop

There are no waves. A pending task is **ready** when every predecessor has merged into the member's **green commit**, the newest integration commit whose gate passed, and its files are free of every held lock. Quirky dispatches ready tasks up to the stage's width (default 4, max 8), longest downstream path first, then in plan order. A ready task with no free slot shows **waiting for a slot**.

Each task is a scoped worker forked from the green commit. When it returns, Quirky checks it in this order:

1. HEAD hasn't moved.
2. Every changed path, untracked files included, is inside `scope.files`.
3. The acceptance commands pass when Quirky runs them.
4. Quirky commits exactly the audited tree.

A failed acceptance, or a worker reporting BLOCKED or FAILED, gets **one automatic retry**: a fresh worker in the same worktree, with the failure in its prompt. A worker's report is advisory, and the tree decides. A missing report with a clean audit and passing acceptance is accepted. NEEDS_CONTEXT goes to the orchestrator.

An accepted task merges once it's mergeable, one merge at a time, onto the green commit. Each scheduling pass ends with a **merge gate** that runs:

- the stage's build command
- the merged tasks' acceptance commands
- the test files the diff owns or touches, run through the stage's targeted test command

A green gate advances the green commit. A red gate holds it. Nothing merges onto the red tip, and new work keeps forking from the last green commit. Quirky wakes the orchestrator, which files a fix task.

A gate runs on the member's host by default. A gate marked **CI** instead pushes the integration branch, dispatches the workflow the gate declares (with its inputs) on that branch, and waits for the run. It needs no PR.

After the last merge, the **final gate** adds the full suite. A green final gate passes the stage. The stage's handoff outputs carry the task contracts and acceptance items, so later stages can use them as review criteria.

### Violations and the floor

Quirky stops what's affected, keeps the worktree, and wakes the orchestrator in each of these cases:

- a task changes files outside its scope
- a worker commits its own work
- the main integration tree is dirty or has moved

The orchestrator has full authority from there: it can re-plan, widen the scope, redispatch, or drop the task. A task that fails twice is stopped. A card reaches you only when nothing can run, when the orchestrator escalates, or when the stage pauses.

**The floor.** The orchestrator can't waive these four rules:

- Two running tasks never share a file.
- Only the audited tree is ever committed.
- Nothing merges onto a dirty or moved main tree.
- A scope never widens onto a file that changed on the green commit since the task forked. That task must be redispatched instead.

### Checkpoints

Checkpoints are on by default, and a stage flag turns them off. At most 2 can be open at once.

- **Opening.** A checkpoint opens when the window merged since the last checkpoint contains a task with dependency-edge dependents.
- **The review.** It runs one round of the stage's own checkpoint lenses at standard depth, using the rulings ledger and scoped workers. It doesn't use the Review stage.
- **Holding.** While it's open, it holds the **merge** of those dependents, never their work.
- **Closing.** Quirky supersedes any held dependent whose `scope.files` a fix touched. The orchestrator supersedes, with a reason, any held dependent whose consumed contract a fix changed, such as a signature, field or status code. Every other dependent merges as-is.

A superseded dependent is discarded. It redispatches from the new green commit, with the revised contract, after the checkpoint closes.

### Folder and remote members

- **Folder members.** Tasks run one at a time, in place. Quirky audits each by file snapshot against `scope.files`, and labels the stage degraded. Retries and green-only merging don't apply, because there's no commit to roll back to.
- **Remote members.** A new peer capability does the forking, auditing, committing and merging on the remote host. A remote host without that capability runs its tasks serially under the orchestrator, labeled degraded.

### A Review stage: entry, range and criteria

A Review stage opens with its **entry gate**, normally the full suite. If an earlier stage already ran the same command green on the same tree, Quirky reuses that result. The suite therefore runs once when nothing changed in between, and again if a stage like Simplify changed something. No lens dispatches over a red build.

The review **range** belongs to the Review stage alone. Round 1, and any later round that falls back to a full review, reviews everything on the workstream branch: from the merge-base of the member's branch with the workstream's base branch up to HEAD. Closure rounds review from the previous round's head. This holds no matter what stage came before.

The **criteria** come from the stage's declared inputs. When an earlier stage published task contracts and acceptance items (a Task graph stage does), those are the criteria. Otherwise the criteria are the logic and tech specs and the previous handoff note. Criteria reach each lens verbatim. Implementer reports and the orchestrator's reasoning never reach a lens.

### A Review round

Each declared lens runs as its own read-only check session, in parallel. Each lens:

- must differ in model family from every author of the code under review, though lenses may share a family with each other
- receives the dismissed findings from the rulings ledger, with their original IDs
- reports findings with an ID under its own prefix, a severity (CRITICAL, HIGH, MEDIUM or LOW), a confidence, and evidence

The round closes only when **every lens has reported**. A lens that crashes, times out, reports it couldn't review, or returns contested or near-totally-suppressed output blocks the round. The orchestrator relaunches it, using one of the stage's relaunches, and a decision follows when relaunches run out. The other lenses' results can't stand in for a missing one.

The orchestrator then **rules** on every finding at once. Each ruling is accept or reject, an optional effective severity, and a one-line reason, and all of them appear in the findings digest. If you veto a ruling on desktop, running work doesn't stop. The veto queues a follow-up fix packet for the next batch.

The orchestrator groups accepted findings into **fix packets** by the files they'd touch. Packets with disjoint files run in parallel as scoped workers, cast like the implementers. Each packet is audited, committed and merged onto green behind a fix-batch gate, exactly like a task.

### A Review stage's exit

- **A clean round.** A round passes the stage when it was a review round, no accepted finding is above the stage's threshold (default LOW), and the latest gate is green. A round that fixed anything always gets another review round.
- **Closure rounds.** From round 2, each lens reviews only the delta since the last round and checks its own still-open findings as closed. If a fix packet strayed outside its scope or needed a re-plan, that round reviews the whole stage range again.
- **A recurring finding.** When the same finding is still open in rounds r-2, r-1 and r, Quirky wakes the orchestrator, which decides how to break the loop.
- **The cap.** The default is 5 rounds. Reaching the cap with an accepted HIGH or CRITICAL still open puts the decision **on the floor**: only you choose more rounds, accept or stop. With only lower findings open, your standing rules can settle it.

### What the orchestrator, the liaison and older clients see

- **The orchestrator** is woken by new events: graph accepted or rejected, task returned, stopped, superseded or waiting on a slot, merge gate passed or failed, checkpoint opened or closed, lens reported or blocked, round ready for rulings, a recurring finding, and fix packet merged.
- **The liaison** receives only stage milestones and stage decisions, as it does today.
- **The new decision kinds** are graph approval, stage stalled, lens relaunches exhausted, and review cap with a HIGH or CRITICAL open.
- **Older clients** see the new activity as milestones, and the new decisions as ordinary decisions with flat options.

## Key decisions & rationale

- **Quirky holds the rules, not a prompt.** This is the pipeline's existing principle. An orchestrator that schedules and judges its own work is the weak point gated agent workflows keep hitting.
- **Two stages, not one.** Every pipeline gets multi-lens review with severity. The Review stage depends on nothing upstream, so it also works after a plain Implement stage. One SDD node was considered and rejected, because only SDD-style pipelines would have gained the review.
- **A shared scoped worker, not a shared scheduler.** Tasks, checkpoint fixes and fix packets all obey one set of audit and merge rules, and the Review stage never reaches into the Task graph stage.
- **The rulings ledger lives on the workstream.** Dismissals carry across checkpoints and review rounds. Research found that deduplicating against everything already seen is what lets review loops converge.
- **The orchestrator has wide authority, above a floor.** You chose fewer interruptions for violations. The four floor rules stay because breaking any of them lets in a merge no reviewer ever saw.
- **Severity carries an effective override, and an open HIGH or CRITICAL at the cap is a floor decision.** GitHub's multi-reviewer review blocks only on critical findings. The default threshold here, nothing above LOW, is stricter, and an open HIGH or CRITICAL at the cap always reaches you.
- **CI gates dispatch a workflow rather than wait on a PR.** In this repo a draft PR skips every check, and the Draft PR stage comes last.

### Parity with the SDD skill

This table is half of the success criterion. Every SDD rule has an enforcer, or is marked as a departure.

| SDD rule                                                                            | Enforced by                             | Note                                                    |
| ----------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------- |
| No two concurrent tasks share a file                                                | Quirky (floor)                          |                                                         |
| Dispatch waits only on dependencies, ordering, a lock or a slot                     | Quirky                                  |                                                         |
| Fork only from the green commit                                                     | Quirky                                  |                                                         |
| Commit only the audited tree                                                        | Quirky (floor)                          |                                                         |
| Main tree is clean and unmoved at merge                                             | Quirky (floor)                          |                                                         |
| A dependent merges only after every covering checkpoint closes with a rework ruling | Quirky                                  |                                                         |
| A checkpoint waits only for targeted gates                                          | Quirky                                  |                                                         |
| Retry a failed task once                                                            | Quirky                                  |                                                         |
| A cycle stops dispatch                                                              | Quirky rejects the graph                |                                                         |
| No reviewers over a red build                                                       | Quirky                                  | Entry gate and red-gate hold                            |
| The final loop starts on a green full suite for that exact tree                     | Quirky                                  | Entry gate reused by tree                               |
| A missing lens verdict is never clean                                               | Quirky                                  | Blocks the round                                        |
| Exit only on a review round                                                         | Quirky                                  |                                                         |
| No finishing with an accepted HIGH or CRITICAL                                      | Quirky                                  | Floor decision at the cap                               |
| Gate results are cached only from runs Quirky did                                   | Quirky                                  |                                                         |
| Reviewer differs in family from the authors                                         | Quirky                                  | Existing cast rule                                      |
| Never widen scope yourself                                                          | **Departure**                           | The orchestrator may widen, within the floor            |
| Worker commit: stop and surface                                                     | **Departure**                           | The orchestrator decides                                |
| Recurring finding: escalate to a human                                              | **Departure**                           | Wakes the orchestrator                                  |
| Consolidated preflight card                                                         | **Departure**                           | Replaced by the stage's cast and gate settings          |
| Live run view                                                                       | **Departure**                           | Replaced by the stage sheets                            |
| A question applies its default after 10 minutes                                     | **Departure**                           | Ordinary stage decisions, settled by the liaison or you |
| A dirty member at stage open blocks dispatch                                        | Quirky                                  | Assumed                                                 |
| A pure chain is shown, never re-decomposed automatically                            | Quirky                                  | Assumed                                                 |
| A merge conflict means re-plan, never resolve                                       | Quirky stops and wakes the orchestrator | Assumed                                                 |
| Contested or near-totally-suppressed review output blocks the lens                  | Quirky                                  | Assumed                                                 |
| NEEDS_CONTEXT is answered from the repo, otherwise escalated                        | Orchestrator                            |                                                         |
| Don't file this run's own defects as issues                                         | Orchestrator                            | Not enforced                                            |
| Slow-suite advisory over 5 minutes                                                  | Not carried                             | Assumed, dropped                                        |

The other half of the criterion is a dogfood run. A real Quirky feature ships through the updated Feature starter without the SDD skill loaded, and with no manual merges.

## Behavior & scenarios

1. **SC-1 · Happy path through the Feature starter**
   - **Given** the Feature pipeline is Brainstorm, Tech spec, Implement (Task graph), Simplify, Review, Draft PR
   - **When** the Implement stage opens and the orchestrator submits a valid graph
   - **Then** tasks dispatch up to width 4 and merge green, a checkpoint holds one dependent until it closes, and the final gate passes on CI. Review's entry gate reruns the suite because Simplify changed the tree, round 1's fix packets merge, round 2 is clean, and Draft PR opens.
   - **Data before:** **Implement stage**: 9 tasks*, 7 dependency edges*, 2 ordering edges*; width 4
   - **Walkthrough:**
     1. Quirky dispatches T1, T2, T3 and T5 (4 of 4 slots); T8 is ready and shows waiting for a slot
     2. T1 and T2 merge; merge gate 1 is green; the green commit advances; checkpoint 1 opens over T1 and T2 and holds T4's merge
     3. Checkpoint 1's lenses report 2 findings*; the orchestrator accepts 1; fix packet P1 merges; nothing T4 builds on changed, so T4 merges as-is
     4. The last task merges; the final gate dispatches pr.yml on the branch and the run is green; the stage passes
     5. Simplify changes 3 files*; Review's entry gate reruns the full suite, green
     6. Round 1: 3 lenses report 5 findings*; the orchestrator accepts 3; 2 fix packets merge
     7. Round 2 (closure): the lenses report nothing above LOW
   - **Data after:** **Implement stage**: ✓ passed, 9 of 9 merged; **Review stage**: ✓ passed in round 2; **Draft PR stage**: open

2. **SC-2 · The orchestrator widens a scope**
   - **Given** T7 changed a file outside its `scope.files`, that file is unlocked, and it hasn't changed on the green commit since T7 forked
   - **When** the orchestrator widens T7's scope to include it
   - **Then** Quirky accepts the widening, T7 redispatches with the wider scope and merges, and no card reaches you
   - **Data before:** **T7 Peer fork capability**: scope peer-tasks.ts; touched peer-tasks.ts and pipeline-registration.ts
   - **Walkthrough:**
     1. Quirky's audit finds pipeline-registration.ts outside scope; T7 stops and the orchestrator is woken
     2. The orchestrator widens T7 to include pipeline-registration.ts
     3. Quirky checks the file isn't locked and hasn't changed on green since T7 forked
     4. T7 redispatches, passes its audit and acceptance, and merges
   - **Data after:** **T7**: ✓ merged; scope peer-tasks.ts, pipeline-registration.ts; amendment recorded

3. **SC-3 · Quirky refuses a widening**
   - **Given** the file T7 needs changed on the green commit after T7 forked
   - **When** the orchestrator tries to widen T7's scope onto it
   - **Then** Quirky refuses the widening, and the orchestrator must redispatch T7 from the current green commit
   - **Data before:** **T7**: forked from green 9f02b11*; **pipeline-registration.ts**: changed on green at a41c9e2*
   - **Walkthrough:**
     1. The orchestrator requests the widening
     2. Quirky sees the file changed between 9f02b11 and a41c9e2
   - **Data after:** **T7**: ✗ widening refused; still stopped, waiting for a redispatch from a41c9e2

4. **SC-4 · A stalled stage reaches you**
   - **Given** T7 failed acceptance twice, T9 depends on T7, and nothing else is ready or running
   - **When** the scheduling pass finds nothing to dispatch
   - **Then** a stage-stalled decision reaches you on desktop and phone, offering to retry with the orchestrator's revised contract, drop T7 and its dependents, or stop the stage
   - **Screen states:**

     | Element       | Shown                                                                     |
     | ------------- | ------------------------------------------------------------------------- |
     | Banner        | "Nothing can run. T7 stopped twice and 2 tasks depend on it."             |
     | Decision card | Retry with revised contract · Drop T7 and its dependents · Stop the stage |
     | Phone         | Same card in Needs you; the task list is read-only                        |

5. **SC-5 · A checkpoint fix changes a contract a held task consumes**
   - **Given** checkpoint 1 holds T4's merge, and T4 consumes a response field from T2
   - **When** fix packet P1 changes that field, and the orchestrator supersedes T4 with a reason
   - **Then** T4's branch is discarded, and after checkpoint 1 closes, T4 redispatches from the new green commit with the revised contract
   - **Data before:** **T4 Scheduler pass**: accepted, held by checkpoint 1; **P1**: changes T2's response field
   - **Walkthrough:**
     1. P1 merges green
     2. The orchestrator supersedes T4: "consumes the field P1 renamed"
     3. Checkpoint 1 closes
     4. T4 redispatches from the new green commit
   - **Data after:** **T4**: ✓ running, attempt 1 of a fresh dispatch; contract revised

6. **SC-6 · A lens never reports**
   - **Given** round 1 is running with the Correctness, Spec and Security lenses
   - **When** the Security lens times out
   - **Then** the round is blocked until a relaunch reports, and the other lenses' findings can't close the round on their own

7. **SC-7 · An open HIGH at the cap**
   - **Given** the Review stage's cap is 5, and finding C3 (HIGH, accepted) is still open after round 5, despite the orchestrator's own attempt to break the loop
   - **When** round 5's rulings are in
   - **Then** a floor decision only you can answer offers 2 more rounds, accept with C3 open, or stop the pipeline. The liaison can't settle it.

8. **SC-8 · A Review stage after a plain Fix stage**
   - **Given** a Bug fix pipeline whose Fix stage is a standard stage, followed by a Review stage
   - **When** the Review stage opens
   - **Then** its entry gate runs, its range starts at the branch merge-base, and its criteria are the spec and the Fix stage's handoff note

9. **SC-9 · A folder member**
   - **Given** a workstream whose task T2 belongs to a folder member
   - **When** T2 dispatches
   - **Then** T2 runs in place, alone among that member's tasks, and is audited by file snapshot. The stage sheet shows the degraded banner. Tasks for git members keep running in parallel.

10. **SC-10 · Phone**
    - **Given** a Task graph or Review stage is running
    - **When** you open the workstream on your phone
    - **Then** you see the stage strip, each task's status and the findings digest read-only, and you can answer decisions. Graph edits and vetoes stay on desktop.

11. **SC-11 · An older client**
    - **Given** a client that predates these stages
    - **When** it opens a workstream with a running Task graph stage
    - **Then** it shows the new activity as milestones, and the new decisions as ordinary decisions with flat options

## Screens

Signed off at mock v1: [mock/mock.html](mock/mock.html) · inventory [mock/screens.md](mock/screens.md) · pins [mock/review.json](mock/review.json). The phone screen wasn't visited during the review.

| Screen                  | State           | Acceptance                                                                             |
| ----------------------- | --------------- | -------------------------------------------------------------------------------------- |
| Pipeline canvas         | default         | Feature starter shows Task graph and Review nodes; matches mock                        |
| Pipeline canvas         | add-menu        | Add stage menu lists Standard, Task graph, Review and the SDD preset; matches mock     |
| Task graph stage editor | tasks-tab       | Width, graph approval, implementer cast, gate commands and CI toggle; matches mock     |
| Task graph stage editor | checkpoints-tab | Checkpoints switch, max open, checkpoint lens list; matches mock                       |
| Review stage editor     | lenses-tab      | Lens list with name, skill, prompt, cast and prefix; matches mock                      |
| Review stage editor     | exit-tab        | Threshold, round cap, closure switch, fixer cast and width; matches mock               |
| Stage sheet: Task graph | default         | Shape summary, green commit, task rows with every status, checkpoint row; matches mock |
| Stage sheet: Task graph | stalled         | Banner and stage-stalled decision; matches mock                                        |
| Stage sheet: Task graph | degraded        | Folder banner and per-member mode; matches mock                                        |
| Stage sheet: Task graph | empty           | Waiting for the task graph; matches mock                                               |
| Stage sheet: Review     | default         | Round header, lens status, findings digest with veto, fix packets; matches mock        |
| Stage sheet: Review     | lens-blocked    | Blocked banner and lens relaunch count; matches mock                                   |
| Stage sheet: Review     | at-cap          | Floor decision card; matches mock                                                      |
| Stage sheet: Review     | clean           | Passed summary with advisory count; matches mock                                       |
| Phone                   | task-stage      | Status strip, read-only task list, decision card; matches mock                         |
| Phone                   | review-stage    | Status strip, read-only findings digest; matches mock                                  |

**Open questions from the mock.** Thirteen mocked elements have no existing component:

- **Task graph sheet:** the task list, the held-task and stopped-task rows, the checkpoint row, and the degraded banner
- **Review sheet:** the lens status rows, the findings digest, and the fix packets list
- **Stage editors:** the lens list, a single lens row, and the checkpoint lens list
- **Phone:** the task list and the findings digest

For each group: does it become a new component, or an extension of StageDetailSheet, StageDetailGateRounds or WorkstreamStatusSummary?

## Scope & non-goals

**In scope:**

- the Task graph stage kind, with its editor tabs and stage sheet
- the upgraded Review stage: lenses, severity, rulings, fix packets, closure rounds, entry gate and threshold
- the scoped worker, the rulings ledger, and the SDD preset
- CI gates that dispatch a workflow, checkpoints, the floor rules, and the new decision kinds
- folder and remote degradation, the phone's view-and-decide, and mixed-version behavior
- the updated Feature starter

**Non-goals:**

- changing the SDD skill
- stages that run in parallel with each other
- tasks that span repos
- editing the graph or vetoing rulings from the phone
- token or cost budgets
- marking PRs ready, or merging them
- a full suite mid-run
- the slow-suite advisory

## Decisions Locked

**Scope**

- Quirky enforces SDD's rules: it schedules, forks worktrees, holds locks, audits, merges and gates. The orchestrator decomposes the work and adjudicates findings.
- One spec covers the task stage, checkpoints and the review loop.
- Approach: a Task graph stage plus an upgraded Review stage, with an SDD preset that inserts both. The Review stage isn't coupled to the Task graph stage. (Your note: SDD should be an available node.)
- The SDD skill doesn't change, and a Task graph stage refuses to load it.

**Task source**

- The orchestrator submits a task file through a stage command, and Quirky validates it.
- Every task needs SDD's full set of fields. A cycle is rejected.
- Only pending tasks can be amended, and every change is recorded.
- The graph's shape is always shown. Requiring approval is a stage flag, off by default.

**Audit outcomes**

- On a scope violation the orchestrator has full authority, including widening scope, within the floor.
- On a worker commit or a write into the main tree, Quirky stops what's affected and wakes the orchestrator.
- A failed task is retried once automatically, then stopped. NEEDS_CONTEXT goes to the orchestrator.
- A stopped task reaches you only when it blocks the stage, the orchestrator escalates, or the stage pauses.
- The floor: no file shared between running tasks, commit only the audited tree, nothing merges onto a dirty or moved main tree, and no widening onto a file changed on green since the task forked.

**Folder, remote and multiple repos**

- Folder members run tasks one at a time, audited by file snapshot, labeled degraded.
- Remote members get a new peer capability. Older hosts run their tasks serially under the orchestrator.
- One repo per task, with a separate integration branch, green commit and gates per repo.

**Gates**

- The merge gate runs SDD's selection: build, the merged tasks' acceptance, and targeted test files.
- A gate runs on the member's host by default. A CI gate dispatches a declared workflow on the pushed branch and waits for the run.
- The full suite runs once, at the Task graph's final gate. The Review stage's entry gate reuses that result when the tree hasn't changed.
- A red gate holds the green commit, unrelated work continues, and the orchestrator is woken to file a fix.

**Lenses**

- Each Review stage declares its lenses. The Feature starter ships correctness, spec and security.
- Each lens runs as its own read-only check session, in parallel, and the round closes when all have reported.
- A lens needs a different model family only from the authors. Lenses may share one.
- A lens that doesn't report blocks the round, and relaunches come out of the stage's budget.

**Adjudication**

- The orchestrator rules on every finding with a reason. A veto from you becomes a follow-up fix.
- A ruling may set an effective severity. The exit rule reads it, and both values are shown.
- Quirky carries dismissed findings to later lenses through the workstream's rulings ledger.
- Fix packets run inside the Review stage as scoped workers, using the same rules and an implementer-family cast. They run in parallel when their files don't overlap.

**Exit**

- Severity is CRITICAL, HIGH, MEDIUM or LOW, with confidence as a separate axis.
- The clean threshold is a stage setting, default nothing accepted above LOW, with the latest gate green. Only a review round can exit.
- The cap defaults to 5. An open HIGH or CRITICAL at the cap is a floor decision. Otherwise your standing rules can settle it.
- Later rounds review the fix delta, falling back to a full review when a fix strayed or needed a re-plan.
- A finding still open in rounds r-2, r-1 and r wakes the orchestrator.

**Checkpoints**

- On by default, with one round at standard depth and at most 2 open. A stage flag turns them off.
- The Task graph stage declares its own checkpoint lenses.
- Quirky supersedes held dependents on file overlap. The orchestrator supersedes them on contract changes, with a reason.

**Width, phone and success**

- Width is a stage setting, default 4, max 8. Waiting for a slot is shown.
- The phone shows status and the findings digest and answers decisions. Graph edits and vetoes stay on desktop.
- Success means the parity table above is complete, and a real feature ships through the Feature starter without the SDD skill and without manual merges.

**UX review**

- The mock was signed off at v1 with no pins. The phone screen wasn't visited.

## Industry Insights

- **Scoping and serial merges.** Parallel agents conflict far more often across agents than within one, and semantic conflicts go unmeasured. The usual defenses are disjoint file scopes per agent, merging one branch at a time, and tests on every merge. [Daniel Vaughan on agent PR conflicts](https://codex.danielvaughan.com/2026/07/28/agent-pr-merge-conflicts-concurrent-coding-agents-codex-cli-worktree-isolation-coordination-defence/), [Augment multi-agent workspace](https://www.augmentcode.com/guides/how-to-run-a-multi-agent-coding-workspace)
- **Declared ownership.** Static file ownership is more common than runtime locks, and 3 to 5 parallel agents is the reported sweet spot, because review becomes the bottleneck. [Addy Osmani, The Code Agent Orchestra](https://addyosmani.com/blog/code-agent-orchestra/)
- **Merging back is the hard part.** Neither Codex nor Devin documents how parallel work is merged back, so an explicit integration step has to be designed. [Codex worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees), [Cognition: Devin manages Devins](https://cognition.com/blog/devin-can-now-manage-devins)
- **Multiple reviewers.** Several reviewers plus deduplication and a severity gate raise precision. GitHub blocks only on critical findings. [GitHub: more agents, fewer blind spots](https://blog.github.com/ai-and-ml/github-copilot/more-agents-fewer-blind-spots-inside-github-copilot-code-review/)
- **Fresh context.** Reviewers that share the author's context rubber-stamp or invent findings, so reviewers should run fresh and with evidence. [arXiv 2603.12123](https://arxiv.org/html/2603.12123v1), [arXiv 2602.20166](https://arxiv.org/pdf/2602.20166)
- **Converging loops.** Review loops oscillate. A cap bounds the cost, and deduplicating against everything already seen is what makes a loop converge. [fullsend issue 1294](https://github.com/fullsend-ai/agents/issues/1294), [The verifier loop that couldn't converge](https://tianpan.co/blog/2026/05/31/the-verifier-loop-that-couldnt-converge)
- **Showing inner steps.** Composite nodes that hide their inner steps are the top debugging complaint. Inner steps should be visible by default. [GitHub community discussion 21276](https://github.com/orgs/community/discussions/21276), [n8n: debugging sub-workflows](https://community.n8n.io/t/how-to-debug-subworkflows/97720)
- **Dependencies in a map.** Dependencies between items inside a mapped fan-out are the documented weak spot, which ruled out a sub-pipeline per task. [Airflow dynamic task mapping](https://airflow.apache.org/docs/apache-airflow/stable/authoring-and-scheduling/dynamic-task-mapping.html)
- **A counterpoint on fixes.** Factory and CodeRabbit fix review findings in a single owner's workspace rather than re-queuing them. This spec keeps parallel fix packets split by file scope, as SDD does. [Factory code review](https://docs.factory.com/guides/droid-exec/code-review.md), [CodeRabbit Fix with AI](https://docs.coderabbit.ai/ide/fix-with-ai)

## Deferred Ideas

- `[tech-spec]` Whether the Task graph scheduler reuses the orchestration runtime's task graph (`src/main/runtime/orchestration`, with dependencies, dispatch binding and decision gates), or keeps its own state in the workstream record.
- `[tech-spec]` Moving from one verdict per member per round to N lens verdicts per round. Today a check session's verdict advances the round (`pipeline-launch-ops.ts`), and findings carry no severity (`findingsSignature`).
- `[tech-spec]` The capability strings for the Task graph stage, the upgraded Review stage, and the remote peer task capability, plus what older clients and hosts see.
- `[tech-spec]` Where the rulings ledger lives in the workstream record, and how finding IDs stay stable across rounds and checkpoints.
- `[tech-spec]` How the scoped worker maps onto workstream members and suffixed branches. Today merging suffixed branches is only a prompt instruction.
- `[tech-spec]` How a CI gate binds a dispatched workflow run to the exact tree it tested.
- `[tech-spec]` The YAML schema and validation for the new stage kind, lens lists, gate commands and thresholds, and the new canvas editor tabs.
- Whether the plain Implement stage should also gain scoped-worker audits without a task graph.

## Glossary

- **Task graph:** the submitted tasks and edges a Task graph stage runs.
- **Dependency edge / ordering edge:** a dependency edge means the target needs the source's output. An ordering edge means the two only share a file.
- **Green commit:** the newest integration commit whose gate passed, per member. Every task forks from it.
- **Scoped worker:** a session in its own worktree with a declared file scope, audited, committed and merged under the floor rules.
- **Merge gate / final gate / entry gate:** the targeted gate after a merge pass, the Task graph's closing gate with the full suite, and the Review stage's gate before round 1.
- **Checkpoint:** a one-round review of a merged window that holds its dependents' merges.
- **Lens:** one review perspective, run as its own check session.
- **Ruling:** accept or reject, an effective severity, and a reason, for one finding.
- **Rulings ledger:** the workstream's record of findings and rulings, shared across stages.
- **Fix packet:** accepted findings grouped by the files they'd touch, run as one scoped worker.
- **Floor:** a rule the orchestrator can't waive, or a decision only you can answer.
- **Closure round:** a review round after the first, covering only the fix delta.
