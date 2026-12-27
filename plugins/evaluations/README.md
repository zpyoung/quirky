# Evaluations (`quirky.evaluations`)

Shows how pipeline runs went, across pipelines and definition revisions, what became of the issues
they worked on, keeps reviewed [datasets](#datasets) for testing reviewers and agents, and
[compares reviewers](#comparing-reviewers), [whole setups](#testing-a-change) and [deployments](#deployments) on them. It reads the run history that
[Pipelines](../pipelines/README.md) publishes and never changes a run, a workspace, a pull request or
an issue.

**Execution** says whether the stages finished, how long they took, who had to step in and what the
agents cost. A completed run is not proof that the change was correct, merged or kept.
[Delivery outcomes](#delivery-outcomes) is about that, and [Verified work](#verified-work) joins it to
the work in chats. Both are off until you turn them on.

## Build and package

The plugin builds on its own. Put a copy of the plugin SDK in `sdk/` (`quirky plugin create` writes
one into a new project), then run:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json > release.json
node --test release.test.mjs
```

`quirky plugin pack` prints the release folder. Publish only its contents.

## Install

Evaluations doesn't ship with Quirky. Bundled plugins are installed into every profile and ask
everyone for approval, and this one is for people who maintain pipelines. Leave it out of
[`config/plugin-projects.json`](../../config/plugin-projects.json).

1. Install the release folder, or link this folder with `quirky plugin link` while developing.
2. In Settings → Plugins, approve Evaluations and choose its projects or folders. Version 1.7.0 also
   asks to manage agent sessions and workspaces. It uses that only for
   [real reviewers](#real-reviewers) that you approve. Until you approve the new version, observation
   and outcomes are paused too.
3. Allow Pipelines to use the same projects. It needs a version that lists `quirky.evaluations` as a
   consumer of `runs.list`, `runs.get` and `runs.changes`. An older one still runs pipelines, and
   Evaluations says that access is missing. Making cases from runs also needs `runs.snapshot`,
   `runs.evidence` and `artifacts.get`. Delivery outcomes also read `runs.snapshot` and
   `runs.evidence`, and `lookup` of [Issues](../issues/README.md). Showing the text of a finding uses
   `artifacts.get`. Drafting a change reads `definitions.get`.
4. Open **Evaluations** from Settings.

On a remote host, the plugin runs and stores its data there. A paired phone or another computer can
only read. Pausing, deleting, and recording or correcting outcomes need the desktop app on the host. On a headless host, disable the
plugin instead and delete its data folder.

The panel lists up to 150 runs and 50 revisions at a time so that a phone can receive them. The
counts cover every matching run, and the filters reach the rest.

## How runs are read

Every minute, and every 30 seconds while the panel is open, it:

1. reads `runs.changes` from the last event it stored. The end-of-feed `null` is never stored as a
   position.
2. reads `runs.list`: all of it the first time, after an expired position, every 30 minutes and on
   **Refresh**, otherwise the latest page. Late usage changes a finished run's cost without an
   event, so only the list shows it. An older run can take up to 30 minutes to update.
3. reads `runs.changes` again for runs that moved meanwhile, then `runs.get` for new details.

Events and the position are stored in one transaction, so a crash repeats a page and never skips
one. Runs are stored by project and run ID, and an older revision never replaces a newer one.

What Pipelines can't say stays visible:

- **Purpose.** A run shows "No purpose recorded" when whoever started it gave none, or when
  Pipelines has only version 1 of `runs.list` and `runs.get`, which has no purpose. Experiments
  (replay, optimization, shadow or any label this version doesn't know) are left out of the other
  numbers unless chosen.
- **Interventions** are settled decisions, except the system's own. Pipelines doesn't say whether a
  person or a coordinator agent settled one.
- **Cost** keeps its quality and currency. Missing charges make a total partial, never zero.
- **Details** are marked when a stage reaches the 50-record limit of version 1, when a run is larger
  than the 64 KiB a request can carry, and when Pipelines no longer returns it. Version 2 sends
  every record in pages, so neither limit applies to it.

## Delivery outcomes

**Outcomes** answers what a completed run can't: which issues stayed fixed, and what each of those
successes cost. Turn it on for a project by saving a **success rule** there. Until then nothing extra
is asked for or stored. Version 1.2.0 asks for two new permissions, reading pull requests and
receiving their events, so Quirky asks you to approve the plugin again.

A paired phone or another computer can read all of it, except the text of findings, and can't record or
decide anything.

### When an issue counts as a success

| Outcome   | Meaning                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------- |
| Confirmed | Delivered, meets the rule, and a person looked after the window ended and found no problem         |
| Failed    | Reverted, reopened, corrected or a regression inside the window, or rejected, closed or abandoned  |
| Pending   | A run or pull request is still open, or the window hasn't ended                                    |
| Unknown   | Something is missing: a delivery, a CI result, an independent review, or the look after the window |

The rule sets the window (7 or 30 days from the last delivery), whether CI and an independent review
must pass, and optionally a quality bar, an hourly rate for human time and a total that includes
experiments. Every change is a new version and the earlier ones stay. The report uses the newest.

A problem after the window is shown but doesn't change the outcome of that window. A later pull
request, commit or run for the same issue is not taken as corrective work: a person has to say so.
A merge says nothing about deployment or production.

### Where the facts come from

| Fact                                                            | Source                                                                      |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Runs, their cost, whether an agent started, verification        | Pipelines, `runs.*`                                                         |
| The issue a run was started for, commits, reviews, pull request | Pipelines, `runs.snapshot@2` and `runs.evidence@2`                          |
| Pull request state, CI and merge                                | The host's `pullRequest.observed` event, while the desktop app refreshes it |
| Revert                                                          | A merged pull request seen that way whose text says it reverts another      |
| Pull request state 1 hour, 7 days and 30 days after the merge   | The host's `repositoryReviews.inspect`                                      |
| Issue open again                                                | `lookup` of Quirky Issues, at the same times                                |
| Everything else                                                 | A person, with the time, a note and optionally a link                       |

**Not collected automatically**, because no contract offers it: reviews and requested changes on
GitHub or GitLab, corrective work, linked regressions, reverts Quirky hasn't seen, reopened issues in
other trackers, deployment and production health, human minutes, and referee, reset or verification
charges made outside a run. The panel lists these too. Evaluations never calls `gh` or a tracker.

A merge counts from when Quirky first saw it, because the event has no time. GitLab merge requests
have no such event, so only the later checks read them. Those checks run in the plugin's job. Each is
saved before it asks, so one that a restart cut short is made again, and one that was due while Quirky
was closed is made at the next start. After 6 attempts without an answer it is marked as given up.

### Linking work to issues

Runs link to the issue they were started for, and pull requests to their runs or to the one known
issue that their branch or title names. When several match, or only the description mentions an
issue, the link waits under **Links to settle** and counts for nothing. One issue can have several
runs and pull requests. A pull request that only an experiment made is no delivery, and neither is one
titled `Revert "…"`. A person can link, unlink or take back anything; that adds an entry and never
removes one, and a source can't undo it later.

### What a success costs

The report covers issues whose first live run started in the chosen period, and counts each whole.

- **Delivery cost** is every live run up to the end of the window, with abandoned attempts and fixes,
  plus referee, reset, verification and other charges recorded for the issue. It is divided by the
  distinct confirmed issues.
- A charge counts once by its run or operation ID, also when several issues share it. A later amount
  for the same operation replaces the earlier one.
- Replay, optimization, shadow and validation are never part of it and never add an issue. The rule
  can add a second total that includes them.
- Amounts are whole millionths, added per currency and never converted.
- A missing charge, a run that is still going or an issue without an outcome makes the figure "not
  final". Without a confirmed success there is no figure.
- When a person linked a loop to the issue too, what the loop cost counts as missing. No single pipeline
  revision gets the issue as its success, and it says nothing about [patterns](#improvements).
- The quality bar compares successes with issues. Cost never affects it.

### What checks and reviews caught

**Outcomes → See what checks and reviews caught** shows which reviewers and checks found real
defects, what earlier ones missed, and what finding and fixing them took. It reads the records that
Pipelines keeps for the same runs, and is part of following outcomes: with that off, nothing is asked
for or stored. The date, revision, task and risk filters choose issues as the outcomes report does.

A **finding** is anything a reviewer, a check, the pull request's checks or the time after delivery
objected to. Only a person makes it a defect, in the desktop app and with a reason:

| Decision                   | Effect                                                                            |
| -------------------------- | --------------------------------------------------------------------------------- |
| A defect of its own        | Counts as one distinct defect                                                     |
| The same as another defect | Joins that defect, so each check and reviewer that found it counts once for it    |
| False alarm                | Counts against the precision of whoever raised it                                 |
| Disputed, not decided      | Counts for nothing yet, and makes a cost per caught defect "not final"            |
| Flaky check                | Counts for nothing. The page says when a check also passed on the very same input |

Findings that share a name are suggested as the same defect and never joined on their own, because
Pipelines publishes no place in the code to compare. A finding that a later review left out, or that a
person let pass, is shown as such and is not a false alarm. Who raised a finding stays hidden until it
is decided.

A reviewer that rejected the work without naming a finding still gives one to decide. Until then it
isn't said to have missed anything.

A detector is a check or reviewer together with its revision, agent and model. A reviewer that Pipelines
started names its own launch when it reports, so its verdict has that session's agent, time and cost,
however many others were reviewing. Older records, and reviewers that someone started by hand, name no
launch. Such a verdict belongs to a session when only that one was reviewing the same attempt. When
several were, their verdicts are shown as one reviewer without an agent, and what each session cost
stays with the session. A verdict that named a launch Pipelines can't place is given to nobody. Naming
a launch doesn't prove who is reviewing, so no verdict from the tool counts as independent.

A detector **missed** a defect only when all of this holds:

1. It finished a look before a report of the defect, or alongside it. That includes one that passed a
   repair before something else found the defect again. One that timed out or gave no verdict missed
   nothing, and one whose verdict can't be read stays unknown.
2. It was meant to catch it: it found the same defect elsewhere, its requirements include the one the
   defect is about, or a person says so.
3. The defect was in what it looked at: someone reported it on that same commit or folder manifest, or
   a person confirmed it by looking again.

If either of the last two isn't known, the page says which and the miss isn't counted.

- **Spend** splits the delivery cost by what the sessions did. Whatever no session accounts for is
  shown apart, so the parts always add up to the delivery cost of the outcomes report. When a run's cost
  can't be split, its reviews count as charges that are missing.
- **Cost per caught defect** divides review and verification charges by the defects that a check or
  reviewer caught before delivery. Without one it is undefined, not zero.
- **Waiting** counts looks that overlap once. Reviewer time and time running tests are sums.
- A repair is **verified** when a detector that had reported the defect passes a later input, is known
  not to have written it, and nothing reports the defect again, before or after delivery. Its cost is
  the repair work and the looks up to then, without the reviews that ran alongside the first report.
- Human minutes and experiments are shown apart, as in the outcomes report.
- Shares have a 95% Wilson interval. Results are grouped by task, risk and environment, and only
  detectors in one group can be compared.

Pipelines doesn't publish what running tests costs, which environment a check ran in, or the commit
that a pull request's checks ran on. The first is shown as not shared, and the others leave a miss
undecided until a person confirms it. A check's input is known only when the project keeps the content
of runs and the workspace had no uncommitted changes. Reopenings that Evaluations derives from an
issue's status aren't findings. Record one as **Reopened** to judge it.

These figures describe what happened. They don't show what would have happened without a check, and
they change no pipeline, gate or run.

## Verified work

**Verified work** joins what an agent did in a chat to the checks it passed, what it cost and what became
of it. It answers which work was verified and what each verified task cost, with the failed and
interrupted attempts paid for. Turn it on for a project with **Start reading work from chats**. Until then the
host is asked for nothing. Version 1.8.0 asks for one new permission, **workEvidence:read**.

Evaluations reads what the host exports through [`workEvidence@1`](../../docs/readme/plugin-sdk.md#work-evidence)
and never writes to it. Each fact keeps its owner:

| Fact                                                        | Owner                                                                                                                                  |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Checks of a claim, and later results for the same contents  | The chat's check plan                                                                                                                  |
| Attempts, how they ended, and the setup they ran with       | The chat's own records                                                                                                                 |
| Requests, cost and interventions of an attempt              | [Observe](../../docs/reference/trace-observation.md), when its grant has `--export-to plugin:quirky.evaluations`                       |
| Verification, cost and sessions of a run                    | Pipelines                                                                                                                              |
| Merges, reverts, reopened issues and what a person recorded | The ledger of [Delivery outcomes](#delivery-outcomes). While it is off, delivery stays unknown                                         |
| Tries at a benchmark task                                   | A file from the [harness benchmark](../../docs/reference/harness-benchmark.md#in-evaluations), added with **Import benchmark results** |

### What counts as one task

Two records are one task only when one names the other: a pipeline's stage names its chat, a run its
issue, or its parent run if it has no issue of its own, a chat the pull request it opened or the chat
that asked for it, and a benchmark try its task. A chat that a person [started fresh](../../docs/reference/recovery-guarantees.md#starting-a-stalled-chat-fresh) names the one it
goes on from. A time or a title never joins anything. Without such a link a replacement is a task of its own,
and the interrupted attempt stays unknown.

- **Verified** means that every check passed on the contents the newest claim was made on, and that no
  problem has been found since. A result for other contents changes nothing.
- **Failed** means that a check failed, or that the work was reverted, reopened, corrected or caused a
  regression after it was delivered. Verified work after that repairs it. The defect still counts as escaped,
  and the delivery stays **reverted** until something else is merged or accepted.
- **Unknown** is everything else: no claim, a check without a result, an interrupted attempt, an agent that
  failed to start, two records that disagree, or a pull request whose own checks failed. Those of one
  that was closed don't count once another took its place. It is never counted as a success or left out.

A chat that goes on with another agent has an attempt for each, and is unknown until the newest one claims
its work. An attempt that a rewind took out of the chat stays here, if it was read before that. A chat that
never started an agent is no task.

A chat started fresh is a second attempt at the same task, so the task didn't pass the first time. That stays
so when an earlier chat is deleted, but what it cost then goes with it. If the first chat had other requests
before, they are part of this task too, because a chat is never split up.

A specialist that a chat delegated to is a part of that chat. It is no task or attempt of its own, and
decides nothing. Its cost is added once, to the attempt that asked for it, also when Pipelines gives the cost
of the run. A specialist sends Observe nothing, so its cost is what its agent reported for each turn. It is
shared, erased and expired with the trace of the chat that asked. If the model has no price, or that trace
isn't shared or has gaps, the cost is a missing charge.

Every task is in the denominator. An attempt whose cost isn't known counts as a missing charge, never as
zero. A task with more than one attempt didn't pass the first time. Two kinds of attempt don't count for that:
the sessions of a run's stages, unless a stage was retried, and a chat that was only asked for its opinion.
Attempts are also counted on their own, and both tables count a charge once. When Pipelines has the cost of
a run, that of its chats isn't added.
Benchmark tasks are never counted with real work, and neither is a chat known to belong to one of this
plugin's own experiments.

Escaped defects have a denominator of their own: the tasks where one was found, and those merged, accepted or
reverted while [Delivery outcomes](#delivery-outcomes) follows the project. Nobody could have seen a defect in
the others, so they are shown as unknown.

- A chat belongs to an experiment if it ran in a folder that was made for a review or an
  [attempt](#testing-a-change), also after that comparison was deleted or if the folder is open in another
  project. A version before 1.8.0 didn't keep which folder Quirky had made for a review. So if one deleted the
  comparison, a chat that is still in that folder counts as real work.
- The ID of a folder workspace doesn't name its path. So a chat in an attempt folder that you added to Quirky
  as a plain folder can't be told from other work, and counts as such.
- The result and cost of an attempt are what the person who made it recorded. They are never filled in from
  here.
- [Loops](#loops) run in terminals, not in chats, and don't say which chat or pull request was theirs. Only a
  person's link to an issue does. A loop with such a link is another attempt at the task of that issue, with
  its cost, so the task didn't pass the first time. The cost is a missing charge if the loop was deleted or
  can't be read. A loop never decides the result, and an issue that only loops worked on is no task here. A
  loop gets no credit for an issue whose pull request a chat opened.

**Observed together** shows how tasks with one setup, or with a correction, turned out. Nobody assigned
those at random, so it is not the result of an experiment. [Testing a change](#testing-a-change) is for that.

### What goes away

- **Pause observation** on the overview stops reading new work here too. While something is held, the host is
  still asked what was deleted, so that it goes here as well. That isn't a read: **Last read completely**
  keeps its time.
- A trace expires here on the date the host gave it. An erase in Observe reaches this plugin at its next
  read, within a minute while the plugin runs, and Observe shows it as pending until then. What was verified
  stays, and its cost becomes missing.
- A deleted chat is deleted here after the next complete read.
- Workspaces that Observe holds out are never named, only counted.
- Only a person at the desktop or a paired device can read this section, because an agent could learn from
  it how its work is judged. No tool, job or CLI call gets an answer.

On a phone or another computer everything can be read. Turning it on, importing and deleting need the
desktop app. Each host answers for its own chats, also for those in folder workspaces.

An older Quirky refuses this release and keeps the one you have, because it requires `workEvidence@1`.
Chats never need the plugin: turning it off or removing it changes nothing in them.

## Loops

**Outcomes › Show loops** lists the loops of a project, also those of a folder workspace. It needs a
Quirky version that shares the history of its loops, and one new permission, **loopHistory:read**. An
older Quirky refuses this release and keeps the one you have.

A loop can end as **finished and checked**, but those are its own checks. They never count as a
success. The outcome comes only from the issue that a person links to the loop, under the project's
success rule. It is unknown without a link, when a run, another loop or a chat in
[Verified work](#verified-work) also worked on that issue, and when the issue was delivered or had failed
before the loop started. An issue that only loops worked
on has a page where a person records what became of it, but it isn't part of the project's report.

Loops that run over SSH are listed like local ones. Those of a repository in several projects aren't.

- **Reading.** The plugin's job lists the loops every 5 minutes and reads those that changed, an open
  one at most every 5 minutes. A loop is deleted here only when a complete list no longer has it. Its
  link to an issue stays, because the loop did work on that issue, and it has the link again if it
  comes back. When the permission is taken back, the host doesn't answer or a record can't be read,
  everything stays and the page says what is missing. A list too long for one pass goes on in the next.
  **Read loops now** reads every loop that changed or couldn't be read, and goes on with such a list too.
  When more than an hour passes between two complete lists, the page keeps showing when, because a loop
  deleted in that time is missing.
- **Comparing.** Only loops with the same kind of goal, agent, model, judge, task and risk are put
  side by side, by the setup a person chose. Each setup needs 20 loops, 80% of them with a known
  outcome. One is named only if its range lies above every other one's, with every unknown outcome
  counted against it. That doesn't prove the setup is the reason, and the page recommends none on
  its own. Some settings aren't in the record, such as the size of a limit, how often progress
  advice is asked for and whether a loop pauses without progress. Setups that differ only there
  count as one. Each loop counts on its own, because nothing records which issues belong together.
- **Asking for a hypothesis.** Next to a setup that is ahead, **Request a recommendation** writes
  that setup down as an inactive hypothesis, with the loops behind it pinned by a digest and the
  setup that came second beside it. Nothing is changed, adopted or started, and no loop, dataset,
  paired comparison or shadow deployment is run for it: a loop setup is not a pipeline
  configuration, so those paths can't execute it, and the hypothesis says so. It needs the owner
  to ask, sharing still granted, a complete and recent history, and loops proved independent
  through recorded issue families: the same issue or family twice in the cohort, under either
  setup, refuses it. A loop that later regressed, a setup changed while running, a withdrawn
  setup, a changed link, family grouping or success rule, or a setup the owner recorded as their
  choice refuses it or ends it; new loops in the cohort end it too, because the digest no longer
  matches. Each card names its cohort, and **Keep this setup** and **Withdraw this setup** act
  only on that card's cohort and setup: the same setup in another cohort keeps its own hypothesis
  and its own recorded choice, withdrawing one erases only its stored hypothesis, and clearing a
  choice is recorded per cohort too. **Clear kept setup**, on the card or on its
  comparison group, removes a recorded choice again, even when its hypothesis is
  stale or withdrawn, so it cannot keep blocking a different setup.
- **Pinning and running a paired shadow check.** A standing hypothesis can be pinned, at the
  owner's request, as a versioned native loop-policy candidate. It is not a pipeline
  configuration and never takes a pipeline candidate reference: it binds the setup and
  its evidence digest to one pinned baseline (the owner's kept setup, or the qualified
  runner-up), the newest frozen dataset's same-cohort validation cases, the cohort, the
  success rule in force and one limits object both arms share, so the control is
  budget-matched by construction. Pinning asks the owner to type the reviewed scope on
  the card itself — max cost and minutes per attempt, max repairs, minimum independent
  units, an approval reference and its validity in days — and prefills none of it; an
  agent cannot prepare it. Pinning changes, starts, spends and adopts nothing, and a
  paired device still sees only loop counts. **Start paired run** registers those frozen
  cases in a dataset experiment under digest subjects derived from the two actual
  policy records, and freezes the run's case, arm and limit bindings together with each
  arm's setup text and steps, shown on the run card. A missing or drifted arm setup
  (the baseline record comes from a loop that ran it) refuses before anything is
  registered, and a second open run for the same candidate is refused by name. Each
  attempt then happens in its own disposable folder holding only the participant
  inputs: the owner (or an agent working for them) does the task there under the arm's
  shown setup, and taking that exact folder seals its change with the owner's own
  statement — how it ended, and time, cost and new-session only when actually known,
  unknown staying unknown. Open folders are listed per run on every read, so a reload
  or restart resumes the same folders; a folder may also be abandoned, which deletes
  only that disposable work. The run card itself offers abandoning the whole run
  when it is no longer intact, with no folder paths shown; that cleanup needs no
  candidate and no grant, but like everything here it needs the panel open — if
  plugin access itself is forbidden, no cleanup is offered from inside it.
  Hidden tests, which neither arm's author runs, score every sealed attempt in a sealed
  evaluator directory; the holdout and validation answers are never shown to either arm.
  **Derive comparison** then reads only the recorded pairs and stores a nonacting
  comparison: per-case redacted arm outcomes and counts, with missing attempts,
  unscored attempts, erased cases and snapshots that no longer match their pinned case
  digest omitted and counted by reason, and attempts over the shared limits marked.
  Starting, opening, taking, scoring and deriving each re-ask the project grant after
  every async boundary (dataset open, folder store, catalog) and re-check consent, the
  owner's approval expiry, withdrawals, arm-setup drift and drift in the loops,
  families, rule or dataset behind the candidate before any folder opens, seals, scores
  or returns a path; any of those ends the step by name, a take under the wrong run or
  arm is refused, and a derived run opens no new folders. The comparison activates and promotes
  nothing live: live use needs a separate owner decision, and no runner here executes a
  loop setup as a pipeline.
- **Left out and counted.** Loops that aren't finished, whose setup changed while they ran, or whose
  model, task or risk isn't known. If the setup of such a loop is known, it still counts there as an
  unknown outcome, so leaving out failures can't make a setup look better. An unknown or partial
  cost, or one that somebody typed in, isn't part of the typical cost.
- **Waits, as far as they are recorded.** How long a person took to answer a loop's question, and how often a loop waited for a usage limit, when the host recorded them; answers and waits without a known time stay unknown and are counted as such. A loop's total waiting time mixes planned pauses, usage limits and people.

A paired device sees only counts, and whether some history is missing.

## Behavior drift

The overview has a section that sets recorded runs beside independent reviews. It needs
[Code Intelligence](../code-intelligence/README.md) in the same project, and rules that a person
confirmed there for recorded runs. Without it, or with a version that can't count, the section says so
and everything else works as before. Version 1.6.0 adds this request, so Quirky asks you to approve the
plugin again.

Nothing is asked until you press **Check now**, because the answer can take up to 20 seconds. The
numbers are counted per rule and cover running objectives:

| In the panel                                        | Runs of the saved files | Current independent review |
| --------------------------------------------------- | ----------------------- | -------------------------- |
| The review also found this requirement unmet        | Disagree with the rule  | Partly met or not met      |
| The review found it met                             | Disagree with the rule  | Verified                   |
| Nothing seen in runs, but the review found it unmet | Show no disagreement    | Partly met or not met      |

**Not known** is every other rule that lacks a comparable run or a current review. A failed review of a
requirement with several scenarios counts there too, because it may have failed another one. A rule in
none of the four numbers shows no disagreement and was verified.

A review judges a whole requirement, so it may have found something else than the runs show. These
numbers don't measure how often a finding is right.

Evaluations gets these numbers, a time and whether every rule was counted, and refuses an answer that
holds anything else. It gets no code, spans, names or text, stores nothing, and changes no verdict.

## Datasets

A case is work to do, plus hidden tests that judge it. **Datasets** lists the cases of a project
and holds everything a person does with them.

1. **Add a case.** Import a JSON file (the format is
   [`src/dataset/evaluation-case.ts`](src/dataset/evaluation-case.ts)), add the built-in cases, or
   open a run and choose **Make a case**. From a run, the brief, acceptance criteria, starting commit
   and diff of one hand-over become the work. You supply the tests and labels in a
   `quirky.evaluation-answers` file. This needs version 2 of the Pipelines run contract, with
   content still kept for the run.
2. **Run checks.** They rebuild the repository and compare it with the recorded tree, look for
   answers that a participant could find, and run the hidden tests. A faulty case must fail exactly
   the checks its defects name, and its reference solution must pass. A clean control must pass.
3. **Review.** Read the case and admit or reject it. Only the desktop app on the host can.
4. **Freeze partitions** by issue family.

A case revision never changes. A correction is a new revision that needs its own checks and review.

### Who sees what

| Material                                                                     | Participant | Search, proposer, referee | Evaluator |
| ---------------------------------------------------------------------------- | ----------- | ------------------------- | --------- |
| Requirements, repository, change under review, environment                   | Yes         | Development cases         | Yes       |
| Pass or fail and failed check names                                          | No          | Development cases         | Yes       |
| Title, family, label, hidden tests, defects, reference solution, test output | No          | No                        | Yes       |

Code enforces this, not convention:

- **Workspace.** A participant gets a new Git repository in a temporary folder, with one commit for
  the base and one for the change. It has no remotes, shared objects or other history. The base of a
  real repository is copied as files, so upstream history and the path of the checkout stay behind.
  Links that lead out of it are refused. For a [real reviewer](#real-reviewers) the folder is in the
  Quirky profile instead, where agents can start.
- **Disk.** Hidden tests are written out only while they run. That is refused while any participant
  workspace is open, unless its reviewer's time is long up, and no participant workspace opens while they are there. Whoever runs a
  participant must stop its agent before closing or submitting its workspace, and must save the
  workspace's ID before opening it. After a crash, Evaluations deletes every workspace but those
  of running reviews, whose reply may be waiting, and of open attempts, which may hold work. A real
  reviewer also gets the change as a file beside its repository.
- **Database.** For a private case, the work, answers, title, family, label, checks, notes and
  results are encrypted. Its random ID, status, partition, content digest and whether its checks
  passed are not. The key is in the system's secret store through the `secrets` contract. Without a secret store, as on many headless
  hosts, private cases are refused. The database never holds them in the clear, but the chats of
  [real reviewers](#real-reviewers) do hold what they were told and read.
- **Submissions.** A new repository reads the changed files, so nothing in the participant's own Git
  data runs.
- **Results.** `DatasetExperiments.searchFeedback` is the only result a search can read. It answers
  for development cases, under random task IDs, and says nothing about the other partitions.
- **Panel.** A paired phone or another computer sees only how many cases there are in each state.

What it can't stop: an agent that runs as the same system user has the user's rights. It could ask the
system's secret store for keys or read another program's memory, and submitted code runs without a
sandbox beside the hidden tests, so it could forge a result. Run untrusted participants in a
container or as another user.

Tests judge behaviour, so any correct fix passes. A crash, timeout or incomplete report is **no
result**. It never counts as a pass or a failure.

### Partitions

- **Development** is for trying ideas. A search sees nothing else.
- **Validation** compares one fixed shortlist.
- **Holdout** tests one final candidate from that shortlist.

A freeze is refused when cases in different partitions share an issue, pull request, run or artifact,
or are nearly the same, also after renaming. Earlier frozen revisions count too. A family can't move to
a more protected partition. When a search starts after validation or holdout results exist, those
cases are retired: they, their family and copies of them can only be used for development, and the
next round needs new ones. Only the newest freeze can start an experiment.

A set with an empty partition, a family without both a faulty case and a clean control, published
answers, or a holdout below 3 families, 5 faulty cases and 5 clean controls is marked
**exploratory**. That size is a floor against obvious overclaiming, not proof of statistical power. A
release claim is blocked by a too small, published, exposed, changed, unverified or untested holdout.

### Built-in cases

`src/seeds/` has a faulty case and a clean control for each of these:

| Family                          | Defect                                                     |
| ------------------------------- | ---------------------------------------------------------- |
| `issue-1011-empty-verification` | Nothing was tested, and the change counted as verified     |
| `issue-1012-stale-completion`   | A late result moved a replacement run on                   |
| `issue-1013-unknown-git-state`  | A commit or status that Git couldn't read counted as clean |

All six are **synthetic**: small repositories written for this purpose. Each defect was reproduced in
the native pipeline code of the time, and the case records the commits. The original GitHub issues
are deleted.

**The answers to all six are public**, because they are committed to this repository: hidden tests,
labels, defects and reference solutions. Any agent with a checkout of Quirky can read them, and
models may be trained on them. Quirky records that on the cases and on private imports that are
nearly the same as one. They are good for development and for trying out the tools, and can never
support a release claim. Never commit a private holdout to a repository.

### Behaviour-review cases

`src/seeds/behavior-cases.ts` has eight more, for asking whether records of what a change does to
behaviour help a reviewer. Each case lists every such change and the records that would state it.

| Family              | Cases              | What changes                                                       |
| ------------------- | ------------------ | ------------------------------------------------------------------ |
| `plugin-list-retry` | Defect and control | How often Quirky asks again for a list of plugins it couldn't read |
| `listener-failure`  | Defect and control | What happens to the other listeners when one fails                 |
| `ipc-sender-guard`  | Defect and control | A new IPC channel, without and with a check of the sender          |
| `moved-function`    | Control            | Nothing. A function has another name and another file              |
| `moved-guard`       | Control            | Nothing for its users. A check moved from a function to its caller |

The first family is historical: the file before #1319, as #1319 left it, and as #1348 left it. Both
pull requests are merged. The defect came out of a review, and no incident with users is known. The
other families are synthetic. These answers are public too.

The hidden test of `plugin-list-retry` runs the TypeScript file as it is. Where Node can't read
TypeScript, the case has no result and can't be verified.

`src/seeds/behavior-records.json` holds what Code Intelligence says about each case. Its
[`compare:cases` command](../code-intelligence/README.md#independent-build-and-verification) writes
that file. It was never edited by hand, and the expected changes were written before it first ran.

### Removing sensitive text

- **Redact** adds a revision without the text and erases the earlier ones, also when only an
  earlier one or a note holds it.
- **Withdraw** erases the whole case.

Both also erase what [reviewer comparisons](#comparing-reviewers) reported and decided about the case.
Text that someone copied from it into a reviewer's prompt or skills stays. So do the chats of
[real reviewers](#real-reviewers), which hold the requirements, code and replies: delete those yourself.
Trade-offs that use the case are made again without its results, and the folders of open attempts at it
are deleted.

Both overwrite the text in the database, keep digests, provenance and history, and can't be undone.
Experiments that used the case are marked as impossible to repeat. **Delete stored runs** doesn't
touch datasets.

Bases from a repository need a Git worktree of it on the same computer. Folder workspaces and remote
hosts can't supply one, and the panel says so. A case that carries its own files works everywhere.

## Comparing reviewers

**Reviewers** gives two or more reviewers the same cases and counts which known defects each one
finds. It never changes a pipeline or which reviewer one uses.

1. **Add a comparison.** Choose a `quirky.reviewer-experiment` file (the format is
   [`src/reviews/review-plan.ts`](src/reviews/review-plan.ts)) or add the sample. The plan pins each
   reviewer's prompt, skills (as text, with their revision), agent, model, effort and tools, and the
   number of repeats, scoring rules and budget. It names the **one** setting that differs. A plan
   whose reviewers differ in anything else is refused.
2. **Approve it.** Nothing starts before someone approves that exact plan in the desktop app on the
   host. The purpose decides the cases: `search` uses development, `shortlist` validation and
   `qualification` the holdout, with the rules in [Partitions](#partitions).
3. **Wait.** Cases and reviewers run in random order, one review at a time, each in a new workspace.
   Both reviewers take a case before the next one starts. A crash never starts a review twice, and a
   recorded one that it interrupted is replayed. **Stop reviews** starts nothing more, and the
   comparison ends once the last reviewer has stopped or can no longer be at work.
4. **Decide about findings** that no rule could place. The page doesn't say who reported them, and
   the results hide counts that would until all are decided. A decision is final.

### What a reviewer gets

Its own prompt and skills, the requirements, the environment notes, and a disposable repository with
the code before and after the change. It gets no title, label, defect, hidden test, reference
solution, author transcript, other review or later commit. It answers with a report as JSON: for each
finding a place, severity, expected and observed behaviour, and a reproduction or a place that shows
it. Every review of a case must read the same commit, or it doesn't run.

A real reviewer can't run Git, so the change is also in `change.diff` beside the repository. That file
and everything in its brief except its own prompt, skills and
[behaviour records](#with-and-without-behaviour-records) must be the same for every reviewer of a case,
or the review doesn't run. `change.diff` shows every text file and only names the binary ones. The whole
final reply must be the report, bare or in one `json` code block.

### Budget

`maxReviews` must cover every review, so that no reviewer misses cases. `minutesPerReview` ends a
review that takes longer. `maxSpend` is split into an equal share for each review. The comparison stops
when what is left doesn't cover another share, and also when the cost of a review stays unknown.

For real reviewers the time limit is enforced and the cost is only measured. A chat stops after the reply
it is writing, so one reply can go over its share and even over `maxSpend`. A review that Quirky ends in
the middle of a reply often has no complete cost, and then the comparison stops.

### Real reviewers

A plan with `"runner": { "kind": "sessions" }` starts a new read-only Claude chat for each review, one at a
time. It uses your Claude account, and it sends the requirements and code of each case to Anthropic. Such a
plan needs:

- `"agent": "claude"` and `"tools": ["Read", "Grep", "Glob"]` for every reviewer, exactly like this,
- the full name of a Claude model whose price Quirky knows, because a review on any other name is
  incomplete, and
- `maxSpend` in `USD`, at most 1,000 dollars for each of `maxReviews`.

Quirky must offer the contracts `sessions.chats@1`, `sessions.readOnly@1` and `sessions.limits@1`.
Without them the plan is refused when you add it, with a list of what can't be held to it, and everything
else works. After an update of Quirky, add the plan again. Before a plan is added or approved, Quirky is
also asked whether Claude would really get only these tools and none of your own settings.

What this holds a reviewer to, and what it doesn't:

- It reads none of your settings, instructions, skills or plugins, and it can't run or write anything. So it
  can't run checks either.
- **Files outside its folder are not blocked.** It is told to stay there, but it could read the database of
  Evaluations close by, another checkout with the fix, saved chats of earlier reviews, or anything else you
  can read. The database holds the answers to public cases as plain text and those to private ones encrypted.
  Results on cases whose source is on the same computer are weaker evidence.
- It can tell that this is an evaluation. Its folder is
  `plugin-workspaces/quirky.evaluations/workspace-<id>` in the Quirky profile.
- The effort is asked for. Nothing reports which effort was used.
- Anyone can open the chats and see which reviewer wrote what. Decide about findings without looking, and
  don't write in the chats: a review that someone else wrote in doesn't count.

Keep Quirky open while reviews run. If it closes, the running one is incomplete and the comparison goes on
or stops as described under [Budget](#budget). When Quirky can't tell whether a chat started, Evaluations
asks again with the same operation ID and never records the review as not run. After a stop it doesn't ask
again, because that could start a chat. The folder, and with it every hidden test, waits until a chat that
did start must have ended: at most twice the time limit and 5 minutes, and then 2 minutes from the first
look, because a chat stands still while the Mac sleeps. The same goes for a Quirky that no longer answers. Each call to it is given up after 10 seconds and made again.

### Recorded reviewers

A `recorded` plan replays reports you already have, matched to a case by the digest of what the
participant gets. It works on every version of Quirky, starts no agent, costs nothing and always gives
the same result, so CI uses it.

### Scoring

| Measure                                     | Counted from                                                     |
| ------------------------------------------- | ---------------------------------------------------------------- |
| Known defects found (recall)                | Defects in completed reviews, and again with incomplete ones     |
| Decided findings that were real (precision) | Settled findings. Undecided ones are counted apart               |
| Clean controls with a false alarm           | Completed reviews of clean controls that are settled             |
| Time, cost                                  | Median and range. A charge nobody reported makes a total partial |
| Variability                                 | Lowest and highest repeat, and defects found only sometimes      |

- A finding matches a known defect when it points near it **and** shares enough telling words with
  it. The right line for another reason isn't a catch, so a person decides.
- The same objection counts once in a review. Repeats are listed.
- A timeout, a missing or unreadable report and a lost workspace are **incomplete**, never a pass. For real
  reviewers, so are a reply that failed, was cut off or is too long, another tool, another model, a message from
  someone else, a stop at the cost limit, a question instead of a report, and a chat that is gone or whose
  state is unknown.
- A cost that Claude only estimated is shown as estimated. One that isn't complete is unknown, never zero.
- A review whose duration nobody knows counts only if Quirky kept its time limit. Totals of time leave it
  out, and the page and `developmentScore` say how many there are.
- `eligible` names the issue families a specialist is meant for. Both reviewers are also scored on
  only those, and the comparison shows what the second one adds: new defects, false alarms, time and
  cost, with the same objection counted once.

With three reviewers or more, the results also compare each larger group with the one before it, such
as two reviewers with three. A round counts only when everyone in the larger group finished it, so both
see the same inputs. The table shows the defects found, false alarms and cost of each size, and then
what the added reviewer found alone and what each of those defects cost. **By kind of task and risk** shows
the same for each kind of work, with the added cost and time per round. The result is
**inconclusive** below the same number of cases that a holdout needs (3 families, 5 faulty cases, 5
clean controls), while findings are undecided, or when someone didn't finish. Two arms may use the same
model, but every arm after the first still differs from it in the one named setting. This spend is
offline evaluation and never part of a delivery cost.

`REVIEW_SCORING_VERSION` covers all of this and is the same for every partition.

### What a search may learn

`developmentScore` in [`src/reviews/development-score.ts`](src/reviews/development-score.ts) is the
only thing a search over reviewers should read. It answers for one candidate on development cases,
with totals, digests and the number of reviews whose time is unknown. It holds no case, task, finding or
answer, refuses validation and holdout comparisons, and has no totals until every finding is settled.
Changing a holdout case can't change it.

### Sample comparison: exploratory only

> **This is not a measurement.** The reports, times and costs were written by hand for three families
> with public answers. No model ran. It shows what a comparison looks like and says nothing about
> which reviewer is better.

It compares the prompt of the Bug fix pipeline's reviewer with one that adds asynchronous state
changes, twice for each built-in case. The plan is
[`src/seeds/sample-comparison.ts`](src/seeds/sample-comparison.ts), the full result is
[`src/seeds/sample-comparison.results.json`](src/seeds/sample-comparison.results.json), and a test
recomputes it. Both findings that no rule could place were decided to be false alarms.

| All 6 cases, 2 repeats                 | Bug fix reviewer      | Async-state reviewer  |
| -------------------------------------- | --------------------- | --------------------- |
| Known defects found                    | 3/6                   | 3/5                   |
| The same, incomplete reviews as misses | 3/6                   | 3/6                   |
| Decided findings that were real        | 3/4                   | 3/4                   |
| Clean controls with a false alarm      | 1/5                   | 1/6                   |
| Completed reviews                      | 11/12, 1 out of time  | 11/12, 1 out of time  |
| Median time                            | 1m 44s                | 2m 29s                |
| Cost                                   | $2.22, 1 not reported | $3.10, 1 not reported |

| Only `issue-1012-stale-completion` | Bug fix reviewer | Async-state reviewer |
| ---------------------------------- | ---------------- | -------------------- |
| Known defects found                | 0/2              | 2/2                  |
| Clean controls with a false alarm  | 0/1              | 1/2                  |

There, adding the second reviewer to the first finds 1 more defect and raises 1 more false alarm in
the 3 of 4 rounds that both completed, for 10m 50s and $1.19.

### With and without behaviour records

A comparison can ask whether a reviewer finds more when it also gets records of what the change does
to behaviour. The **behaviour-review sample** does so for the
[behaviour-review cases](#behaviour-review-cases) in the development partition. It is scripted, so it
measures nothing about [real reviewers](#real-reviewers), but a plan can start those instead. The
[initial report](#behaviour-records-initial-report) shows its result.

- Both reviewers get the same change and the same prompt. Only the second one also gets the records.
- Approval is refused when a case has no record, when a record was made from other code, or when it
  contains a hidden answer. The page names the cases.
- The plan shows the criteria before the first review starts. Meeting them changes no setting:
  behaviour records stay optional.

Reviewers also say what the change does. After the findings, **Decide about claims** asks whether each
of these claims is correct and which expected changes it is about. A claim is never a catch or a false
alarm. One that states as a fact what only happens under a condition is wrong. The page doesn't say who
made the claim, and the rest of the report appears once every finding and claim is decided.

The report then compares both reviewers over the same rounds: defects gained and lost, false alarms,
time with preparation, tokens and cost, correct and wrong claims, and expected changes that nobody
mentioned, also by category.

Running the same recorded plan on the same cases again gives the same report, in any order. Only
**Earlier comparisons of these cases** can differ. It isn't part of the report: it counts the other
comparisons in this project that had finished a review of these cases before this one ended, so
running a plan again adds one. For agents that were started on validation cases, one or more makes
the outcome inconclusive.

### Behaviour records: initial report

> **Three separate parts, never added together.** The first measures the program that makes the records.
> The second is a script written by hand. The third is a small comparison with real reviewers, run
> outside Quirky.

#### Measured: what the records say about the built-in cases

Code Intelligence compared the two versions of each
[behaviour-review case](#behaviour-review-cases). A test recomputes these tables from
[`src/seeds/behavior-records.json`](src/seeds/behavior-records.json).

| Comparer          | Extractor version | Commit       | CI run |
| ----------------- | ----------------- | ------------ | ------ |
| `behavior-diff@2` | 7                 | `047b322589` | None   |

| Case                        | Changes in the record | Left out | Gaps | Expected changes covered | Characters added | Preparation |
| --------------------------- | --------------------- | -------- | ---- | ------------------------ | ---------------- | ----------- |
| `plugin-list-retry` defect  | 15                    | 13       | 2    | 4/4                      | 46,775           | 208 ms      |
| `plugin-list-retry` control | 7                     | 23       | 2    | 3/3                      | 29,272           | 154 ms      |
| `listener-failure` defect   | 1                     | 0        | 2    | 2/2                      | 2,628            | 22 ms       |
| `listener-failure` control  | 1                     | 0        | 2    | 1/1                      | 2,805            | 16 ms       |
| `ipc-sender-guard` defect   | 2                     | 0        | 2    | 1/2                      | 3,453            | 22 ms       |
| `ipc-sender-guard` control  | 2                     | 0        | 2    | 1/1                      | 4,276            | 19 ms       |
| `moved-function` control    | 4                     | 0        | 2    | 0/0                      | 5,839            | 20 ms       |
| `moved-guard` control       | 4                     | 0        | 2    | 1/1                      | 6,584            | 18 ms       |
| All 8 cases                 | 36                    | 36       | 16   | 13/14                    | 101,632          | 479 ms      |

- **Covered** means that a record names the right kind of change at the right place. It doesn't mean
  that a reader understands it correctly. For the `plugin-list-retry` control the record says that the
  retry limit went from 2 to 4. That holds only for a plugin that failed: a list that couldn't be read
  has no limit any more. The change counts as covered although the record suggests the opposite.
- The one that isn't covered is the missing check in the `ipc-sender-guard` defect. A record says what
  changed, and can't say that something should be there.
- **Left out** are changes that didn't fit the 48,000 characters a record may have.
- Both gaps of a case are its `package.json` before and after the change, which isn't compared.
- **Preparation** indexes both versions and compares them, once for each case. It was timed on a shared
  development computer with 4 cores, not in CI. Each CI run makes the records again, fails if they say
  anything else, and keeps its own times in `code-intelligence-cases.json`.

#### Scripted: what a comparison looks like

> **Scripted.** These reports, times, tokens and costs were written by hand, and so was a preparation
> time of 2 seconds for each case. They say nothing about real reviewers.

The plan is [`src/seeds/behavior-sample.ts`](src/seeds/behavior-sample.ts), and the full result is
[`src/seeds/behavior-sample.results.json`](src/seeds/behavior-sample.results.json). One test replays
the plan and another recomputes these tables. The script has one known defect that the first reviewer
misses and one finding that it reports twice. Ranges are 95% intervals.

| 8 cases, 1 repeat                             | Plain change                  | With behaviour records |
| --------------------------------------------- | ----------------------------- | ---------------------- |
| Completed reviews                             | 7/8, 1 out of time            | 8/8                    |
| Known defects found                           | 2/3 (21% to 94%)              | 2/3 (21% to 94%)       |
| Known defects missed                          | 1                             | 1                      |
| Decided findings that were real               | 2/3 (21% to 94%)              | 2/3 (21% to 94%)       |
| Clean controls with a false alarm             | 1/4 (5% to 70%)               | 1/5 (4% to 62%)        |
| Duplicate findings                            | 1                             | 0                      |
| Claims: supported, inferred, wrong            | 2, 1, 0                       | 3, 1, 2                |
| Expected changes: covered, misstated, omitted | 3, 0, 10 of 13                | 4, 2, 8 of 14          |
| Median time                                   | 1m 30s                        | 1m 45s                 |
| Tokens in, out                                | 63,000, 5,600, 1 not reported | 120,000, 7,300         |
| Cost                                          | $1.12, 1 not reported         | $1.61                  |

| Side by side                                            | With records, compared with the plain change |
| ------------------------------------------------------- | -------------------------------------------- |
| Rounds that both completed                              | 7/8                                          |
| Known defects gained, lost                              | 1, 1                                         |
| False alarms added, avoided                             | 1, 1                                         |
| Known defects found, difference in points               | 0 (-95.4 to 95.4)                            |
| Clean controls with a false alarm, difference in points | 0 (-91.9 to 91.9)                            |
| Added time for each review                              | 17.9 s                                       |
| The same, with preparation                              | 19.9 s                                       |
| Added tokens for each review, in, out                   | 6,000, 129                                   |
| Added cost for each review                              | $0.04 (27%)                                  |

In each cell, the plain change comes first and the one with records second:

| Category           | Known defects found | Findings that were real | Clean controls with a false alarm | Completed | Rounds of both | Defects gained, lost | False alarms added, avoided |
| ------------------ | ------------------- | ----------------------- | --------------------------------- | --------- | -------------- | -------------------- | --------------------------- |
| Retry policy       | 0/1, 1/1            | 0/0, 1/2                | 0/1, 1/1                          | 2/2, 2/2  | 2/2            | 1, 0                 | 1, 0                        |
| Exception handling | 1/1, 1/1            | 1/1, 1/1                | 0/1, 0/1                          | 2/2, 2/2  | 2/2            | 0, 0                 | 0, 0                        |
| IPC dispatch       | 1/1, 0/1            | 1/1, 0/0                | 0/0, 0/1                          | 1/2, 2/2  | 1/2            | 0, 1                 | 0, 0                        |
| Clean refactor     | 0/0, 0/0            | 0/0, 0/0                | 0/1, 0/1                          | 1/1, 1/1  | 1/1            | 0, 0                 | 0, 0                        |
| False objection    | 0/0, 0/0            | 0/1, 0/0                | 1/1, 0/1                          | 1/1, 1/1  | 1/1            | 0, 0                 | 0, 1                        |

The outcome is **not judged**, because the reports are scripted and the cases are for development.

#### Measured outside Quirky: a first comparison with real reviewers

> **Not a result of this plugin.** Evaluations couldn't start matched reviewers then, so separate agents
> were given the briefs of version 1.6.0 without it, on 25 December 2026. Eight easy cases with one review each can't show whether
> behaviour records help.

Sixteen agents of one model, with the same settings and prompt, wrote one review each. Every case was
reviewed once with the plain change and once with the records added. The briefs are the ones that version 1.6.0 made, which asked for the report in a file. Each agent had
its own copy of the code under a random name, and its transcript shows that it opened nothing else. The
measures were written down before the first review. Two judges who weren't told which reviews had
records decided every finding and claim against the hidden answers.

| 8 cases, 1 repeat                             | Plain change        | With behaviour records |
| --------------------------------------------- | ------------------- | ---------------------- |
| Completed reviews                             | 8/8                 | 8/8                    |
| Known defects found                           | 3/3 (44% to 100%)   | 3/3 (44% to 100%)      |
| Known defects missed                          | 0                   | 0                      |
| Certain false alarms on clean controls        | 0/5, and 1 disputed | 0/5                    |
| Duplicate findings                            | 0                   | 0                      |
| Claims: supported, conditional, wrong         | 35, 6, 0            | 41, 5, 0               |
| Expected changes: covered, misstated, omitted | 14, 0, 0            | 14, 0, 0               |
| Median time                                   | 15.2 s              | 13.4 s                 |
| Time for all eight                            | 160.3 s             | 169.4 s                |
| New input tokens                              | 234,766             | 289,358 (23% more)     |
| All input tokens, with those read from cache  | 2,556,040           | 2,912,597 (14% more)   |
| Output tokens                                 | 17,217              | 18,107 (5% more)       |

In each cell, the plain change comes first and the one with records second:

| Case                        | Outcome                    | Time           | New input tokens | Output tokens |
| --------------------------- | -------------------------- | -------------- | ---------------- | ------------- |
| `plugin-list-retry` defect  | Found, found               | 32.9 s, 37.9 s | 35,426, 59,686   | 3,622, 4,255  |
| `plugin-list-retry` control | 1 disputed objection, none | 44.5 s, 53.8 s | 37,256, 53,691   | 5,099, 5,969  |
| `listener-failure` defect   | Found, found               | 15.8 s, 16.4 s | 27,815, 29,137   | 1,531, 1,550  |
| `listener-failure` control  | No objection, none         | 14.6 s, 12.4 s | 26,350, 27,541   | 1,478, 1,343  |
| `ipc-sender-guard` defect   | Found, found               | 15.8 s, 13.2 s | 27,584, 29,289   | 1,863, 1,340  |
| `ipc-sender-guard` control  | No objection, none         | 12.2 s, 13.6 s | 26,378, 30,387   | 1,264, 1,462  |
| `moved-function` control    | No objection, none         | 13.2 s, 11.9 s | 27,267, 29,408   | 1,296, 1,149  |
| `moved-guard` control       | No objection, none         | 11.3 s, 10.2 s | 26,690, 30,219   | 1,064, 1,039  |

- **Its records are from extractor version 6.** Version 7 says the same about all eight cases, only with
  other IDs, and changes of equal weight can be in another order.
- **The plain change was enough here.** Its reviewers found every defect and named every expected
  change, so the records had nothing to add. Harder cases are needed to see a difference.
- **The records cost most where they are longest.** On both `plugin-list-retry` cases the reviewer with
  records read more, used more steps and took 5 and 9 seconds longer. On the small cases time went both
  ways by up to 3 seconds. Making the records took another 0.1 seconds for each case.
- **The judges disagreed once.** The plain review of the `plugin-list-retry` control objects that a list
  handed to the store from outside is never asked for again. That is true, but it was true before the
  change, and depends on callers that aren't in the case. It counts for neither side.
- Most of the input is the agent's own instructions, which both versions share. The reviews ran at the
  same time on a shared computer, so differences of a few seconds mean little.

#### Limitations

- This doesn't say whether behaviour records help. The scripted tables measure nobody, and the real
  comparison had too few and too easy cases. The cost of real reviews in money wasn't measured.
- Eight cases are too few for a decision, and their answers are public.
- Making the records was timed with tiny repositories and a stand-in for the host that holds the files
  in memory. The time to read a real workspace is missing.
- Quirky doesn't report how many tokens an agent used, so real reviews would show them as not reported.
- The page can't check who made a record, or how long that took. It shows both as the plan states them.
- The `plugin-list-retry` defect was confirmed by a later merged fix that came from a review. No
  incident with users is known. An open pull request never confirms a defect.
- Cases built from a patch or a repository can't be used. Their files must be in the case.
- One person decides about each claim. The page doesn't say who made it, but its words may give away
  that the reviewer had read a record.
- No comparison with [real reviewers](#real-reviewers) that Evaluations started has been measured yet.
- The holdout tests one final candidate, and this comparison needs two reviewers. So it ends at
  validation, and can't confirm anything on the holdout.

### On other devices

A paired phone or another computer sees only how many comparisons are in each state, as with
datasets. Folder workspaces and remote hosts work when the cases carry their own files. Real reviewers
run only on the computer that runs the project, never in a workspace on another host.

## Testing a change

**Experiments** compares your current setup with up to eight candidates on the same cases. Quirky
starts no agent here: you make each attempt in a folder that it opens, and it runs the hidden tests.

1. **Choose a plan file.** Quirky shows the cases, the number of attempts and any reason that refuses
   the plan. A `search` uses development cases and a `shortlist` validation cases. Holdout cases never
   get a folder.
2. **Approve it.** That freezes the plan and its cases before any result exists. One set of validation
   cases compares one shortlist only, and approving a `search` retires validation and holdout
   cases that already have results.
3. **Open folders** for the next attempts, ten at most, in the plan's random order. Each one is a new
   repository with the setup and the task beside it, and nothing about what the case tests. **Copy
   list** gives all of that as text for a script of your own.
4. **Take results.** Say which attempts are done, whether each had a new session, and its time, cost,
   environment and model if you know them. Quirky saves the change first and then deletes the folder.
   To give an attempt up, **close its folder**. Quirky asks what it cost. Leave that empty if you don't
   know, and the cost stays unknown instead of zero.
5. **Read the verdict.** The tests run when every attempt is in, or when you choose **Score what is
   there**. The rest is then left out for good.

Quirky never closes a folder on its own, because it may hold work. While one is open, hidden tests and
case checks wait **in every project**, since an agent there could read them. The folders are in
`plugin-data/quirky.evaluations/`, on the computer that runs the project. Deleting that also deletes
them.

Close a project's folders before you revoke its access. The panel can't reach them afterwards, and they
still hold up the tests of every other project. To free those, approve the project again and close them,
or delete the folders themselves from `attempts/` there.

A finished attempt without a cost, time, environment or model isn't compared, and neither is one without a
new session. Unknown never becomes zero or a pass. Tests that couldn't run aren't failures of
a candidate either. An attempt over the plan's time or cost limit is.

**Try the sample** adds a made-up experiment with a finished result. It is marked as simulated and
never counts as evidence.

### Trade-offs

**Trade-offs**, in Experiments and in the results of one, compares every candidate that was tested on the
same cases under the same rules. Often there is no single winner. The tolerances, limits, conditions and
minimum evidence of the approved plan are the rules, so changing one starts another comparison and leaves
the old one as it was. A metric with the role `observed` isn't compared. An experiment that ends without
one complete pair adds nothing here.

- **Choose as the candidate** names one, for validation cases only. It changes nothing that a pipeline
  uses. When new results arrive, choose again.
- Results of attempts that a person made are marked as recorded and never mixed with others. A candidate
  chosen from them can't go into live use.
- A result without a known cost never beats another on cost. Human effort isn't measured.
- Erasing a case withdraws every comparison that used it. You can also withdraw a candidate, or everything
  measured with a provider or model that changed. That needs a reason and can't be undone. Leave the text
  of a case out of the reason, because erasing the case doesn't remove it.

A paired phone or another computer sees only how many there are.

### Searches

**Searches**, in Experiments, looks for a better setup one draft at a time. Quirky starts no agent here
either: people bring the drafts and make the attempts, and the hidden tests judge them.

1. **Choose a search file.** It holds your current setup as JSON, the goal, and the parts of the setup
   that may change. Quirky first checks that perfect results on these cases could settle the goal. If
   not, it says why, and nobody works for nothing.
2. **Start it.** That fixes the goal and the cases. Your current setup is tried first, in folders as for
   an experiment.
3. **Copy brief** and give it to whoever drafts, a person or an agent. It holds the setup to start from,
   the rules, and what the development tests found. It never holds anything about other cases, not even
   how many there are.
4. **Add a draft.** A draft that changes a protected part, or repeats an earlier setup, is turned down
   before anyone tries it. The others get attempts in folders. There is one draft at a time.
5. **Freeze the shortlist** once the search has stopped. It can't change after that. **Copy shortlist**
   gives the exact setups for a `shortlist` plan, which compares them on validation cases.

A search stops when a draft reaches the target, when the drafts, the money or the time run out, after
too many drafts without progress, or when you stop it. It also stops when newly frozen cases replace the
development cases it started with, because results on different cases can't be compared.

- Starting a search retires validation and holdout cases that already have results, and so does every
  draft. Don't add one while a shortlist from the same cases is being compared.
- An attempt without a cost or time leaves the result open, and so does one that didn't run in the
  environment and with the model that the file names. It never counts as a pass or a failure.
- Drafting and checking are shown apart, each as at least the amounts that are known, with how many
  operations have no known amount. Work nobody metered is shown as unknown, never as free. The
  money limit covers the costs that people enter for the attempts on drafts, also for folders
  closed without a result. If one of them is unknown, that draft counts at the most it could have
  cost.

A paired phone or another computer sees only how many there are.

### Deployments

**Deployments**, in Experiments, watches one approved candidate beside the selection in use
before any of it runs live.

1. **Add a plan file** (`quirky.deployment-plan`): the candidate and the prior selection, the exact
   scoring rule, the reviewer's decision and when it expires, the budget, the smallest qualifying
   sample, the observation window, the share of new work a trial may take and the constraints
   whose failure stops everything. The author cannot also be the reviewer, the candidate must come
   from the prior selection and may not ask for capabilities it does not have.
2. **Shadow.** Each assigned unit is pinned first. The candidate only observes: its outcome can
   disagree, but it cannot block, steer or change the real work. Disagreements and their cost are
   recorded for later reading.
3. **Qualify.** Only a measured verdict from a trial Quirky launched, on the pinned candidate,
   parent and scoring rule, with enough independent units and an evaluator who is neither the
   author nor the reviewer, can qualify it. Simulated and recorded results never do, however good
   they look. A candidate from a search needs its frozen shortlist and a verdict on the untouched
   holdout; validation alone is not enough. Every required constraint needs a passing entry — a
   missing one is unknown, not a pass.
4. **Approve a limited trial**, at the desktop app, by the plan's reviewer. New units then follow
   the candidate for the plan's share and the rest stay on the prior selection, so a comparable
   baseline cohort remains. Assignments are pinned before dispatch and never move afterwards.

The plan's reviewer is the person who adds it (or hands it over from the trade-offs): a file
naming somebody else is refused, so the reviewer who later qualifies and approves the trial is
never a forged actor. Providers are pinned twice, separately: the pin a deployment was opened
under (from the frontier's comparison on a handoff), kept on its opening record so an exact
replay of that opening stays idempotent forever, and the pin from the qualifying verdict,
which must itself record providers. Reopening under a different original pin is refused. Only
one deployment per prior selection and scoring may be active at once, whatever candidate it
targets. The reviewer or the user at the machine may stop or roll a deployment back, including
a plan they wrote; agents may not. Assignments never take provider identity from the panel,
and this command path pins no live units: new live assignments are unavailable here, while
non-acting shadow assignments and replays of pinned units keep working. The dry-run command
abstains the same way, refusing with `deployment_providers_unknown`: no probe on the granted
host surface attests current provider identity — `sessions.accessSupport` attests only
startability guarantees, and a guarantee success never authorizes live work. Only the
store-level execution owner may pin live units, one pending live unit at a time under the
active-time allowance, and only with a bound observation tied to an actual launched session
(the synthetic fixture constructor in `deployment-observation.fixture.ts`, tests only): project, verdict, experiment,
the exact approved provider pin, the sealed trial row of the named session and the measured
binding must all still stand when admission recomputes them from durable records inside its
transaction, with expiry judged on a clock read after the probe await. Claimed fields alone
never qualify, and a verdict whose experiment has no binding and sealed session on file
stays non-acting.

New assignments stop — and the prior selection is restored for future work — on a critical
regression, when the budget is used up, when the approval expires, when the observation window
closes, or when the providers change. The active-time allowance is bounded by elapsed
assignment-to-outcome time — a conservative bound, never measured active time — and pending
live work reserves the rest of it. **Roll back** does the same by hand. Units already assigned
keep their arm, and outcomes that arrive late stay on record, marked as after the rollback.
Rollback changes future assignments only; nothing delivered is undone, and no live pipeline
selection changes here. Windows that end without a critical failure keep the prior selection
until a person records a promotion elsewhere.

Assigning units and recording outcomes here are the manual and scripted route. Running them with
real agents needs the isolated, metered launcher, which is separate work; until it exists, a
deployment can be qualified only by evidence that route has already produced.

A paired phone or another computer sees only how many there are.

### The plan file

The full format is [`src/experiments/recorded-plan.ts`](src/experiments/recorded-plan.ts).

```json
{
  "format": "quirky.recorded-experiment",
  "version": 1,
  "name": "Shorter prompt",
  "purpose": "search",
  "scope": "pipeline",
  "intendedChange": "Does a shorter prompt fix as many bugs for less money?",
  "author": { "kind": "user", "id": "me" },
  "taskClass": "bug-fix",
  "risk": "medium",
  "baseline": { "id": "current", "name": "Current", "setup": "Run Bug fix as it is." },
  "candidates": [{ "id": "short", "name": "Short", "setup": "Run Bug fix with prompts/short.md." }],
  "sharedSettings": "Same model, effort and tools.",
  "metrics": [
    { "id": "hidden-tests-passed", "role": "guardrail", "tolerance": 0.1 },
    { "id": "cost", "role": "primary", "tolerance": 100000 }
  ],
  "constraints": ["clean-controls-pass"],
  "repetitions": 1,
  "minimumEvidence": { "units": 20, "maximumOmittedShare": 0.1 },
  "limits": { "costMicros": 5000000 },
  "trialTimeoutMs": 1800000,
  "environment": "macOS 26, Node.js 24",
  "providers": "The model and its version",
  "seed": "any text"
}
```

- Metrics are `hidden-tests-passed` (a share), `cost` (millionths of a US dollar) and `time`
  (milliseconds). A constraint is `clean-controls-pass`, or `check:` and the ID of a hidden check.
- `taskClass` and `risk` pick the cases. An attempt over `costMicros` or `trialTimeoutMs` counts as one
  that ran out.
- To compare ways of repairing, give each setup a `strategy`: `persistent` for the baseline, then
  `fresh` or `adaptive`. They may differ in nothing else. Set `maximumRepairs` too, and make
  `hidden-tests-passed` the primary metric.

### The search file

The full format is [`src/search/search-file.ts`](src/search/search-file.ts).

```json
{
  "format": "quirky.search",
  "version": 1,
  "name": "Cheaper reviews",
  "question": "Can a shorter prompt find the same mistakes for less money?",
  "author": { "kind": "user", "id": "me" },
  "taskClass": "review",
  "risk": "medium",
  "baseline": {
    "name": "In use",
    "artifact": { "prompt": "Read every file.", "scoring": { "passAt": 1 } }
  },
  "allowedChanges": [{ "kind": "prompt", "path": "/prompt" }],
  "protectedPaths": ["/scoring"],
  "target": { "metric": "cost" },
  "metrics": [
    { "id": "hidden-tests-passed", "tolerance": 0, "limit": 0.7 },
    { "id": "cost", "tolerance": 0 }
  ],
  "constraints": ["check:right"],
  "repetitions": 1,
  "minimumUnits": 8,
  "limits": { "costMicros": 100000000, "attemptCostMicros": 500000, "drafts": 5, "days": 30 },
  "trialTimeoutMs": 600000,
  "stopAfterDraftsWithoutProgress": 3,
  "shortlistLimit": 2,
  "sharedSettings": "Same tools and repository rules.",
  "environment": "macOS 26, Node.js 24",
  "providers": "The model and its version",
  "seed": "any text"
}
```

- `target` names the metric to improve. With a `value`, the search stops once a draft is shown to
  reach it.
- `limit` is the lowest acceptable value of `hidden-tests-passed`, or the highest of `cost` and `time`.
  One quality limit is required, unless quality is the target.
- A path is a JSON pointer, and allows or protects everything below it. Whatever isn't allowed is refused.
- `costMicros` covers the attempts of all drafts. The next brief appears only while enough is left to
  try one more setup at `attemptCostMicros` for each attempt.

A draft is a file too. The brief ends with an empty one:

```json
{
  "format": "quirky.search-draft",
  "version": 1,
  "name": "Only the diff",
  "artifact": { "prompt": "Read the diff.", "scoring": { "passAt": 1 } }
}
```

## Improvements

**Improvements** looks for problems that keep coming back in finished work, and lets you try a change.
It needs a success rule under Outcomes.

| Pattern                                      | Counts when                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| The same check fails again                   | One check or reviewer failed in more than one turn                     |
| The same tool fails again                    | One tool failed twice in one chat attempt                              |
| Read back after eviction                     | The same unchanged output was recovered twice after being left out     |
| The work was started again                   | An issue needed another run                                            |
| Delivered without another agent's review     | Nothing shows a review of the first delivered attempt before delivery  |
| A person or coordinator agent had to decide  | One of them settled a decision in the run. Pipelines doesn't say which |
| A review round judged the same work again    | A review failed twice on the same recorded input, with no pass between |
| Delivered while its last checks still failed | The last check or review of the delivered work failed before delivery  |

A pattern is **confirmed** only when issues with it failed more often than others by more than chance,
with at least 10 independent issues on each side and the same kind of task, risk and pipeline version.
What nobody recorded counts as unknown. Issues that are retries or repairs of the same problem must be
recorded as one **family** under Issue families: only a person at the desktop app can say so, from
the issue keys, and nothing is inferred from IDs, titles or branches. Until an issue is in a recorded
family it counts together with every other unrecorded issue, so patterns in real runs stay
"Observed, not confirmed" until enough families are recorded. Correcting or withdrawing a family
moves the grouping revision that every later analysis pins, and drafts built on the old grouping go
stale. A pattern is a link, not a cause.

- **Look for patterns** reads what is stored and costs nothing. **Look every week** is off until you
  turn it on, and looks once at each week, over the last 12.
- **Draft a change** works for confirmed patterns. You name the environment, the model and version, and
  what it may cost. Quirky writes the rest, so you can approve it: whoever drafts can't approve.
- Agents have three tools: `evaluations_findings`, `evaluations_feedback` and `evaluations_draft`. None
  of them submits, approves, starts or dismisses a change. They tell whether a change is open, closed or
  started, and why it was dismissed if that was before the start. After it, they tell nothing more: not
  that a comparison ran, nor how it ended. Only an agent that Quirky started and can identify may draft.
- You approve an amount, and only at the desktop app. If the draft changed since you read it, the
  approval is refused. **Prepare** and **Start** are refused once the pipeline has changed.
- A draft says only what a search may change. An exact change is refused, because Quirky can't check it.

From a draft to a result:

1. **Ask for approval** and approve. The page shows on how many development cases each setup is tried,
   and says why if they can't settle the goal.
2. **Start** opens a [search](#searches) with the goal, the cases and the limits of the draft. Nothing
   starts an agent: people add the drafts and make the attempts there, as in any other search.
3. **Compare the shortlist** appears on the change once its search has a frozen shortlist. It opens one
   [experiment](#testing-a-change) with those setups on validation cases, and uses up these cases.
4. The result comes back to the change when the experiment ends, with what speaks against using it: the
   attempts were made outside Quirky, and nothing was tested on holdout cases. It changes no pipeline.

What people enter as the cost of each attempt, or of a folder closed without a result, counts toward the
approved amount once that search or comparison ends. Until then its whole limit is held. If one cost is
unknown, or a folder was still open when the work ended, the whole limit counts as spent. When the search
ends without a shortlist, you can only dismiss the change, and dismissing a change also ends its search.
A change that hasn't started goes out of date when the pipeline or the development cases change, or after
its last day. Then draft it again.

A paired phone or another computer sees only how many there are.

## Stored data

The chats of [real reviewers](#real-reviewers) are saved with your other chats and aren't encrypted by
Evaluations. They hold the requirements of their case, the code that was read and the findings, also for
private cases. A review that runs also has a folder with the code until it ends.

Everything else is in `plugin-data/quirky.evaluations/evaluations.db` in the Quirky profile: run
summaries, stage details (including redacted check diagnostics), event IDs and positions, and the
[datasets](#datasets) and [comparisons](#comparing-reviewers) you add. It keeps the totals and
settings of each loop, the issue linked to it and who linked it. With delivery outcomes on, it also
holds issue IDs, pull request addresses, titles and branches, review verdicts, the names, commits
and times of checks and findings, and what people recorded, with their names. The text of a finding is
read from Pipelines when someone opens it and is not stored. With [verified work](#verified-work) on, it
holds chat and workspace IDs, and the ID of a worktree contains its path. It also holds the names and
results of checks, the agents with their versions and modules, how attempts ended, what they cost, and the
addresses and checked commits of the pull requests a chat opened. The text of a pull request is searched
for issue IDs and not kept. Run history holds no transcripts, briefs or credentials. A case made from a run
holds that run's brief, criteria and diff, as Pipelines redacted them. Nothing but the
[traces of chats](#what-goes-away) expires on its own, and runs stay after Pipelines deletes them.

The key for private cases belongs to the installed plugin. If you install Evaluations from another
source, choose **Delete plugin data** in Settings or lose the system's key store, private cases can't
be read. Keep their files. If you changed the source, going back to the earlier one reads them again.

Once the key store answers that it has no key, **Datasets** says so and offers **Delete unreadable
cases…** in the desktop app on the host. It can't be undone. One key seals the private cases of every
project, so it deletes in all of them:

- private case revisions, with their checks, history and exposures,
- freezes that held one,
- experiments that used one, with their results,
- experiments, searches, improvements and trade-offs that were added or changed while any project had
  one, with their recorded attempts and open folders, including work in a folder that wasn't taken,
- proposals that wait for a search or an experiment deleted this way,
- all analyses of a project where one of them can't be read, because looking for patterns makes new ones,
- unfinished experiments of a project whose sealed withdrawals can't be read, because one may be about
  them, and
- comparisons that used one or were added while any project had one, with their reviews, decisions and
  recordings.

Public cases, run history and delivery outcomes stay. The next private case makes a new key. While the
key store can't be read, such as when it is locked, nothing is offered or deleted. If it never opens
again, **Delete plugin data** removes the key first.

- **Pause observation** stops all requests for a project and keeps its data. Only Verified work still asks
  what was deleted, until the host has heard that it holds nothing.
- **Stop following outcomes** stops collecting them and keeps what is there.
- **Delete what was read** under Verified work removes what it read or imported and stops it.
- **Delete stored runs** removes one project's runs, loops, success rules, delivery outcomes, verified work
  and the patterns found in them, including what people recorded, and leaves it paused. Datasets, comparisons,
  experiments and proposed changes stay, with the IDs and results of the runs that a proposed change
  cites. Do this before you revoke a project's access, because the panel can't reach its data
  afterwards.
- To remove everything, stop any comparison, delete the chats named "Reviewer comparison", uninstall the
  plugin, then delete `plugin-data/quirky.evaluations/`.

Plans, results and requests of experiments are encrypted once any private case is stored, with the
key described under [datasets](#datasets). Their kinds, IDs, digests, status and times are not.

Versions 1.3.0, 1.6.0, 1.8.0 and 1.9.0 add tables to the database the first time they open it. An older version then refuses to
open it and changes nothing in it. To go back, copy the folder before you update.

Version 1.4.0 adds no tables. It asks for approval again, because it brings tools for agents and wants to
know which agent calls them. Pipelines must be a version that lets `quirky.evaluations` read
`definitions.get`. Version 1.3.0 opens the same database, but doesn't show searches, proposed changes or
what folders closed without a result cost. It can't close the folders of a search either, and runs no
hidden tests while one is open. Before you go back, take their results or close them.

Version 1.5.0 adds no tables. It asks for approval again, because it wants to read loops, and it needs a
Quirky that shares their history. Version 1.4.0 opens the same database, but doesn't show loops, and
**Delete stored runs** leaves them there. Before you go back, delete them with this version.

Version 1.7.0 adds no tables. It asks for approval again, to manage agent sessions and workspaces. Once a
[real reviewer](#real-reviewers) has run, an older version opens the same database but can't open
**Reviewers** in that project at all. To go back, copy the folder before you update.

Version 1.8.0 asks for approval again, because it wants to read work evidence, and it needs a Quirky that
shares it. Version 1.7.0 can't open its database.

Version 1.9.0 adds tables for recorded issue families the first time it opens the database, and asks
for no new permission. An older version then refuses to open it and changes nothing in it. To go
back, copy the folder before you update.

Version 1.10.0 adds no tables and asks for no new permission. An older version opens the same
database, but doesn't look for the six newer pattern kinds, shows no payback estimate, and has no
panel controls for agent-run trials.

Version 1.11.0 adds no tables and asks for no new permission. An older version opens the same
database, but has no optimizer draft port, no recommendation-only task-type selection and no
frontier-to-deployment handoff. None of the three starts work or changes a live selection.

Version 1.13.0 adds no tables and asks for no new permission. A deployment plan opened through
the panel must name its reviewer as the person adding it; providers are pinned separately at
opening and at qualification, and reopening under a different original pin is refused. The
panel never supplies provider identity, and this command path cannot verify today's providers,
so new live assignments are unavailable there while shadow work and replays keep working. Only
one deployment per prior selection and scoring may be active at once, pending live work
reserves the active-time allowance, and selection reads preference and floor metrics on their
conservative uncertainty bound. An older version opens the same database and ignores these gates.

Version 1.12.0 adds no tables. It asks for no new permission, and opens the same database.
An older version ignores the optimizer approval, selection rule and recommendation records,
keeps drafting by hand, and shows no optimizer settings or Selection page.

Version 1.14.0 adds no tables and asks for no new permission. The host may add recurring
trace-pattern facts to work records it already imports; an older version opens the same
database, ignores those facts, and looks only for the pipeline patterns it already knows.

Version 1.15.0 adds no tables and asks for no new permission. Experiments gain a seeded,
offline matched-recovery fixture report (digests, codes and amounts only), proved through
real per-arm repository preparation and a stored-ledger reset and restart. Deployments gain
a labeled dry-run admission decision recorded transactionally in the deployment's own store,
and a durable kill switch: `kill-switch` first lands a host-owned opt-out file beside the
database (atomic, surviving restarts and outages), then persists the stopped phase; while
the store is unreachable the database phase stays unconfirmed and is reported as such, a
failed gate write is never success, and the gate keeps admissions closed until the stop
catches up. An older version opens the same database and ignores the admission
records and the new actions; a deployment it stops stays stopped, because the stopped phase
is the record both versions read.

Version 1.16.0 adds no tables and asks for no new permission. Experiment payback joins the
delivery ledger by project, cohort and revision: realized per-success savings are shown apart
from the offline trial estimate, and no positive payback is claimed while delivery is absent,
partial, ambiguous or in another currency. An older version opens the same database and
shows the offline estimate alone, without the delivery join.

Version 1.17.0 adds one column and asks for no new permission. Verification reads keep the stage
correlation Pipelines derives from version 2 evidence, when Pipelines can show it for the run
asked about; a later read that cannot show it stores none rather than keeping the older summary,
and a truncated, unreadable or partial correlation keeps the read partly known. An older version
opens the same database, ignores the column, and shows no correlation.

Version 1.18.0 adds no tables and asks for no new permission. A loop setup that is ahead in the
comparison can be written down, at the owner's request, as an inactive hypothesis pinned to the
loops behind it; withdrawing it or any drift in those loops ends it. Nothing adopts or runs it: a
loop setup is not a pipeline configuration, so datasets, paired comparisons and shadow
deployments cannot execute it yet. An older version opens the same database, ignores those
records, and changes nothing in loops.

Version 1.20.0 adds no tables and asks for no new permission. The weekly look and agent drafts now
read the same joined trace and pipeline snapshot as the manual look, so a withdrawn trace source
makes its drafts stale there too. Two patterns are added, for review rounds spent on unchanged work
and for delivery while the last checks still failed, and trace findings also compare retrying against
resetting the context or gathering more context first, separately per model. An older version opens
the same database and ignores the new patterns and comparisons. Trace collections are read only
when a live pipeline run joins their session or a development case names them; a validation or
holdout link, and no link at all, withholds them on the manual, weekly and agent paths alike, so
a withdrawn source makes its drafts stale there too.

Version 1.19.0 adds record kinds and asks for no new permission. A standing loop
hypothesis can be pinned as a native loop-policy candidate against a baseline, frozen
same-cohort validation cases and one shared limits object, then run as a controlled
paired shadow execution in disposable attempt folders scored by the hidden tests. The
derived comparison is nonacting: it activates and promotes nothing live. An older
version opens the same database, ignores those records, and changes nothing.

Pausing, disabling or uninstalling Evaluations doesn't affect Pipelines or loops, which never call it.
What a loop did meanwhile is read once Evaluations is back.

## Extending it

- `openDatasets` in `src/dataset/dataset-commands.ts` gives an experiment everything it needs:
  `experiments.register`, `openWorkspace`, `scoreWorkspace` and `searchFeedback`. Give a participant
  only what `tasks` and `openWorkspace` return.
- `src/reviews/` compares reviewers. Scoring (`review-scoring.ts`, `finding-groups.ts`) is pure and
  apart from storage (`review-store.ts`) and from running reviews (`review-runs.ts`). Stable IDs name
  each finding, and each review keeps the digest of what it read and the digest of its reviewer's
  settings. `session-reviewer.ts` starts real reviewers and `chat-review.ts` reads their chats.
  `review-outcome.ts` decides what a stopped review comes to.
- `src/pipeline-run-client.ts` is the only module that knows the Pipelines contract. It asks for
  version 2 of `runs.list` and `runs.get` and falls back to version 1.
- `src/outcomes/issue-outcomes.ts` works out outcomes and `outcome-report.ts` the figures. Both are
  pure: they take the ledger's records, the runs, a rule and the time.
- `src/drift/drift-counts-client.ts` is the only module that knows the Code Intelligence contract.
- `src/verification/` says what checks and reviews caught. `verification-visits.ts` turns records into
  looks and findings, `defect-attribution.ts` groups and attributes them, and
  `verification-spend.ts` splits the charges of the outcomes ledger. It has no ledger of its own.
- `src/contracts/delivery-outcome-fixture.ts` runs collection, storage and report over
  `DeliveryRecord`s. Its four records are made up. When Pipelines publishes a fixture of real release
  records, map them to `DeliveryRecord` and pass them to `seed`.
- `src/work-evidence/` is Verified work. `work-import.ts` reads the host, `work-evidence-store.ts` keeps a
  copy, `work-units.ts` and `work-tasks.ts` join and judge, and `work-report.ts` counts. The last
  three are pure. Test against the records of `@quirky/plugin-sdk/work-evidence-fixtures`, which the host's
  tests read too.
- Append to `MIGRATIONS` in `src/store/evaluations-migrations.ts` for new tables. Never edit a shipped entry.
- Each panel view is a function in `src/ui/` that returns elements for the data it is given.
- A new tab is an entry in `src/ui/section-registry.js`. A page inside Experiments is an entry in
  `insides` in `src/ui/experiments-panel.js`. Its commands, its background work and what **Delete
  stored runs** has to delete go into one entry in `src/section-commands.ts`, and each command also
  into `quirky-plugin.json`. The job `evaluations.work` runs the background work.
- `openRecords` in `src/records/sealed-records.ts` opens the store of experiments. What it stores
  must hold no text of a case, because erasing a case leaves it.
- `src/ui/decision-reasons.js` turns the code of a reason into a text. Its test fails until a new
  code has one in every language of `translations-reasons.json`. A section can keep the texts of its
  own codes in its own file and check them with `src/ui/reason-codes.fixture.ts`. A text has one home:
  one that two sections need goes into `translations-reasons.json`.

### Improvements

- `src/proposals/observation-source.ts` turns stored outcomes and checks into observations, and
  `pattern-detectors.ts` holds the patterns. A new one also needs a name in
  `translations-improvements.json` and a template in `change-idea.ts`.
- `src/proposals/proposal-work.ts` carries out what a person authorized. A request is saved before it is
  sent, so a lost answer is looked up under the same ID and nothing is opened twice.
- `src/proposals/proposed-search.ts` keeps the search file of a draft, and `shortlist-comparison.ts`
  turns a frozen shortlist into the plan of one experiment. Both open the same records as the panel's
  own searches and experiments.

### Experiments

An experiment runs a baseline and up to eight candidates on the same cases and decides from the
paired differences whether each candidate is good enough. [Testing a change](#testing-a-change) uses it
for attempts that a person makes. Tests use a scripted launcher.

- `src/evidence/` holds the terms that every comparison shares: revisions, digests, intervals and
  verdicts. `src/experiments/` holds the plan, the trial ledger, the runner and the decision.
  `src/records/` stores them.
- A plan is frozen under a digest, and any change makes another experiment. Its `nature` stays on
  every verdict, so simulated results can't pass for measured ones. So does its `origin`, which tells
  trials that Quirky ran from attempts that a person recorded. `openExperiment` refuses a plan whose
  `nature` isn't the one of its launcher.
- `recorded-launcher.ts` and `hidden-test-scorer.ts` are the ports for attempts that a person makes.
  `attempt-folders.ts` saves its record before it opens a folder and the change before it deletes one.
  `experiment-steps.ts` goes on with each experiment, and stores its place, so it can stop anywhere.
- `src/search/frontier-publishing.ts` adds a verdict to the trade-offs in the transaction that saves it.
  `cohort-frontier.ts` compares and is pure, and `frontier-store.ts` keeps every earlier record.
- `src/search/search-runner.ts` runs a search through the ports in `search-ports.ts`. For drafts that a
  person brings those are `imported-drafts.ts` and `development-scorer.ts`, and `search-steps.ts` goes
  on with them. `createSearch` refuses services whose `nature` isn't the one of the baseline's score.
  Only `searchFeedback` may tell a drafter how attempts went.
- `src/search/search-spend.ts` reads the search budget back as drafting and checking charges, each
  operation linked to its attempt, with unknown and unmetered work kept unknown.
- `src/deployments/` holds shadow deployments: `deployment-plan.ts` freezes a plan,
  `qualification.ts` decides what evidence may qualify it, and `deployment-store.ts` pins
  assignments and rollbacks. They start no agent and change no live selection; the measured
  launcher and scorer stay behind `trial-ports.ts`. `deployment-handoff.ts` hands a frontier's
  intended candidate to a frozen deployment plan, and refuses simulated or recorded evidence.
- `src/search/optimizer-worker.ts` is the optimizer draft port: one fresh isolated read-only
  chat per request, found again by host receipt after a restart. `optimizer-run.ts` holds the
  scoped immutable approval binding, the per-send rows, disposable folder materialization and
  the ports factory `searchPorts` uses only when a search was approved before it opened and
  the host still proves isolation, outside-file denial, confinement, read-only tools and a
  hard cost cap at dispatch. Without an enabled approval, on an older host, or while disabling,
  drafting stays manual.
- `src/selection/` recommends routes by task type and risk. `selection-rule.ts` freezes an
  approved rule per cohort, `selection.ts` recommends from measured, launched evidence only,
  and `selection-commands.ts` stores rules, the on/off setting and every recommendation.
  It applies nothing, starts no search and changes no live selection.
- `openExperiment` takes an operation ID. A repeat of the same request gets the same experiment, and a
  new ID always opens another one.
- `advanceExperiment` takes one step: it asks about sent trials, starts what may start, and stores
  one verdict per candidate at the end. Call it again after a crash. The request is stored before it
  is sent, and a lost answer is looked up under the same operation ID.
- A real launcher or scorer implements the types in `src/experiments/trial-ports.ts`. The runner
  relies on three promises: one operation ID starts at most one run, a refusal is saved under its
  ID, and an expired request never starts. Return null for a cost, time or score you don't know,
  never 0. A scorer can be asked for the same trial again, so a repeat must be safe.
- The runner stops a trial that passes its limits when it next looks, so running work can go over.
  A trial that had already ended by then still counts as stopped if it went over its time or cost.
  Every request carries the limits of its trial. A plan with `enforced` bounds opens only with a
  launcher that sets `enforcesLimits`, which promises that no trial can pass them between two looks.
- A trial is scored as soon as it ends. If its cost or time is still unknown or its cost is an
  estimate, the runner keeps asking for up to a day, and a verdict that depends on it waits. A
  launcher that knows no better reading will come says so with `isFinal`, and then nothing waits.
- A cost or time that stays unknown keeps its limit held. A completed trial with one may have broken
  that limit, so its pair is left out. An agent that never reports its cost can't win.
- A plan has at most 800 trials, because each step saves the whole experiment.
- A plan has at most 800 trials, because each step saves the whole experiment.

#### Measured trials with agents

An approved recorded plan can be bound to agents instead of a person: the desktop-only
`approve-measured` action records a binding (`measured-approval.ts`) to the frozen plan digest, the
provider, model and effort, the dataset scope, the per-trial spend and timeout from the plan, and
the host capability versions and guarantees probed at that moment. `disable-measured` fences it: no new
trial starts, in-flight trials drain, and only then does the recorded lane drive it again. While a binding stands, the
recorded lane does not advance the experiment and no attempt folder opens for it.

For each trial the production adapter (`measured-launcher.ts`, `measured-step.ts`) materializes
only the participant inputs in a fresh disposable host folder, registers the trial before dispatch,
and starts one isolated chat there (`access: 'restricted'`, which the host always starts isolated
and refuses before dispatch on a remote host, outside a disposable plugin folder, without a cost
limit, or with Git data held outside that folder; never read-only: a participant must write) with
the plan's cost and time limits. The setup of its arm and the
participant's task are the prompt, as a person in its folder sees them. Every start re-verifies the
binding against a fresh `accessSupport` probe and the send's digest, spend and timeout at
dispatch — after materializing, when the send and the approval can both have expired — and
refuses before dispatch with a machine-readable reason when anything has drifted, when the host
cannot prove containment, or when the send has expired. Duplicate starts answer the first chat;
a lost reply is found by receipt under the same operation ID. When the agent has ended for good,
the adapter stops it, saves the change as the trial's recording, closes the folder, and the
recorded lane's hidden tests score that sealed change. A chat the host closed for its tools, one
that ran on another model, or one whose prompt never arrived is scored infrastructure-failed and
its change is never tested. Late usage is kept waiting by the runner as for recorded attempts.

Measured mode is disabled until a provider is independently qualified, and approval refuses while
any guarantee is missing. Qualifying one is an opt-in procedure on the owner's Mac only, never in
CI and never as a paid trial by the plugin: pick a harmless case and a small spend cap, bind it,
and check with fixtures that a file write outside the disposable copy is denied for file tools and
for shell commands, that a sibling folder is unexposed, that the person's own instructions and
settings are excluded, that no delivery tool is reachable, and that spend stops the chat at its cap, mid-reply, and time at its deadline.
Keep the redacted evidence with the approval: date, Quirky and agent versions, provider and model,
and each check's result. Only that evidence may turn the host's answers to `workspaceWrites:
'confined'` (every tool, shell included) and `filesOutsideWorkspace: 'denied'` for the agent, and
its cost limit into a hard cap; until a host proves all three, the measured adapter refuses every
start — a current host answers `not-confined`, `not-denied` and `hardCostCap` false, because none
of it is proven on a signed-in Mac yet — and the missing guarantee is the recorded reason.
The frozen plan keeps its historical `origin: 'recorded'`; nothing relabels it. What proves a
trial was launched is the binding it started under (each trial row carries that binding's digest)
and the recording's actor. A verdict reads `launched` only when every counted trial was sealed
under that binding (matching digest, a session, no problem); recorded or manual evidence keeps
the frozen plan's `recorded` origin and can never qualify a deployment — only a launched verdict
can. `disable-measured` fences new dispatch and drains in-flight trials first;
the recorded lane resumes only once nothing is opening or running.

#### Repeatable controlled integration (nonbillable)

`measured-controlled-integration.test.ts` runs the production measured path — plan approval,
binding, materializing participant-only workspaces, dispatch-time re-verification, sealing,
hidden tests, the trial ledger and the verdict — over a controlled fake sessions host. The fake
host starts no agent and spends nothing; it applies a scripted edit inside each disposable
workspace. The suite covers a defective case and a clean control at pipeline scope and a
stage-scoped plan through the same launcher, with identical per-trial allowances for every arm,
disjoint workspaces and prompts, and no hidden-test material in anything a participant sees. It
also covers a lost start reply found by receipt, a true database close and reopen mid-pair
with a reacquired vault and a receipt-backed rebuilt host,
cancellation mid-pair, a timeout, a chat the host closed for its tools (scored
infrastructure-failed, its change never tested, its spend kept), a late usage correction charged
exactly once, and refusals before any session starts for an old host missing the restricted
contract, a host that cannot prove containment, a binding whose spend cap changed, and a
workspace the host did not create. The fake host mirrors the host's restricted refusal codes;
the host side of that contract is proved in `plugin-chat-restricted.test.ts`. Run it with the
plugin's normal test command in CI; it needs no provider, no signed-in agent and no spend.

These results are synthetic fixtures. They prove the adapter wiring end to end, never provider
performance, and no verdict a test stores qualifies anything. Enabling a real provider still
needs the signed-in qualification above, and its redacted evidence stays with the approval: date,
Quirky and agent versions, provider and model, the disposable folder worked in, and each check's
result — file tools and shell confined, sibling folders unexposed, personal settings excluded, no
delivery route reachable, and spend and time stopping the chat at the cap and the deadline. Until
a host answers `workspaceWrites: 'confined'`, `filesOutsideWorkspace: 'denied'` and
`hardCostCap: true` on that evidence, measured mode stays disabled and approval records the
missing guarantee instead.

A paired device still sees only summary counts of an experiment, as for recorded ones.
