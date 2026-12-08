# Workstream pipelines: the process a workstream follows

**Status:** Draft (2026-12-07) · Tech spec: authored (user-requested; crosses main, preload, renderer, shared, CLI and mobile)

## Status & amendments

**Amendments** (2026-12-07, from the tech spec review):

- A reviewer gate whose check session runs on a remote member degrades to your approval, carrying the check's verdict summary, because a remote session can't prove its identity to the workstream's host.
- On a required stage, the floor also covers decisions that would pass it some other way: an approval standing in for a gate that can't run, relaxing the cast rule, and running without the stage's skill.
- A session waiting on a permission prompt counts as mid-turn. If a session starts work or the member's commit or files change while a check runs, the result is discarded as a check error. Tracked files a check modifies are restored afterwards.
- After 3 check errors in a row on a stage, Quirky files a decision (retry, skip, stop). Test output Quirky can't read as a test failure is a check error unless the stage declares a failure pattern for its runner (a new Gate tab field).
- At a stage's last round, the cap decision is filed as soon as the check reports, before any fix session, and a round that repeats the previous findings ends rounds at once. A remote check's result is relayed by the orchestrator; it drives rounds but never passes a reviewer gate.
- Reopening a stage decision applies your corrected answer. Later stages roll back only when the new answer differs from the old one.
- The reproduction test is declared with the stage's handoff and locked by Reproduce's gate, so it counts as declared for cross-host checks. A command passed with an advance request never runs.
- If Quirky restarts during a gate check, that check counts as a check error. Session timers restart from zero after a restart.

## Conceptual model

Your work follows a few standard processes. A feature goes through brainstorm, tech spec, implementation, rounds of simplification and rounds of review, then a draft PR. A bug goes through reproduce, a failing test, fix, simplify and review, then a draft PR. Different stages often run on different agents and models.

A **pipeline** writes one of those processes down so that a [workstream](../2026-12-01-workstreams/logic.md) follows it. Quirky, not the orchestrator's prompt, holds each stage to its rules.

- **A pipeline** is a YAML file in your profile's pipelines folder (`<workspace-root>/pipelines/`, derived from the workspace directory setting so isolated profiles stay isolated; defaults to `~/quirky/pipelines/`). It has:
  - a name
  - the issue kinds it is the default for (unique per kind across your library)
  - a description
  - an ordered list of stages

  You edit it by hand, with an agent, or on the Settings › Pipelines canvas. All three edit the same file. Quirky ships editable Feature and Bug starters.

- **A stage** says:
  - **What** to do: a skill from the unified skill list, a prompt, or both. A stage can also be marked **interactive** when you work directly in the session (such as Brainstorm).
  - **Who** does it: an agent with a model and effort, or a rule, with ordered fallbacks. The rules are a different model family from every author, cheap tier, strong tier, or any. A stage can also continue the previous stage's session.
  - **How it ends:** declared outputs that must exist, one **gate** (an evidence check — built-in or your own command — your approval, a reviewer's verdict, or the orchestrator's word), and optional handoff approval. Non-rounds stages also set how many gate attempts happen before Quirky asks you.
  - **Rounds** (optional): either **check-then-fix** pairs (each side has its own agent, skill and prompt) or **single-agent** rounds (such as Simplify). There is a round cap, and rounds stop early when one changes nothing or repeats the same findings.
  - **What it reads and leaves:** inputs taken from earlier stages' outputs, declared outputs, and a handoff note template. You can require your approval of the handoff.
  - **When it can be left out:** skip conditions Quirky checks, and a `required` flag that means only you can skip the stage or pass it without its gate.
  - **Limits:** when Quirky tells the orchestrator a session is stuck, how many crash/stuck relaunches are allowed, and when Quirky interrupts the session and asks you.
- **A pipeline run** is a workstream's own copy of its pipeline, taken when the pipeline is applied. It also holds each stage's state:
  - waiting, open, in round _n_, checking its gate, waiting on you, passed, or skipped (with who skipped it and why)
  - the sessions bound to the stage and their roles: work, check or fix
  - the handoff note and declared outputs the stage left

Who does what:

- **The orchestrator** still runs the work inside a stage. It decides how to split the work across repos, manages the stage's todos, starts helpers, merges suffixed branches, and opens the draft PR or MR. Stages are the workstream's top-level lifecycle; todos remain the orchestrator's checklist inside the open stage.
- **Quirky** owns a stage's edges. It:
  - opens stages (and launches interactive stages directly)
  - launches each stage's sessions with the agent, model and skill it resolved
  - records who wrote and who reviewed
  - runs gates
  - counts rounds, attempts and relaunches
  - watches for stuck sessions
  - files stage decisions
- **The [liaison](../2026-12-03-workstream-liaison/logic.md)** reports stage milestones and settles stage decisions from your standing rules, except decisions on the floor and decisions that would skip a required stage or pass it without its gate.
- **You** approve what reaches you, on desktop or phone.

## Data flow

**Applying a pipeline.** In New workstream you pick a pipeline. Quirky issues preselect the pipeline set as default for their kind (`bug`, `task`, `test_gap`, `idea`). Other trackers map simply: a Jira issue of type Bug, or a Linear, GitHub or GitLab issue labeled `bug`, preselects the `bug` default; any other tracker item preselects the `task` default. A name with no tracker item preselects nothing. None is allowed. You can also add a pipeline to a running workstream, or switch to another, from the dashboard, and pick the stage to start at. On a switch:

- Active stage sessions from the old pipeline are stopped and open stage decisions from the old pipeline are withdrawn.
- Earlier stages before the chosen start stage show as _skipped by you_, except stages with the same name that already passed in the prior pipeline, which keep their passed state and handoff.
- If the start stage declares inputs from skipped earlier stages, Quirky still opens it and notes the missing inputs in the wake so the orchestrator can supply them or read the workstream folder.

Quirky copies the pipeline into the workstream record, so later edits to the file affect only new workstreams.

**Opening a stage.** Quirky checks the stage's skip conditions (never on required stages). Built-in conditions are `diff_lines < N` (summed across changed git members against the workstream's branch base; never fires on folder-only workstreams), `changed_files_match <glob>` (every changed file matches), `workspace_kind == folder`, or a custom shell check exiting 0. If a condition is met, the stage is skipped with that reason and the next stage inherits the last non-skipped stage's handoff note. Otherwise Quirky opens the stage and wakes the orchestrator with its instructions, inputs and that handoff note. If the stage is marked interactive (such as Brainstorm), Quirky launches the interactive session itself in the workstream folder, with read access to the workstream's members (or, when it has none yet, to the repo selected when creating the workstream), and flags the dashboard as _waiting for you in the session_.

**Launching.** The orchestrator asks Quirky to launch the stage's work, check or fix session in a member. Quirky:

1. Resolves the cast against your enabled agents. "Model family" is resolved from the stage's model or the agent's configured default model — not the harness name alone, because multi-provider harnesses (such as OMP, Pi, OpenCode or Cursor) can run any family. An agent whose active model family cannot be determined is ineligible for `different family`. `cheap tier` and `strong tier` resolve from a built-in tier table over enabled agents (overridable in Settings).
2. Checks skill availability. On local members, stage workers run as native chats so the unified skill list delivers any shared skill (natively, at launch, or via pick-to-use pointer). An agent counts as unable to load the stage's skill when the skill's share switch is off and the skill isn't native to that engine, or when the agent has no native-chat engine and lacks the skill natively. If the skill doesn't exist on the host at all, no other agent can help, so Quirky files a missing-skill decision instead: install or share the skill, run the stage on its prompt alone, or stop.
3. Tries the fallbacks in order. If none fits, it files a decision for you whose options are flat choices (each eligible agent plus relaxing the rule) so older clients and mobile can answer it without a custom picker.
4. Starts the session with the skill, prompt, inputs and handoff note. On remote members (`--on`), where orchestration federation currently runs terminal workers rather than native chats, the worker starts as a terminal agent using skills installed on the remote host; native-chat turn-end and Esc-interrupt behaviors degrade to terminal wait and stop signals until remote native-chat federation ships.

An **author** of a member is any session that modified files in that member during the workstream — sessions that only read code or write workstream folder docs (`brief.md`, `logic.md`, `tech.md`) don't count as authors of code members. A `check` session counts as a reviewer, runs read-only where the harness supports it, and loses reviewer eligibility if it modifies files. `different family from every author` checks against the resolved model families of all authors of the member(s) under review. When Quirky can't tell whether a session modified files (for example a remote terminal worker), it counts that session as an author, so the rule never weakens silently.

**Rounds.** On a rounds stage:

- In a **check-then-fix** stage (such as Review), a check session reports findings, then Quirky lets the fix side start.
- In a **single-agent** rounds stage (such as Simplify), one agent runs per round.
- The orchestrator launches each round's sessions. Quirky counts the rounds and refuses a launch past the cap.
- Rounds end at the first of: the gate passing, the round cap (3 unless set), or a round that changes no files (or, on check-then-fix, reports the same findings again).
- At the cap with the gate unmet, Quirky files a decision: more rounds, accept, or stop. Your standing rules can settle it, except on a required stage, where only you can accept.

**Advancing.** For a standard stage, the agent that finished writes the declared outputs and handoff note, then the orchestrator asks to advance. On a check-then-fix rounds stage that passes on a check session (including a round-1 clean pass), the check session writes its verdict summary and the orchestrator finalizes the handoff note without waking the fix side. On an interactive stage, you or the session trigger advance once the outputs exist.

When advance is requested, Quirky checks three things in order:

1. **Declared outputs** exist, and every changed git member has its work committed. Uncommitted changes return _commit first_ to the orchestrator without using an attempt. Latest-commit checks run in the clean member worktree (or in the folder itself for folder members) so installed dependencies and build artifacts are available; only the base-commit check of `fails at base, passes now` uses a separate checkout. Quirky runs a check in a member only when no session there is mid-turn (a session waiting on a permission prompt counts as mid-turn); otherwise it returns _member busy_ without using an attempt. If a session starts work or the member's commit or files change while the check runs, the result is discarded as a check error. Files the check itself writes (snapshots, coverage, caches) don't count as uncommitted changes or as authorship, and tracked files it modifies are restored afterwards. A check interrupted by a Quirky restart is a check error.
2. **The stage's gate** passes:
   - **Built-in evidence checks:**
     - `test fails now` (Reproduce): runs the stage's declared reproduction test at the stage's latest commit and requires it to **fail**, then locks that test, its command and its file contents at that commit, as a stage output for Fix.
     - `fails at base, passes now` (Fix): runs Reproduce's **locked** test on both sides: in a separate checkout of the stage's starting commit, where it must **fail**, and at the stage's latest commit, where it must **pass**. If Fix changed the test file, the locked version still runs; the gate result says the test was changed, and the change is passed to Review as an input. When Reproduce was skipped, Fix declares the test and its own version is used on both sides.
     - `tests pass`: runs the stage's test command at the stage's latest commit and requires exit 0.
     - **What "fails" means.** A must-fail check passes only when the test ran and failed, as the test runner reports it. A run that errors before the test executes (missing dependencies, a build or compile error, the test not found) is a _check error_: it goes back to the orchestrator with the output and doesn't use an attempt. A broken environment never counts as a failing test. Output Quirky can't read as a test failure is a check error too, unless the stage declares a failure pattern for its test runner. After 3 check errors in a row on a stage, Quirky files a decision: retry, skip, or stop.
     - `draft PR open`: checks that an open draft GitHub PR or GitLab MR exists for each changed git member's shared branch.
   - **Custom shell evidence checks** run in every changed member on that member's host. When a repo has suffixed worker branches (`-2`, `-3`), coding-stage gates check each changed member; before Simplify, Review and Draft PR, the orchestrator merges suffixed branches into the shared branch so those stages check the combined diff once. Cross-host checks run over a peer gate-check capability that executes only built-in checks, commands declared in the pipeline, and the reproduction test locked by Reproduce's gate (declared with the stage's handoff), never a command passed with an advance request; if a remote host predates that capability, its check degrades to an approval decision for that member.
   - **A reviewer verdict** is accepted only from a `check` session that isn't an author. A check session on a remote member can't prove its identity to the workstream's host, so there the gate becomes an approval decision carrying the check's verdict summary.
   - **Your approval** becomes a decision.
   - **The orchestrator's word** passes immediately once declared outputs exist.
3. **Handoff approval** (optional): if set, Quirky files an approval decision. When the stage's gate is already `your approval`, gate approval and handoff approval combine into one decision.

A failed gate returns its reason to the orchestrator. On non-rounds stages, after the stage's gate attempts (default 3) are used up, Quirky files a decision for you (keep trying, skip, or stop); on rounds stages, the round cap bounds retries instead. On a required stage, any decision that could skip the stage or pass it without its gate is placed on the floor and always goes to you. That covers decisions offering `skip` or `accept` (skip requests, round caps, exhausted attempts or relaunches, repeated check errors, hard-limit interrupts), approvals standing in for a gate that can't run (folder members, older remote hosts, remote check sessions), relaxing the cast rule, and running without the stage's skill.

When all checks pass, the next stage opens. After the last stage the pipeline is complete.

**Reopening a stage decision.** Reopening applies your corrected answer. If you reopen a liaison-settled decision for an earlier stage (such as a cap accept or a skip) and choose differently, Quirky retires the cited precedent, stops any active sessions in later stages, resets later stages to `waiting`, reopens the target stage with your new answer applied (for example, more rounds raises its cap, and stop ends the pipeline), and wakes the orchestrator with the correction. Choosing the same answer again changes nothing. Quirky doesn't revert code or close PRs that later stages produced; as with any reopened decision, the orchestrator decides how to unwind them. The same applies when you reopen a stage decision you answered yourself.

**What the orchestrator and liaison hear.** The orchestrator never polls. Quirky wakes it on every pipeline event through the existing workstream wakes: one line with stage, round and decision ids, never a transcript, with detail read on demand. Repeat wakes for the same stage and round collapse into one.

| Event                                                                        | Carries                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pipeline applied or switched                                                 | which pipeline, the start stage, the stages marked skipped (and any missing inputs)                                                                          |
| Stage opened                                                                 | stage, its instructions, inputs and the latest non-skipped handoff note to read                                                                              |
| Stage skipped                                                                | stage, and why: a condition, a rule the liaison applied, or you                                                                                              |
| Session launched / couldn't launch                                           | stage, role, the agent chosen and why; or that no agent fit or the skill is missing and a decision was filed                                                 |
| Round finished                                                               | stage, round _n_ of max, findings count, whether the fix side may start                                                                                      |
| Rounds ended                                                                 | stage, and why: gate passed, cap reached, or no progress                                                                                                     |
| Gate passed / gate failed                                                    | stage, the result per member, attempt _n_ of N, the failure output to read                                                                                   |
| Stage decision settled (or reopened)                                         | the decision (approval, cap, exhausted attempts or relaunches, repeated check errors, skip, cast, missing skill, stuck session), its answer, and who gave it |
| Session idle / no progress / over budget / ended early / question unanswered | stage, role, session, how long, what Quirky saw                                                                                                              |
| Pipeline complete                                                            | the last stage, and that its gate passed                                                                                                                     |

The **liaison**, when on, receives only **stage milestones and stage decisions** (pipeline applied/switched/complete, stage passed/skipped, decisions needing settlement or batching, and _waiting on the orchestrator_) — not noisy mid-stage worker events (`session launched`, `session idle`, `round finished`, or mid-attempt `gate failed`), which go only to the orchestrator. With the liaison off, standing rules don't run and stage decisions reach you directly as escalation cards.

**When a stage session gets stuck.** Quirky watches every stage session through the signals it already has:

- worker wakes for questions, permission prompts and exits
- hook states
- heartbeats
- the member's file changes (for editing roles only)

A session's timers (soft/hard limit, idle, no-progress) restart from zero after a Quirky restart, and they **pause** while that session is waiting on you: an interactive session, or a session whose question was escalated to you. A decision about one session doesn't pause the stage's other sessions. File-change no-progress checks never run on read-only `check` sessions.

The orchestrator always hears first and can answer, nudge, or stop and relaunch. A relaunch starts a fresh session with the same inputs and handoff note and uses one of the stage's **relaunches** (separate from gate attempts); when relaunches run out, Quirky files a decision for you.

| Case                      | How Quirky sees it                                                                                                                             | What happens                                                                                                                                                                                                                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stuck asking              | a question or permission prompt is open                                                                                                        | The orchestrator answers or escalates. Unanswered after 5 minutes, it becomes a decision that skips the liaison's batch window (the worker is already blocked) and withdraws automatically if answered in the worker or by the orchestrator meanwhile.                                                   |
| Stalled                   | the turn ended without the stage finishing, or no activity for the idle limit while marked working                                             | _session idle_ event. The orchestrator nudges or relaunches.                                                                                                                                                                                                                                             |
| Spinning                  | past the soft limit, or no file change for the no-progress window on an editing role, or the same failing command repeating (where observable) | _over budget_ or _no progress_ event at the soft limit. At the hard limit Quirky interrupts the turn the way Esc does (or stops the terminal turn on remote terminal workers) without discarding work, and files a decision: continue, relaunch fresh, skip, or stop (on the floor for required stages). |
| Crashed                   | the session exited before the stage finished                                                                                                   | _session ended early_ event. The orchestrator relaunches, using one of the stage's relaunches.                                                                                                                                                                                                           |
| Orchestrator not reacting | a stage event remains unread/unacknowledged for 10 minutes while the orchestrator isn't actively mid-turn                                      | Quirky fences unread-delivery suppression and re-wakes it once. Still unacknowledged after another 10 minutes, the dashboard shows _waiting on the orchestrator_ and you're notified. The existing orchestrator restart path still applies.                                                              |

Limits are set per stage, on the stage popover's Limits tab and in the YAML. The defaults:

- soft limit: 30 minutes
- hard limit: 60 minutes
- idle after: 10 minutes
- no progress after: 20 minutes without a file change (editing roles only)
- relaunches: 2

**Remote, phone and older clients.** Stage state lives in the workstream record on the workstream's host. Remote clients and the phone read it through the workstream calls they already use. The phone shows the current stage and what it waits on in its status strip, answers stage decisions, and reads handoff notes. A client that predates pipelines shows the workstream as it does today: stage decisions appear as ordinary decisions or escalation cards with flat option buttons, and new pipeline activity kinds project to `milestone` on the wire so older clients never see an unknown kind.

## Key decisions & rationale

- **Quirky holds a stage's edges; the orchestrator holds its middle.** An orchestrator that runs and judges its own checks is the weak point measured in gated agent workflows (see Industry Insights). Two alternatives were rejected:
  - A separate Quirky-run stage scheduler would compete with the orchestrator for worker slots, and nothing arbitrates between them.
  - Heimdall's objective engine binds one workspace on one host and hard-codes its roles.
- **Quirky launches stage sessions.** It's the only way the cast, the different-family rule and the reviewer's independence are enforced rather than requested. It's also how Quirky knows who wrote what. Workers already go through Quirky, and the orchestrator's own edits are limited to the workstream folder.
- **A reviewer verdict counts only from a check session that isn't an author.** Same-family judges favor their own output, and the orchestrator can't vouch for itself. A remote check session can't prove who it is, so the orchestrator relays its result, which drives rounds but turns the gate into your approval.
- **Pipelines are YAML in your profile, and the form edits the same file.** Workstreams span repos, so a pipeline can't belong to one repo. A file lets you or an agent edit it, and the canvas makes every option reachable without learning the format.
- **Each workstream keeps its own copy.** Editing the file can't change a stage under a running orchestrator. Changing course is an explicit switch with a start stage.
- **Four gate kinds, chosen per stage.** Each fits a different kind of stage:
  - evidence, where Quirky can check a fact
  - your approval, where it's a judgment call
  - a reviewer, where it's about quality
  - the orchestrator's word, only for low-stakes stages

  The failing-test-first flow splits across two gates: Reproduce proves the new test fails now and locks it, and Fix proves that same locked test fails at the stage's starting commit and passes at its latest one. "Fails" means the test ran and failed, never that the run broke. A test that fails for the wrong reason can still pass Reproduce; running the locked version stops Fix from reshaping the test to fit its fix, and Review is the backstop.

- **Gates check committed state.** Requiring _commit first_ keeps git checks deterministic without running every test suite inside a bare checkout that lacks installed dependencies or build artifacts. Latest-commit checks run in the clean member worktree, only when no session there is mid-turn, and folder members run in place. Only the base-commit check of `fails at base, passes now` uses a separate checkout, running Reproduce's locked test so both sides run the same test.

- **Stage decisions go through the existing decision ledger.** That brings batching, phone answers, precedent, Reopen and the liaison for free. Standing rules can settle approvals, caps and skips, except on a required stage, where any decision that could skip it or pass it without its gate sits on the floor so only you can make that call.
- **Rounds are check-then-fix pairs (or single-agent rounds for Simplify) with a cap (default 3) and a no-progress stop.** Feedback loops level off around three rounds, and self-review without an outside signal can make things worse.
- **Skips are explicit and recorded.** Ceremony on small work is the main complaint about spec-driven tools. Built-in skip conditions in the pipeline, and rules for skip requests, keep small fixes light without hiding what was skipped.
- **A handoff is declared outputs plus a short note, never a transcript.** Context lost or inflated across handoffs is the main source of drift between agents. Skipped stages pass through the last non-skipped handoff note.
- **Local stage sessions are native chats**, so the unified skill list delivers a stage's skill to any engine. Remote members degrade to terminal workers until remote native-chat federation exists.
- **The orchestrator hears first when something is stuck, and Quirky backstops it.** A session's limits pause while it waits on you, and file-change checks skip read-only reviewers, so a confused orchestrator can't leave a worker spinning, and Brainstorm or Review don't trip false alarms. Interrupting never discards work.
- **Folder workspaces, remote members, older remote hosts and older clients degrade gracefully.** A git-only gate, an older remote host, or a reviewer gate whose check ran on a remote member becomes your approval. An older client shows the workstream as it does today.

## Behavior & scenarios

Examples use made-up repo, issue, branch and agent-model names, because the repo is public. The **Bug fix** pipeline in these examples has five stages:

| Stage     | Gate                      | Notes                                                                                                 |
| --------- | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| Reproduce | test fails now            | required; outputs the failing test command/path for Fix                                               |
| Fix       | fails at base, passes now | runs Reproduce's locked test at the stage's starting commit (must fail) and latest commit (must pass) |
| Simplify  | orchestrator's word       | up to 2 single-agent rounds; skip if `diff_lines < 20`                                                |
| Review    | reviewer verdict          | up to 3 check-then-fix rounds; check by a different model family; required                            |
| Draft PR  | draft PR open             | GitHub draft PR or GitLab draft MR on each changed repo's shared branch                               |

### Running a pipeline

1. **SC-1 Start a bug workstream from an issue**
   - **Given** a bug issue QRK-91 and a Bug fix pipeline that is the default for bugs
   - **When** you start a workstream from QRK-91
   - **Then** New workstream preselects Bug fix; the workstream is created with its own copy; Reproduce opens; the orchestrator wakes with Reproduce's instructions and inputs
   - **Data before:** **Issue QRK-91**: bug, "Pasting into the terminal drops the last line"; **Pipelines**: Bug fix (default for bug), Feature (default for task)
   - **Walkthrough:**
     1. You choose Start work on QRK-91; the dialog shows Pipeline: Bug fix
     2. You choose Create workstream
     3. Quirky copies Bug fix into the workstream and checks Reproduce's skip conditions (none; Reproduce is required)
     4. Quirky opens Reproduce and wakes the orchestrator with _stage opened_
   - **Data after:** **Workstream "QRK-91 terminal paste"**: ✓ pipeline Bug fix (own copy); ✓ Reproduce open, attempt 0 of 3; Fix, Simplify, Review, Draft PR waiting

2. **SC-2 The reproduction test doesn't fail**
   - **Given** Reproduce is open and its gate is "test fails now"
   - **When** the orchestrator asks to advance and the declared reproduction test passes at the stage's latest commit
   - **Then** ✗ the gate fails; the orchestrator gets _gate failed_ with the test output; Reproduce stays open; after the third failed attempt a decision reaches you: keep trying, skip, or stop (skip requires you because Reproduce is required)
   - **Data before:** **Reproduce**: open, attempt 0 of 3; **Test** paste-guard.test.ts*
   - **Walkthrough:**
     1. The Reproduce session declares `paste-guard.test.ts` and its command with its handoff, and the orchestrator asks to advance Reproduce
     2. Quirky runs the test on Reproduce's latest commit: it passes instead of failing
     3. Quirky records attempt 1 of 3 and wakes the orchestrator with _gate failed_ and the output
     4. Two more attempts fail the same way
     5. Quirky files a decision for you
   - **Data after:** **Reproduce**: ✗ attempt 3 of 3, gate unmet; **Decision**: ✓ "Reproduce couldn't show the bug in 3 attempts: keep trying, skip, or stop?" waiting on you

3. **SC-3 Review rounds pass**
   - **Given** Claude sessions modified code in Fix, and Review's check rule is "different model family from every author"
   - **When** Review opens
   - **Then** Codex runs the check; round 1 finds issues; the Claude fix session continues and fixes them; round 2 records PASS; Draft PR opens with Review's handoff note
   - **Data before:** **Authors**: fix-1 (Claude), simplify-1 (Claude); **Enabled agents**: Claude, Codex
   - **Walkthrough:**
     1. The orchestrator launches Review's check; Quirky resolves "different model family" to Codex and records review-check-1 as a reviewer
     2. review-check-1 reports 3 findings; Quirky wakes the orchestrator with _round finished, 1 of 3_
     3. The orchestrator launches the fix side; Quirky continues fix-1's session
     4. fix-1 fixes 2 and rejects 1 with a reason
     5. Round 2: review-check-2 (Codex) records PASS with a short verdict summary
     6. The orchestrator finalizes the handoff note from the round summaries and asks to advance; the gate passes
   - **Data after:** **Review**: ✓ passed, 2 rounds, verdict PASS from review-check-2; **Draft PR**: ✓ open; **Handoff note**: ✓ "2 fixed, 1 rejected: paste guard is per tab by design"*

4. **SC-4 A capped stage, settled by a rule or by you**
   - **Given** your standing rule "accept if only low findings remain", a Feature pipeline with an optional Docs review stage, and the Bug fix pipeline's required Review
   - **When** each stage's round 3 ends with one low finding open
   - **Then** (a) on Docs review the liaison settles the cap decision as accept, citing your rule; it shows as settled-for-you with Reopen; the next stage opens; ✗ no notification is sent; (b) on Review the cap decision reaches you, marked "Required stage", because a rule can't pass a required stage without its gate; if you accept, Draft PR opens; if you later reopen your answer and choose differently, Draft PR's sessions stop, Draft PR returns to waiting, Review reopens, and the draft PR already opened stays open for the orchestrator to handle
   - **Data before:** **Docs review**: round 3 of 3, optional; **Review**: round 3 of 3, required; **Rule**: "Accept if only low findings remain"
   - **Walkthrough:**
     1. (a) docs-check-3 reports 1 low finding; Quirky files the cap decision; the liaison settles it as accept, citing the rule; Quirky checks the rule exists, the decision isn't on the floor, and the stage isn't required
     2. (b) review-check-3 reports 1 low finding; Quirky files the cap decision; ✗ the liaison can't settle it; it reaches you
     3. (b) You accept
   - **Data after:** **Decision "Docs review hit 3 rounds"**: ✓ settled by the liaison, accept, rule cited; **Decision "Review hit 3 rounds"**: ✓ answered by you, accept; **Review**: ✓ passed with 1 low finding noted in its handoff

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
   - **Given** Simplify's condition `diff_lines < 20` and a 12-line fix
   - **When** Fix passes
   - **Then** Simplify shows _skipped: diff under 20 lines (pipeline condition)_; Review opens with Fix's handoff note; the orchestrator gets _stage skipped_, then _stage opened_
   - **Data before:** **Diff**: 12 lines*; **Simplify**: waiting
   - **Data after:** **Simplify**: ✓ skipped by condition; **Review**: ✓ open with Fix's handoff note

7. **SC-7 A required stage can't be skipped by a rule**
   - **Given** Review is required, and you have a rule "skip review for docs-only changes"
   - **When** the orchestrator asks to skip Review on a docs-only change
   - **Then** the request reaches you as a decision; ✗ the liaison can't settle it from the rule
   - **Data before:** **Review**: required, open
   - **Data after:** **Decision "Skip Review?"**: ✓ waiting on you, marked "Required stage"

8. **SC-8 Approve a tech spec from your phone**
   - **Given** a Feature workstream whose Tech spec stage has a `reviewer verdict` gate and `handoff approval` enabled
   - **When** the tech spec is written and its reviewer records PASS
   - **Then** one handoff-approval decision reaches your phone; approving it passes Tech spec and opens Implement; the decision clears on every device
   - **Data before:** **Tech spec**: reviewer verdict PASS, waiting on your handoff approval
   - **Walkthrough:**
     1. Quirky files "Approve the tech spec and start Implement?"
     2. Your phone notifies you; the status strip shows Tech spec, your approval
     3. You approve
   - **Data after:** **Tech spec**: ✓ passed, approved by you; **Implement**: ✓ open

9. **SC-9 Brainstorm with you**
   - **Given** a Feature workstream whose Brainstorm stage is marked interactive, uses the brainstorming skill, declares output `logic.md`, and has gate `your approval`
   - **When** Brainstorm opens
   - **Then** Quirky launches the brainstorming session in the workstream folder, with read access to the repo selected when creating the workstream because the workstream has no members yet; the session's timers stay paused while it waits on you; the dashboard shows _waiting for you in the session_ with Open brainstorm session; the gate passes when `logic.md` exists and you approve it
   - **Screen states:**

     | Element       | Shown                                                          |
     | ------------- | -------------------------------------------------------------- |
     | Status strip  | ✓ "Stage 1 of 6 · Brainstorm · waiting for you in the session" |
     | Current stage | ✓ Open brainstorm session button                               |
     | Gate badge    | ✓ "logic.md exists · your approval"                            |

10. **SC-10 A gate across several repos**
    - **Given** a workstream with members api (local) and web (remote devbox), both changed in Fix
    - **When** the orchestrator asks to advance Fix
    - **Then** the check runs in api locally and in web on devbox over the peer gate-check capability; web fails, so ✗ the gate fails with web's output; Fix stays open; both must pass (if devbox predates the peer capability, web's check degrades to an approval decision)
    - **Data before:** **Fix**: open; **Members**: api (local), web (devbox*)
    - **Data after:** **Fix gate**: ✓ api passed; ✗ web failed, attempt 1 of 3

11. **SC-11 A folder member**
    - **Given** a workstream whose member notes/ is a plain folder, and a Draft PR gate
    - **When** Draft PR's gate is checked
    - **Then** the gate shows _doesn't apply here_ for notes/ and becomes an approval decision, which your standing rules can settle
    - **Data after:** **Decision "Mark Draft PR done for notes/?"**: ✓ waiting on you

### Changing pipelines, casting, stuck sessions, compatibility

12. **SC-12 No agent fits**
    - **Given** Review's check rule is "different model family from every author", the authors are all Claude, and Codex is disabled
    - **When** the orchestrator launches Review's check
    - **Then** ✗ no listed agent satisfies the rule; a decision with flat option buttons asks you to pick an enabled agent or relax the rule; the orchestrator gets _couldn't launch_
    - **Data before:** **Enabled agents**: Claude only; **Fallbacks**: none
    - **Data after:** **Decision "No agent fits Review's check"**: ✓ waiting on you, flat options: allow Claude this time, stop

13. **SC-13 Put a pipeline on a running workstream**
    - **Given** a running workstream with no pipeline
    - **When** you choose Change pipeline, pick Feature and start at Implement
    - **Then** Brainstorm and Tech spec show _skipped by you_; Implement opens (noting its missing skipped-stage inputs in the wake); the orchestrator gets _pipeline applied_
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
    - **Then** the question becomes a decision (skipping the liaison's batch window because the worker is blocked) marked with its stage and session; the orchestrator gets _question unanswered_; answering it anywhere reaches the session, and answering directly in the worker withdraws the decision automatically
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
    - **Given** a _gate failed_ event for Fix and an idle orchestrator
    - **When** the orchestrator hasn't read or acknowledged it after 10 minutes
    - **Then** Quirky fences unread-delivery suppression and wakes it once more; after another 10 minutes the dashboard shows _waiting on the orchestrator_ and you're notified

20. **SC-20 An older client**
    - **Given** a phone build from before pipelines, paired with a desktop running QRK-91
    - **When** you open the workstream on the phone
    - **Then** it shows today's dashboard with no stage strip; stage decisions appear as ordinary decisions with flat option buttons it can answer; pipeline activity rows project to `milestone`; nothing errors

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
- [ ] Change pipeline, with a stage running: not mocked; the note also warns that the running stage's sessions stop and its open stage decisions are withdrawn, and names how many
- [ ] Settings › Pipelines, form: matches mock (pipeline tabs; name, file, default issue kinds, description; canvas with stage panels, check and fix nodes, gate diamonds, Yes and No exits, skip arcs; stage popover docked right with tabs)
- [ ] Settings › Pipelines, stage popover Gate tab failure pattern: not mocked; an optional test-runner failure pattern field on evidence gates, with an error when the pattern is invalid
- [ ] Settings › Pipelines, stage popover Limits tab: not mocked; follows the popover's tab pattern (soft and hard limit, idle, no-progress window, relaunches)
- [ ] Settings › Pipelines, stage popover Instructions tab: not mocked; adds an Interactive switch (you work in the session)
- [ ] Settings › Pipelines, stage popover Rounds tab: not mocked; adds a round mode choice (check then fix, or single agent); single agent shows one side's agent, skill and prompt
- [ ] Settings › Pipelines, canvas: not mocked; a single-agent rounds stage shows one node with the loop instead of a check and fix pair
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
- Gates of all four kinds (including GitHub PR and GitLab MR draft checks), attempts, rounds, skip conditions, required stages, handoff notes and handoff approval
- Stage decisions in the decision ledger: approvals, caps, exhausted attempts and relaunches, repeated check errors, skips, cast, missing skill, stuck sessions, unanswered questions
- Pipeline events to the orchestrator and the liaison
- Stuck-session handling and per-stage limits
- The dashboard pipeline card, stage sheet and Change pipeline dialog
- The phone: the stage in the status strip, stage decisions, readable handoff notes
- The commands the orchestrator and stage sessions use: show the stage, launch, ask to advance, request a skip, record a verdict, write a handoff
- Folder workspaces, remote members (terminal workers + peer gate checks), and older clients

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
- Pipelines live in your profile's pipelines folder (`<workspace-root>/pipelines/`), as one library
- The YAML file is the source of truth: Settings reads and writes it, hand edits show there, and an invalid file shows an error
- A stage names a skill, a prompt, or both, and may be marked interactive
- Quirky ships editable, prompt-based Feature and Bug starters
- A pipeline is picked in New workstream, defaulted from the issue kind: Quirky issues by their kind; a Jira Bug, or a Linear, GitHub or GitLab issue labeled `bug`, maps to `bug`; any other tracker item maps to `task`; None is allowed
- A workstream keeps a copy taken at start; you can switch explicitly (stopping old stage sessions and withdrawing open stage decisions), and matching done stages stay done
- You can put a pipeline on a running workstream and choose the stage it starts at; earlier non-matching stages are marked skipped by you

**Stage gates**

- Each stage checks declared outputs, one gate (a Quirky evidence check, your approval, a reviewer verdict, or the orchestrator's word), and optional handoff approval
- Gates check committed work (uncommitted changes return _commit first_, and a member with a session mid-turn, including one waiting on a permission prompt, returns _member busy_, neither using an attempt). Latest-commit checks run in the clean member worktree (folder members run in place), and files a check writes don't count as changes or authorship; only the base-commit half of `fails at base, passes now` uses a separate checkout. A check whose member changed while it ran, or that a restart interrupted, is a check error
- A must-fail check passes only when the test ran and failed; a run that breaks before the test executes, or whose output can't be read as a test failure (unless the stage declares a failure pattern), is a check error that doesn't use an attempt; 3 check errors in a row file a decision
- `fails at base, passes now` runs Reproduce's locked test on both sides; if Fix changed the test file, the gate result says so and Review gets the change
- Evidence gates are built-in checks (`test fails now`, `fails at base, passes now`, `tests pass`, `draft PR open` for GitHub PRs and GitLab MRs) or any shell command declared in the pipeline
- Approvals are ledger decisions the liaison may settle from your standing rules; reopening a settled stage decision applies the corrected answer; when it differs, later stages roll back and the target stage reopens, without reverting code or closing PRs (the orchestrator decides how to unwind)
- A failed gate goes back to the orchestrator with its reason; on non-rounds stages, after a set number of gate attempts (default 3) it asks you: keep trying, skip, or stop (on the floor for required stages)
- Stages run in order; the next opens when the gate passes or the stage is skipped
- Only a `check` session that isn't an author records a verdict; on a remote member the reviewer gate becomes your approval, carrying the check's verdict summary
- One pipeline per workstream; evidence gates run in every member with changes (on the shared branch after merging suffixed branches for Simplify, Review and Draft PR), and all must pass
- Git-only gates on folder members, and remote gates on hosts predating the peer gate-check capability, degrade to your approval instead. Cross-host checks run only built-in checks, pipeline commands and Reproduce's locked test, never a command passed with an advance request

**Harness and model**

- A stage names a specific agent, model and effort, or a rule (different model family from the authors, cheap tier, strong tier, any), resolved when the stage starts; model family is resolved from the model rather than the harness name alone
- An unavailable agent falls back to the next listed agent that satisfies the rule, then to a flat-option decision for you
- A stage with no agent named uses the workstream's default worker agent
- Interactive stages are launched by Quirky in the workstream folder and opened from the dashboard; their declared outputs and your approval pass the gate
- Local stage workers run as native chats with unified skill delivery; remote members degrade to terminal workers until remote native-chat federation exists
- Each stage starts a fresh session; a stage marked continue reuses the previous session when it's the same agent
- Any session that modified files in a member counts as an author of that member; non-coding stages that only read code or edit workstream folder docs don't taint code members; a session Quirky can't attribute counts as an author
- A skill missing from the host files a missing-skill decision (install or share it, run on the prompt alone, or stop), not a cast decision

**Handoffs**

- By default the next stage gets the last non-skipped stage's declared outputs, a short handoff note and the workstream docs, never a transcript
- A stage can list its inputs from earlier stages and give the note a template
- The agent that finished the stage writes the note before asking to advance (on a passing check-then-fix review round, the check writes the verdict summary and the orchestrator finalizes the handoff without waking the fix side)
- Notes show on the dashboard; a stage can make its handoff an approval (combined with an approval gate into one decision when both are set)

**Rounds and skips**

- Rounds are check-then-fix pairs (each side has its own agent) or single-agent rounds (such as Simplify)
- Rounds stop at the first of: the gate passes, the cap (3 unless set), or no progress
- The orchestrator launches each round; Quirky counts rounds and refuses a launch past the cap
- A capped stage becomes a decision for you (more rounds, accept, stop), which standing rules can settle unless it's on the floor or the stage is required
- Skips come from built-in or shell skip conditions Quirky checks, or from skip requests filed as decisions; on a required stage, any decision that could skip it or pass it without its gate (skip or accept options, approvals standing in for a gate, relaxing the cast rule, running without the stage's skill) sits on the floor so only you can make that call

**Orchestrator events and stuck sessions**

- Every pipeline event wakes the orchestrator through the existing workstream wakes (one line with ids, collapsed per stage and round). The liaison, when on, receives only stage milestones and stage decisions, not mid-stage worker noise.
- A session's timers pause while that session waits on you (a decision about one session doesn't pause the others), and file-change no-progress checks skip read-only `check` sessions. Timers restart from zero after a Quirky restart
- At the hard limit Quirky interrupts the turn like Esc (or stops the terminal turn on remote terminal workers) without discarding work, and files a decision; the soft limit only notifies the orchestrator
- Limits are per stage, on a Limits tab and in the YAML. Defaults: soft 30 minutes, hard 60 minutes, idle 10 minutes, no progress 20 minutes, 2 relaunches (separate from gate attempts).
- A stage question goes to the orchestrator first; if unanswered after 5 minutes it becomes a decision that skips the batch window and withdraws automatically if answered elsewhere meanwhile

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
- `[tech-spec]` Where the pipeline run lives in the workstream record, its capability string for mixed versions, and `ActivityKind` → `milestone` wire projection for older clients
- `[tech-spec]` The new workstream signal kinds for pipeline events, dedupe key (stage and round), liaison milestone filtering, and fencing unread-delivery suppression for SC-19 re-wakes
- `[tech-spec]` The CLI verbs for stage show, launch, advance, skip request, verdict and handoff, and how caller identity binds a session to its stage role
- `[tech-spec]` Peer RPC capability for running pipeline-declared gate commands on remote hosts (plus fallback to approval on older remote hosts), and remote terminal-worker degradation until remote native-chat federation ships
- `[tech-spec]` Model-family and cheap/strong tier registry (including multi-provider harnesses) and issue-kind propagation into `NewWorkstreamDialog` / `TrackerRef`
- `[tech-spec]` How no-progress is detected (file-change snapshots on editing roles, repeated failing command observation where an engine exposes tool events) without relying on Loops' cross-iteration `isNoProgress`
- `[tech-spec]` How "the same findings again" is compared between rounds, how the base-commit checkout for `fails at base, passes now` keeps ignored dependencies and build artifacts usable, and how the test runner's report tells a failing test from a check error
- `[tech-spec]` Where per-session file attribution comes from (native-chat tool events, hooks, worktree snapshots between turns), and which sessions fall back to counting as authors
- `[tech-spec]` How decisions gain stage kinds, settle back into stage state in one transaction, and roll back later stages on Reopen
- `[tech-spec]` YAML schema, validation messages (including unique default issue kinds), and round-tripping the canvas edits without losing comments or ordering

## Glossary

- **Pipeline:** a named, ordered set of stages, kept as a YAML file in your profile's pipelines folder.
- **Pipeline run:** a workstream's own copy of a pipeline, plus the state of each stage.
- **Stage:** one step of a pipeline: what to do, who does it, declared outputs, and its gate. Optionally it also has rounds, inputs, a handoff, skip conditions, an interactive flag, and limits.
- **Cast:** who runs a stage, or one side of a round. Either an agent with a model and effort, or a rule, plus ordered fallbacks.
- **Gate:** what must be true for a stage to pass: an evidence check, your approval, a reviewer's verdict, or the orchestrator's word.
- **Attempt:** one try at passing a gate on a non-rounds stage. _Commit first_, _member busy_ and check errors don't use one.
- **Check error:** a gate run that broke before the test executed (missing dependencies, a build error, the test not found), whose output can't be read as a test failure, whose member changed while it ran, or that a Quirky restart interrupted. It never counts as a failing test.
- **Relaunch:** restarting a crashed or stuck stage session (counted separately from gate attempts under Limits).
- **Round:** one check-then-fix pair or single-agent iteration in a rounds stage.
- **Author:** any session that modified files in a member during the workstream. Non-coding stages that only read code or edit workstream folder docs don't count as authors of code members. A session Quirky can't attribute counts as an author.
- **Reviewer:** a `check` session that hasn't modified files in the reviewed member(s). Its verdict counts only if it isn't an author.
- **Handoff note:** the short note written when a stage finishes for the next stage (skipped stages pass through the last non-skipped note).
- **Skip condition:** a check Quirky runs when a non-required stage opens. If it's met, the stage is skipped.
- **Required stage:** a stage only you can skip or pass without its gate.
- **Stage decision:** a decision in the workstream's ledger about a stage: an approval, a cap, exhausted attempts or relaunches, repeated check errors, a skip, a cast, a missing skill, a stuck session, or an unanswered question.
- **Soft and hard limit:** the soft limit is when Quirky tells the orchestrator a session is running long. The hard limit is when Quirky interrupts the turn and asks you.
