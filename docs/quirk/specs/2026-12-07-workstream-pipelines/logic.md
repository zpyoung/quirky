# Workstream pipelines: the process a workstream follows

**Status:** Draft (2026-12-07)

## Status & amendments

**Amendments:** none yet.

## Conceptual model

Your work follows a few standard processes. A feature goes through brainstorm, tech spec, implementation, rounds of simplification and rounds of review, then a draft PR. A bug goes through reproduce, a failing test, fix, simplify and review, then a draft PR. Different stages often run on different agents and models.

A **pipeline** writes one of those processes down so that a [workstream](../2026-12-01-workstreams/logic.md) follows it. Quirky, not the orchestrator's prompt, holds each stage to its rules.

- **A pipeline** is a YAML file in your profile's pipelines folder (`~/quirky/pipelines/`). It has:
  - a name
  - the issue kinds it is the default for
  - a description
  - an ordered list of stages

  You edit it by hand, with an agent, or on the Settings › Pipelines canvas. All three edit the same file. Quirky ships editable Feature and Bug starters.

- **A stage** says:
  - **What** to do: a skill from the unified skill list, a prompt, or both.
  - **Who** does it: an agent with a model and effort, or a rule, with ordered fallbacks. The rules are a different family from every author, cheap tier, strong tier, or any. A stage can also continue the previous stage's session.
  - **How it ends:** a gate. A gate is one of an evidence check (built-in or your own command), your approval, a reviewer's verdict, or the orchestrator's word. It also sets how many attempts happen before it asks you.
  - **Rounds** (optional): check-then-fix pairs. Each side has its own agent, skill and prompt. There is a cap, and the rounds stop early when one changes nothing.
  - **What it reads and leaves:** inputs taken from earlier stages' outputs, declared outputs, and a handoff note template. You can require your approval of the handoff.
  - **When it can be left out:** skip conditions Quirky checks, and a required flag that means only you can skip it.
  - **Limits:** when Quirky tells the orchestrator a session is stuck, and when it interrupts the session and asks you.
- **A pipeline run** is a workstream's own copy of its pipeline, taken when the pipeline is applied. It also holds each stage's state:
  - waiting, open, in round _n_, checking its gate, waiting on you, passed, or skipped (with who skipped it and why)
  - the sessions bound to the stage and their roles: work, check or fix
  - the handoff note the stage left

Who does what:

- **The orchestrator** still runs the work inside a stage. It decides how to split the work across repos, starts helpers, merges branches and opens the draft PR.
- **Quirky** owns a stage's edges. It:
  - opens stages
  - launches each stage's sessions with the agent and skill it resolved
  - records who wrote and who reviewed
  - runs gates
  - counts rounds and attempts
  - watches for stuck sessions
  - files stage decisions
- **The [liaison](../2026-12-03-workstream-liaison/logic.md)** settles stage decisions from your standing rules, except on required stages.
- **You** approve what reaches you, on desktop or phone.

## Data flow

**Applying a pipeline.** In New workstream you pick a pipeline. It defaults from the issue kind: a bug issue preselects the pipeline set as the default for bugs. None is allowed. You can also add a pipeline to a running workstream, or switch to another, from the dashboard, and pick the stage to start at. Earlier stages show as _skipped by you_. Quirky copies the pipeline into the workstream record, so later edits to the file affect only new workstreams.

**Opening a stage.** Quirky checks the stage's skip conditions. If one is met, the stage is skipped with that reason. Otherwise Quirky opens it and wakes the orchestrator with the stage's instructions, its inputs and the previous handoff note.

**Launching.** The orchestrator asks Quirky to launch the stage's work, check or fix session in a member. Quirky:

1. Resolves the cast against your enabled agents. An agent that can't load the stage's skill counts as unavailable.
2. Tries the fallbacks in order. If none fits, it files a decision for you.
3. Starts a native-chat worker with the skill, the prompt, the inputs and the handoff note. The unified skill list delivers the skill to whichever engine runs the session.

Every worker started in the workstream counts as an author of the code in its member, except a check session, which counts as a reviewer.

**Rounds.** On a rounds stage:

- A check session reports findings, then Quirky lets the fix side start.
- The rounds end when the gate passes, or when a round changes no files or reports the same findings again.
- At the cap with the gate unmet, Quirky files a decision: more rounds, accept, or stop.

**Advancing.** The agent that finished writes the handoff note and the declared outputs. The orchestrator then asks to advance. Quirky checks that the outputs exist, then runs the gate:

- **An evidence check** runs in every member with changes, on that member's host. "Fails at base, passes now" runs the test at the commit the stage started from, where it must fail, and at the stage's latest commit, where it must pass.
- **A reviewer verdict** is accepted only from a check session that isn't an author.
- **An approval** becomes a decision.
- **A failed gate** returns its reason to the orchestrator. After the stage's attempts are used up, it becomes a decision for you.

When the gate passes, and you have approved the handoff if the stage asks for that, the next stage opens. After the last stage the pipeline is complete.

**What the orchestrator hears.** The orchestrator never polls. Quirky wakes it on every pipeline event, using the workstream wakes it already gets for workers and todos. Each event is one line with the stage, round and decision ids, never a transcript, and the orchestrator reads detail on demand. Repeat wakes for the same stage and round collapse into one.

| Event                                                                        | Carries                                                                                 |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Pipeline applied or switched                                                 | which pipeline, the start stage, the stages marked skipped                              |
| Stage opened                                                                 | stage, its instructions, inputs and the previous handoff note to read                   |
| Stage skipped                                                                | stage, and why: a condition, a rule the liaison applied, or you                         |
| Session launched / couldn't launch                                           | stage, role, the agent chosen and why; or that no agent fit and a decision was filed    |
| Round finished                                                               | stage, round _n_ of max, findings count, whether the fix side may start                 |
| Rounds ended                                                                 | stage, and why: gate passed, cap reached, or no progress                                |
| Gate passed / gate failed                                                    | stage, the result per member, attempt _n_ of N, the failure output to read              |
| Stage decision settled                                                       | the decision (approval, cap, skip, cast, stuck session) and its answer, and who gave it |
| Session idle / no progress / over budget / ended early / question unanswered | stage, role, session, how long, what Quirky saw                                         |
| Pipeline complete                                                            | the last stage, and that its gate passed                                                |

The liaison, when on, gets the same events. It reports milestones to you, such as a stage passing or the pipeline completing, and settles stage decisions from your rules. With the liaison off, stage decisions reach you as escalation cards, as other decisions do today.

**When a stage session gets stuck.** Quirky watches every stage session through the signals it already has:

- worker wakes for questions, permission prompts and exits
- hook states
- heartbeats
- the member's file changes

The orchestrator always hears first and can answer, nudge, or stop and relaunch. A relaunch starts a fresh session with the same inputs and handoff note, and it counts toward the stage's attempts.

| Case                      | How Quirky sees it                                                                                                     | What happens                                                                                                                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stuck asking              | a question or permission prompt is open                                                                                | The orchestrator answers or escalates. Unanswered after 5 minutes, it becomes a decision, which the liaison may settle from your rules unless it's on the floor.                                                                                   |
| Stalled                   | the turn ended without the stage finishing, or no activity for the idle limit while marked working                     | _session idle_ event. The orchestrator nudges or relaunches.                                                                                                                                                                                       |
| Spinning                  | past the soft limit, or no file change for the no-progress window while working, or the same failing command repeating | _over budget_ or _no progress_ event at the soft limit. At the hard limit Quirky interrupts the turn the way Esc does, without closing the session or discarding work, and files a decision: continue, relaunch fresh, skip, or stop the pipeline. |
| Crashed                   | the session exited before the stage finished                                                                           | _session ended early_ event. The orchestrator relaunches, using an attempt.                                                                                                                                                                        |
| Orchestrator not reacting | a stage event unacknowledged for 10 minutes                                                                            | Quirky re-wakes it once. Still unacknowledged, the dashboard shows _waiting on the orchestrator_ and you're notified. The existing orchestrator restart path still applies.                                                                        |

Limits are set per stage, on the stage popover's Limits tab and in the YAML. The defaults:

- soft limit: 30 minutes
- hard limit: 60 minutes
- idle after: 10 minutes
- no progress after: 20 minutes without a file change
- relaunches: 2

**Remote, phone and older clients.** Stage state lives in the workstream record on the workstream's host. Remote clients and the phone read it through the workstream calls they already use. The phone shows the current stage and what it waits on in its status strip, answers stage decisions, and reads handoff notes. A client that predates pipelines shows the workstream as it does today, and its stage decisions appear as ordinary decisions or escalation cards.

## Key decisions & rationale

- **Quirky holds a stage's edges; the orchestrator holds its middle.** An orchestrator that runs and judges its own checks is the weak point measured in gated agent workflows (see Industry Insights). Two alternatives were rejected:
  - A separate Quirky-run stage scheduler would compete with the orchestrator for worker slots, and nothing arbitrates between them.
  - Heimdall's objective engine binds one workspace on one host and hard-codes its roles.
- **Quirky launches stage sessions.** It's the only way the cast, the different-family rule and the reviewer's independence are enforced rather than requested. It's also how Quirky knows who wrote what. Workers already go through Quirky, and the orchestrator's own edits are limited to the workstream folder.
- **A reviewer verdict counts only from a check session that isn't an author.** Same-family judges favor their own output, and the orchestrator can't vouch for itself.
- **Pipelines are YAML in your profile, and the form edits the same file.** Workstreams span repos, so a pipeline can't belong to one repo. A file lets you or an agent edit it, and the canvas makes every option reachable without learning the format.
- **Each workstream keeps its own copy.** Editing the file can't change a stage under a running orchestrator. Changing course is an explicit switch with a start stage.
- **Four gate kinds, chosen per stage.** Each fits a different kind of stage:
  - evidence, where Quirky can check a fact
  - your approval, where it's a judgment call
  - a reviewer, where it's about quality
  - the orchestrator's word, only for low-stakes stages

  The failing-test-first check runs at both ends of the stage, because a test can pass for the wrong reason.

- **Stage decisions go through the existing decision ledger.** That brings batching, phone answers, precedent and the liaison for free. Standing rules can settle approvals, caps and skips, except on stages marked required.
- **Rounds are check-then-fix pairs with a cap (default 3) and a no-progress stop.** Feedback loops level off around three rounds, and self-review without an outside signal can make things worse.
- **Skips are explicit and recorded.** Ceremony on small work is the main complaint about spec-driven tools. Skip conditions in the pipeline, and rules for skip requests, keep small fixes light without hiding what was skipped.
- **A handoff is declared outputs plus a short note, never a transcript.** Context lost or inflated across handoffs is the main source of drift between agents.
- **Stage sessions are native chats**, so the unified skill list delivers a stage's skill to any engine.
- **The orchestrator hears first when something is stuck, and Quirky backstops it.** Per-stage limits mean a confused orchestrator can't leave a worker spinning or waiting indefinitely. Interrupting never discards work.
- **Folder workspaces and older clients degrade gracefully.** A git-only gate becomes your approval in a folder member. An older client shows the workstream as it does today.

## Behavior & scenarios

Examples use made-up repo, issue, branch and agent-model names, because the repo is public. The **Bug fix** pipeline in these examples has five stages:

| Stage     | Gate                      | Notes                                                                  |
| --------- | ------------------------- | ---------------------------------------------------------------------- |
| Reproduce | fails at base, passes now | required                                                               |
| Fix       | tests pass                |                                                                        |
| Simplify  | orchestrator's word       | up to 2 rounds; skip if the diff is under 20 lines                     |
| Review    | reviewer verdict          | up to 3 rounds; check by a different family from the authors; required |
| Draft PR  | draft PR open             |                                                                        |

### Running a pipeline

1. **SC-1 Start a bug workstream from an issue**
   - **Given** a bug issue QRK-91 and a Bug fix pipeline that is the default for bugs
   - **When** you start a workstream from QRK-91
   - **Then** New workstream preselects Bug fix; the workstream is created with its own copy; Reproduce opens; the orchestrator wakes with Reproduce's instructions and inputs
   - **Data before:** **Issue QRK-91**: bug, "Pasting into the terminal drops the last line"; **Pipelines**: Bug fix (default for bug), Feature (default for task)
   - **Walkthrough:**
     1. You choose Start work on QRK-91; the dialog shows Pipeline: Bug fix
     2. You choose Create workstream
     3. Quirky copies Bug fix into the workstream and checks Reproduce's skip conditions (none)
     4. Quirky opens Reproduce and wakes the orchestrator with _stage opened_
   - **Data after:** **Workstream "QRK-91 terminal paste"**: ✓ pipeline Bug fix (own copy); ✓ Reproduce open, attempt 0 of 3; Fix, Simplify, Review, Draft PR waiting

2. **SC-2 The failing test doesn't fail**
   - **Given** Reproduce is open and its gate is "fails at base, passes now"
   - **When** the orchestrator asks to advance and the test passes at the stage's start commit
   - **Then** ✗ the gate fails; the orchestrator gets _gate failed_ with the test output; Reproduce stays open; after the third failed attempt a decision reaches you: keep trying, skip, or stop
   - **Data before:** **Reproduce**: open, attempt 0 of 3; **Test** paste-guard.test.ts*
   - **Walkthrough:**
     1. The orchestrator asks to advance Reproduce
     2. Quirky runs the test at the start commit: it passes
     3. Quirky records attempt 1 of 3 and wakes the orchestrator with _gate failed_ and the output
     4. Two more attempts fail the same way
     5. Quirky files a decision for you
   - **Data after:** **Reproduce**: ✗ attempt 3 of 3, gate unmet; **Decision**: ✓ "Reproduce couldn't show the bug in 3 attempts: keep trying, skip, or stop?" waiting on you

3. **SC-3 Review rounds pass**
   - **Given** Claude sessions wrote the fix, and Review's check rule is "different family from every author"
   - **When** Review opens
   - **Then** Codex runs the check; round 1 finds issues; the Claude fix session continues and fixes them; round 2 records PASS; Draft PR opens with Review's handoff note
   - **Data before:** **Authors**: fix-1 (Claude), simplify-fix-1 (Claude); **Enabled agents**: Claude, Codex
   - **Walkthrough:**
     1. The orchestrator launches Review's check; Quirky resolves "different family" to Codex and records review-check-1 as a reviewer
     2. review-check-1 reports 3 findings; Quirky wakes the orchestrator with _round finished, 1 of 3_
     3. The orchestrator launches the fix side; Quirky continues fix-1's session
     4. fix-1 fixes 2 and rejects 1 with a reason
     5. Round 2: review-check-2 (Codex) records PASS
     6. The fix agent writes the handoff note; the orchestrator asks to advance; the gate passes
   - **Data after:** **Review**: ✓ passed, 2 rounds, verdict PASS from review-check-2; **Draft PR**: ✓ open; **Handoff note**: ✓ "2 fixed, 1 rejected: paste guard is per tab by design"*

4. **SC-4 Review hits its cap**
   - **Given** your standing rule "accept if only low findings remain"
   - **When** Review's round 3 ends with one low finding open
   - **Then** a cap decision is filed; the liaison settles it as accept, citing your rule; it shows as settled-for-you with Reopen; Draft PR opens; ✗ no notification is sent
   - **Data before:** **Review**: round 3 of 3; **Rule**: "Accept if only low findings remain"
   - **Walkthrough:**
     1. review-check-3 reports 1 low finding; the gate is unmet at the cap
     2. Quirky files the cap decision
     3. The liaison settles it as accept, citing the rule; Quirky checks the rule exists and Review isn't on the floor
   - **Data after:** **Decision "Review hit 3 rounds"**: ✓ settled by the liaison, accept, rule cited; **Review**: ✓ passed with 1 low finding noted in its handoff

5. **SC-5 An author tries to record a verdict**
   - **Given** fix-1 is an author in this workstream
   - **When** fix-1 calls the verdict command for Review
   - **Then** ✗ Quirky refuses it, because fix-1 is an author; the gate stays unmet; the refusal is in the workstream activity
   - **Data before:** **Review**: round 2, checking
   - **Walkthrough:**
     1. fix-1 records PASS
     2. Quirky checks its role: author
   - **Data after:** **Review**: ✗ verdict refused, still checking; **Activity**: ✓ "Verdict from fix-1 refused: session is an author"

6. **SC-6 A small fix skips Simplify**
   - **Given** Simplify's condition "diff under 20 lines" and a 12-line fix
   - **When** Fix passes
   - **Then** Simplify shows _skipped: diff under 20 lines (pipeline condition)_; Review opens; the orchestrator gets _stage skipped_, then _stage opened_
   - **Data before:** **Diff**: 12 lines*; **Simplify**: waiting
   - **Data after:** **Simplify**: ✓ skipped by condition; **Review**: ✓ open

7. **SC-7 A required stage can't be skipped by a rule**
   - **Given** Review is required, and you have a rule "skip review for docs-only changes"
   - **When** the orchestrator asks to skip Review on a docs-only change
   - **Then** the request reaches you as a decision; ✗ the liaison can't settle it from the rule
   - **Data before:** **Review**: required, open
   - **Data after:** **Decision "Skip Review?"**: ✓ waiting on you, marked "Required stage"

8. **SC-8 Approve a tech spec from your phone**
   - **Given** a Feature workstream whose Tech spec stage has an approval gate and a handoff that needs approval
   - **When** the tech spec is written and reviewed
   - **Then** one decision reaches your phone; approving it passes the gate and the handoff, and Implement opens; the decision clears on every device
   - **Data before:** **Tech spec**: reviewer verdict PASS, waiting on your approval
   - **Walkthrough:**
     1. Quirky files "Approve the tech spec and start Implement?"
     2. Your phone notifies you; the status strip shows Tech spec, your approval
     3. You approve
   - **Data after:** **Tech spec**: ✓ passed, approved by you; **Implement**: ✓ open

9. **SC-9 Brainstorm with you**
   - **Given** a Feature workstream whose Brainstorm stage uses the brainstorming skill and the gate "logic.md exists + your approval"
   - **When** Brainstorm opens
   - **Then** a brainstorming session starts in the workstream folder; the dashboard shows _waiting for you in the session_ with Open brainstorm session; the gate passes when logic.md exists and you approve it
   - **Screen states:**

     | Element       | Shown                                                          |
     | ------------- | -------------------------------------------------------------- |
     | Status strip  | ✓ "Stage 1 of 6 · Brainstorm · waiting for you in the session" |
     | Current stage | ✓ Open brainstorm session button                               |
     | Gate badge    | ✓ "logic.md exists + your approval"                            |

10. **SC-10 A gate across several repos**
    - **Given** a workstream with members api and web, both changed in Fix
    - **When** the orchestrator asks to advance Fix
    - **Then** the test runs in api and in web on their own hosts; web fails, so ✗ the gate fails with web's output; Fix stays open; both must pass
    - **Data before:** **Fix**: open; **Members**: api (local), web (devbox*)
    - **Data after:** **Fix gate**: ✓ api passed; ✗ web failed, attempt 1 of 3

11. **SC-11 A folder member**
    - **Given** a workstream whose member notes/ is a plain folder, and a Draft PR gate
    - **When** Draft PR's gate is checked
    - **Then** the gate shows _doesn't apply here_ for notes/ and becomes an approval decision, which your standing rules can settle
    - **Data after:** **Decision "Mark Draft PR done for notes/?"**: ✓ waiting on you

### Changing pipelines, casting, stuck sessions, compatibility

12. **SC-12 No agent fits**
    - **Given** Review's check rule is "different family from every author", the authors are all Claude, and Codex is disabled
    - **When** the orchestrator launches Review's check
    - **Then** ✗ no listed agent satisfies the rule; a decision asks you to pick an agent or relax the rule; the orchestrator gets _couldn't launch_
    - **Data before:** **Enabled agents**: Claude only; **Fallbacks**: none
    - **Data after:** **Decision "No agent fits Review's check"**: ✓ waiting on you, options: pick an agent, allow Claude this time

13. **SC-13 Put a pipeline on a running workstream**
    - **Given** a running workstream with no pipeline
    - **When** you choose Change pipeline, pick Feature and start at Implement
    - **Then** Brainstorm and Tech spec show _skipped by you_; Implement opens; the orchestrator gets _pipeline applied_
    - **Data before:** **Workstream "QRK-120 worktree badges"**: no pipeline
    - **Data after:** **Workstream**: ✓ pipeline Feature (own copy); ✓ Brainstorm, Tech spec skipped by you; ✓ Implement open

14. **SC-14 Edit a pipeline while workstreams run**
    - **Given** QRK-91 is running Bug fix with Review capped at 3
    - **When** you change Review's cap to 2 in Settings
    - **Then** QRK-91 keeps 3; workstreams created from now on get 2
    - **Data after:** **bug-fix.yaml**: ✓ Review cap 2; **QRK-91**: ✓ Review cap 3 (its copy)

15. **SC-15 An invalid pipeline**
    - **Given** bug-fix.yaml sets Reproduce's attempts to 0
    - **When** you open Settings › Pipelines or New workstream
    - **Then** Settings shows the error on the pipeline tab, the Reproduce stage, the Gate tab and the field; ✗ Bug fix can't be picked for new workstreams; running workstreams are unaffected
    - **Screen states:**

      | Element | Shown                                                                                    |
      | ------- | ---------------------------------------------------------------------------------------- |
      | Banner  | ✓ "bug-fix.yaml has 1 error. Stage 1 · Reproduce · gate: attempts must be 1–10 (got 0)." |
      | Canvas  | ✓ Reproduce outlined in red with "1 error"                                               |
      | Popover | ✓ Gate tab with an error dot; attempts field marked "Must be 1–10"                       |
      | Save    | ✗ disabled                                                                               |

16. **SC-16 A question nobody answers**
    - **Given** a Fix session asks whether to update a snapshot
    - **When** the orchestrator hasn't answered or escalated after 5 minutes
    - **Then** the question becomes a decision marked with its stage and session; the orchestrator gets _question unanswered_; answering it anywhere reaches the session
    - **Data after:** **Decision "fix-1 asks: update the paste snapshot?"**: ✓ waiting on you, stage Fix

17. **SC-17 A spinning session**
    - **Given** Implement's limits are soft 30 minutes, hard 60 minutes, no progress after 20 minutes
    - **When** an implement session runs 30 minutes, the last 20 with no file change
    - **Then** the orchestrator gets _no progress_ and nudges it; at 60 minutes Quirky interrupts the turn without closing the session and files a decision: continue, relaunch fresh, skip, or stop the pipeline
    - **Walkthrough:**
      1. 30 min: Quirky wakes the orchestrator with _no progress, 20 min without a file change_
      2. The orchestrator sends the session a nudge
      3. 60 min: Quirky interrupts the turn and files the decision
    - **Data after:** **Session implement-1**: ✓ interrupted, still open, work kept; **Decision**: ✓ waiting on you

18. **SC-18 A session crashes**
    - **Given** a Review check session with 2 relaunches allowed
    - **When** the session exits mid-review
    - **Then** the orchestrator gets _session ended early_ and relaunches it with the same inputs; that uses 1 of 2 relaunches
    - **Data after:** **Review**: ✓ review-check-2 running; relaunches 1 of 2

19. **SC-19 The orchestrator doesn't react**
    - **Given** a _gate failed_ event for Fix
    - **When** the orchestrator hasn't acknowledged it after 10 minutes
    - **Then** Quirky wakes it once more; after another 10 minutes the dashboard shows _waiting on the orchestrator_ and you're notified

20. **SC-20 An older client**
    - **Given** a phone build from before pipelines, paired with a desktop running QRK-91
    - **When** you open the workstream on the phone
    - **Then** it shows today's dashboard with no stage strip; stage decisions appear as ordinary decisions it can answer; nothing errors

## Screens

The signed-off mock (v6) is [`mock/mock.html`](mock/mock.html), with the inventory in [`mock/screens.md`](mock/screens.md) and the review history in [`mock/review.json`](mock/review.json). It shows layout and flow; the Settings page uses Quirky's graphite tokens and the other screens a neutral style. The build uses the app's own components and tokens and never lifts mock code.

Acceptance:

- [ ] New workstream, from a bug issue: matches mock (Pipeline select preselected from the issue kind; stage preview line)
- [ ] New workstream, no pipeline: matches mock
- [ ] Dashboard, running: matches mock (status strip with stage and round; pipeline card with stages and gate badges; current stage with gate, who's running it and the handoff link)
- [ ] Dashboard, needs you: matches mock (stage approval decision in Decisions)
- [ ] Dashboard, interactive stage: matches mock (Open brainstorm session)
- [ ] Dashboard, gate failed: matches mock (reason, attempt _n_ of 3)
- [ ] Dashboard, folder workspace: matches mock (_doesn't apply here_, approval instead)
- [ ] Dashboard, done: matches mock (skipped stage shows its reason)
- [ ] Dashboard, session stuck: not mocked; follows the gate-failed treatment (what's wrong, for how long, what the orchestrator did)
- [ ] Dashboard, waiting on the orchestrator: not mocked; follows the gate-failed treatment
- [ ] Stage sheet, review: matches mock (gate results per repo, rounds with their agents, who and why, handoff note, Skip)
- [ ] Stage sheet, capped: matches mock (cap decision)
- [ ] Change pipeline: matches mock (pipeline select; Start at dropdown; note listing the stages that will be skipped)
- [ ] Settings › Pipelines, form: matches mock (pipeline tabs; name, file, default issue kinds, description; canvas with stage panels, check and fix nodes, gate diamonds, Yes and No exits, skip arcs; stage popover docked right with tabs)
- [ ] Settings › Pipelines, stage popover Limits tab: not mocked; follows the popover's tab pattern (soft and hard limit, idle, no-progress window, relaunches)
- [ ] Settings › Pipelines, YAML: matches mock
- [ ] Settings › Pipelines, invalid: matches mock (banner; stage outlined; Gate tab error dot; field error; Save disabled)
- [ ] Settings › Pipelines, new pipeline: matches mock (start from Feature, Bug or blank)
- [ ] Quirky Mobile dashboard: matches mock (stage in the status strip; stage decision card; handoff note link)

Open questions from the inventory's gaps (mocked elements with no existing component):

- Stage preview line in New workstream: new inline text, or a Badge row?
- Dashboard pipeline card: stage list, current stage summary, who's running it, handoff link. These are new; is it one new card, or an extension of the Progress card?
- Stage sheet: gate results per repo, rounds list, who and why, handoff note. Is this a new Sheet, or an extension of DecisionDetailSheet's layout?
- Change pipeline: the skipped-stages note is new; does Start at reuse Select?
- Settings canvas: new. Its stage panels, nodes, gate diamonds and edges follow the q-flow visual language, but the editing canvas is a new component.
- Settings popover fields with no component yet: the cast list with fallbacks, the rounds check and fix sides, the input chips, skip conditions, validation banner and the new-pipeline starter cards.
- Mobile handoff note link: new.

## Scope & non-goals

**In scope:**

- Pipeline YAML files in your profile, with editable Feature and Bug starters
- Settings › Pipelines: the canvas editor with the docked stage popover and every option (including Limits), the YAML view, validation, and new pipeline
- Picking a pipeline in New workstream, defaulted from the issue kind; adding or switching a pipeline on a running workstream with a start stage
- Stage state in the workstream record
- Stage launches with cast resolution, fallbacks, skill delivery, and author and reviewer tracking
- Gates of all four kinds, attempts, rounds, skip conditions, required stages, handoff notes and handoff approval
- Stage decisions in the decision ledger: approvals, caps, skips, cast, stuck sessions, unanswered questions
- Pipeline events to the orchestrator and the liaison
- Stuck-session handling and per-stage limits
- The dashboard pipeline card, stage sheet and Change pipeline dialog
- The phone: the stage in the status strip, stage decisions, readable handoff notes
- The commands the orchestrator and stage sessions use: show the stage, launch, ask to advance, request a skip, record a verdict, write a handoff
- Folder workspaces, remote members, and older clients

**Non-goals:**

- Stages after the draft PR: bot feedback, human review, failing checks
- Stages that run in parallel; a separate pipeline per repo inside one workstream
- Pipelines shared through a repo or with a team
- Editing pipelines on the phone
- Token or cost budgets per stage (time limits only)
- Merging PRs or marking them ready
- Running pipelines through Heimdall

## Decisions Locked

**Scope**

- This spec covers defining, applying, tracking and gating stages up to the draft PR. Post-PR bot and human review get their own spec.
- Gray areas clarified: definition and selection, stage gates, harness and model per stage, rounds and skips. Customizable handoffs were added during the session.

**Definition and selection**

- A pipeline is a YAML file, edited in a Settings screen too
- Pipelines live in your Quirky profile, as one library
- The YAML file is the source of truth: Settings reads and writes it, hand edits show there, and an invalid file shows an error
- A stage names a skill, a prompt, or both
- Quirky ships editable, prompt-based Feature and Bug starters
- A pipeline is picked in New workstream, defaulted from the issue kind; None is allowed
- A workstream keeps a copy taken at start; you can switch explicitly, and done stages stay done
- You can put a pipeline on a running workstream and choose the stage it starts at; earlier stages are marked skipped by you

**Stage gates**

- Each stage names its gate: a Quirky evidence check, your approval, a reviewer verdict, or the orchestrator's word
- Evidence gates are built-in checks or any shell command
- Approvals are ledger decisions the liaison may settle from your standing rules
- A failed gate goes back to the orchestrator with its reason; after a set number of attempts (default 3) it asks you: keep trying, skip, or stop
- Stages run in order; the next opens when the gate passes or the stage is skipped
- Only the reviewer session records a verdict, and it can't be an author
- One pipeline per workstream; evidence gates run in every member with changes, and all must pass
- Git-only gates don't apply to folder members; that stage asks for your approval instead

**Harness and model**

- A stage names a specific agent, model and effort, or a rule (different family from the authors, cheap tier, strong tier, any), resolved when the stage starts
- An unavailable agent falls back to the next listed agent that satisfies the rule, then to a decision for you
- A stage with no agent named uses the workstream's default worker agent
- Interactive stages run in a worker session you open from the dashboard; its output is the stage's evidence
- Stage workers run as native chats, and the unified skill list hands the stage's skill to the engine (a pick-to-use pointer on engines with no channel); an agent that can't load the skill counts as unavailable
- Each stage starts a fresh session; a stage marked continue reuses the previous session when it's the same agent
- Every session that changed code in the workstream counts as an author

**Handoffs**

- By default the next stage gets the previous stage's declared outputs, a short handoff note and the workstream docs, never a transcript
- A stage can list its inputs from earlier stages and give the note a template
- The agent that finished the stage writes the note before asking to advance
- Notes show on the dashboard; a stage can make its handoff an approval

**Rounds and skips**

- A round is a check-then-fix pair, and each side has its own agent
- Rounds stop at the first of: the gate passes, the cap (3 unless set), or no progress
- A capped stage becomes a decision for you (more rounds, accept, stop), which rules can settle
- Skips come from skip conditions Quirky checks, or from skip requests filed as decisions; only you can skip a required stage

**Orchestrator events and stuck sessions**

- Every pipeline event wakes the orchestrator, and the liaison when it's on, through the existing workstream wakes. Each is one line with ids, and repeats collapse per stage and round.
- At the hard limit Quirky interrupts the turn like Esc, without discarding work, and files a decision; the soft limit only notifies the orchestrator
- Limits are per stage, on a Limits tab and in the YAML. Defaults: soft 30 minutes, hard 60 minutes, idle 10 minutes, no progress 20 minutes, 2 relaunches.
- A stage question goes to the orchestrator first; if it's unanswered after 5 minutes it becomes a decision

**Essentials**

- Success means:
  - a real bug goes from issue to draft PR on the Bug pipeline with every gate honored
  - you're interrupted only at approvals and capped stages
  - the dashboard always shows the stage, its gate and what it waits on
  - changing your process is a YAML edit, not a Quirky change
- The phone shows the current stage and gate in the status strip, answers stage decisions, and reads handoff notes

**Approach**

- The orchestrator drives; Quirky owns stage state, gates and stage launches (cast resolution, skill delivery, author and reviewer binding)

**UX review**

- Signed off at mock v6. Review history:
  - Start at became a dropdown
  - the stage list became horizontal, then a canvas in the q-flow style
  - node settings moved into a wider docked popover over a taller canvas
  - the list view was removed

## Industry Insights

- **An orchestrator judging its own checks is the weak point.** In a gated spec workflow study (9 features, 581 tasks), the authors named the orchestrator that "runs and judges its own checks" as the weak link. ([arXiv 2611.05094](https://arxiv.org/abs/2611.05094))
- **Same-family judges favor their own output.** Every judge family favored its own candidates by 3.4–8.4 points, and a residual remained after controls. ([arXiv 2609.17857](https://arxiv.org/abs/2609.17857))
- **Failing-test-first is a proven filter, with a caveat.** Generated reproduction tests roughly double the precision of filtering fixes. ([SWT-bench](https://arxiv.org/abs/2406.12952); [Otter](https://arxiv.org/html/2502.05368v2)) A test failing doesn't prove it fails for the reported reason. ([survey](https://arxiv.org/pdf/2512.22256))
- **Feedback loops level off.** Gains shrink each round and saturate around three loops. Self-feedback without an outside signal can degrade output. ([Self-Refine](https://arxiv.org/pdf/2303.17651v2); [arXiv 2510.06426](https://arxiv.org/pdf/2510.06426)) A cap of 3 for code review is an inference, not a measured result.
- **Agents claim "done" without verifying.** One developer's audit found about two thirds of completion claims had no passing test run after the last edit. That figure comes from a single author. ([dev.to](https://dev.to/raimondasl/69-of-my-coding-agents-done-claims-werent-here-is-the-gate-i-put-in-front-of-them-lho))
- **Self-grading agents praise their own work.** A separate, skeptical evaluator is easier to tune. ([Anthropic, harness design](https://www.anthropic.com/research/harness-design-long-running-apps))
- **Ceremony is the top complaint about spec-driven tools.** Reported cases include a small bug becoming 4 user stories and 16 acceptance criteria, the "waterfall strikes back" critique, and specs drifting once hotfixes go straight to code. ([Fowler and Böckeler](https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html); [Marmelab](https://marmelab.com/blog/2025/11/12/spec-driven-development-waterfall-strikes-back.html); [HN](https://news.ycombinator.com/item?id=45610996))
- **Workflow engines bound loops by count and pause on approvals.** Archon uses YAML DAGs with per-node provider and model, `loop` with `until_bash` and `max_iterations`, and approval `wait` nodes. ([Archon](https://archon.diy/reference/workflow-language/)) Claude Code overrides a Stop hook after 8 consecutive blocks. ([hooks](https://code.claude.com/docs/en/hooks-guide))
- **Cross-provider review gates can run away.** codex-plugin-cc's review gate "can create a long-running Claude/Codex loop and may drain usage limits quickly." ([codex-plugin-cc](https://github.com/openai/codex-plugin-cc))
- **Wake, don't poll; keep worker returns compact.** These come from the workstreams spec's own research. ([workstreams](../2026-12-01-workstreams/logic.md#industry-insights))

The exploration behind this spec (prior art, the nine directions it weighed, and the challenge notes) is a local, untracked note: `docs/quirk/explorations/2026-12-05-workstream-pipelines.md`.

## Deferred Ideas

- Post-PR stages as event-driven reactions: bot comment triage, failing checks, and human review routed to the liaison. This is the next spec.
- Pipelines provided by a repo, alongside your profile library
- Inferring your real pipeline from past workstreams and showing drift from the declared one
- Token or cost budgets per stage
- Stages that run in parallel
- `[tech-spec]` Where the pipeline run lives in the workstream record, and its capability string for mixed versions
- `[tech-spec]` The new workstream signal kinds for pipeline events, and the dedupe key (stage and round)
- `[tech-spec]` The CLI verbs for stage show, launch, advance, skip request, verdict and handoff, and how caller identity binds a session to its stage role
- `[tech-spec]` How a gate command runs on a member that lives on another Quirky host (no peer call exists today)
- `[tech-spec]` How no-progress is detected (file-change snapshots, repeated failing command output), reusing the Loops no-progress guard where it fits
- `[tech-spec]` How "the same findings again" is compared between rounds
- `[tech-spec]` How decisions gain stage kinds and settle back into stage state in one transaction
- `[tech-spec]` YAML schema, validation messages, and round-tripping the canvas edits without losing comments or ordering

## Glossary

- **Pipeline:** a named, ordered set of stages, kept as a YAML file in your profile.
- **Pipeline run:** a workstream's own copy of a pipeline, plus the state of each stage.
- **Stage:** one step of a pipeline: what to do, who does it, and its gate. Optionally it also has rounds, inputs and outputs, a handoff, skip conditions and limits.
- **Cast:** who runs a stage, or one side of a round. Either an agent with a model and effort, or a rule, plus ordered fallbacks.
- **Gate:** what must be true for a stage to pass: an evidence check, your approval, a reviewer's verdict, or the orchestrator's word.
- **Attempt:** one try at passing a gate. A relaunch counts as an attempt too.
- **Round:** one check-then-fix pair in a rounds stage.
- **Author:** any worker started in the workstream except a check session.
- **Reviewer:** a check session. Its verdict counts only if it isn't an author.
- **Handoff note:** the short note the agent that finished a stage writes for the next stage.
- **Skip condition:** a check Quirky runs when a stage opens. If it's met, the stage is skipped.
- **Required stage:** a stage only you can skip.
- **Stage decision:** a decision in the workstream's ledger about a stage: an approval, a cap, a skip, a cast, a stuck session, or an unanswered question.
- **Soft and hard limit:** the soft limit is when Quirky tells the orchestrator a session is running long. The hard limit is when Quirky interrupts the turn and asks you.
