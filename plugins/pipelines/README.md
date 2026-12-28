# Quirky Pipelines Plugin (`quirky.pipelines`)

First-party API 2 plugin owning Pipeline definitions, visual and YAML editors, revision history, execution state machine, isolated gate verification, one-off runs, run history, and cost attribution.

## Breaking Upgrade Notes

Finish or stop active native runs before upgrading. The plugin never resumes them, scans old folders, or changes the originals. Review the new plugin permissions under **Settings → Plugins**.

- To bring a custom pipeline into a project, open **Library**, choose **New pipeline** and select its YAML file. Check the ID and defaults before importing. To update a definition you already have, open its YAML editor, load the file, validate it and save a new revision. Importing a file starts no work.
- To bring over history, run `node plugins/pipelines/src/history/legacy-history-export.ts /path/to/history/pipelines.sqlite /path/to/export` with Node 24 from the checkout. Select the resulting JSON file or numbered parts in **Run History** on the desktop. Review the destination project before confirming. Imported runs are read-only, separate from live runs. Treat the exported files as private.
- New Bug fix pipelines include Simplify between Fix and Review. Existing definitions stay on their saved revision. Create a copy from the Bug fix starter to compare it with yours.

## Building and running a pipeline

Select a stage, gate or skip path on the canvas to edit it. Use the inspector to choose the agent, model, effort, skill and fallbacks for each side of a round. The **YAML** view edits the same draft. Saving changes the next run, not the one already in progress.

Choose a pipeline when creating a workstream, or apply one to an existing workstream. **Start at stage** lets you begin partway through. Check which stages and handoffs carry over before switching: the switch stops the old run's workers. In a workspace, **Run pipeline…** starts a one-off. A default agent selected in Run options applies only to stages without their own cast.

Workstreams and Pipelines need access to the same project to run together. The host supplies the eligible agents and skills. Older hosts without discovery keep their former default. If the host cannot inspect a workspace, an automatic skip that depends on that information does not fire. The paired view shows stage progress and handoffs; edit definitions and start or switch runs on the desktop.

## Live Runs

`run`, `run-status`, `run-stage`, `run-cost`, `run-verification`, `recent-runs` and `run-delivery` let a declared consumer follow a run through `liveResources@1`. They are opt-in next to the v1 `runs.*` routes, and they only read. [The SDK guide](../../docs/readme/plugin-sdk.md#reading-pipeline-runs) lists their keys and records.

- SQLite triggers move a run's position in the commit that changes it. There is one position with costs and one without, so `run-status` shows no sign of a cost change.
- A cost belongs to an agent session, so new usage moves every run that used the session. So does a later run that resumes it.
- The background job reads new usage every minute, then one page of old usage, to find corrections to samples that were already read. Following a run never reads usage.
- `run-delivery` reads nothing itself. The host reads `run-status`, `run-cost` and `run-verification` with the reader's own rights and passes on what it may see. A pass counts only for the attempt, round and newest commit that the run holds now, only when progress and checks were read at the same revision, and never when an agent worked in a completed run after its last check. Costs are never added up here.
- Each type has a short `catalog` text, so agents of a consumer with `resourceCatalog@1` can find it. [Run History](../../examples/plugins/run-history/README.md#agents) shows this with several coding agents.

## Test commands

A `tests-pass` gate runs the same command everywhere when its YAML has a `command`. Without one, each Git workspace uses its own command:

1. the command and folder the owner set for that repository under **Test commands**, or
2. the one command its root manifests agree on: `package.json` with its lockfile, pytest configuration, or `Cargo.toml`.

Reading manifests runs nothing. If a workspace has no command, several, or files Quirky can't read, no check runs and the owner is asked to choose. Workspaces on another host always need a command set by the owner, because the host can't read their manifests yet.

The built-in Feature pipeline has no `command`. Projects that already have it keep the `pnpm test` line in their copy; delete that line to use each project's own command.

## Editing pipeline files

Each pipeline is also a YAML file in the plugin's profile folder. Runs use the version saved in Quirky, so an edit made in the file has no effect until the owner reviews it in the Library and chooses **Use the file**. Until then Quirky refuses to save over the file or restore an older version. A new pipeline can't take the id of a file that already exists.

## Changes made by the avatar

The avatar can list, read and explain definitions, and create, copy, edit, archive or restore them. Every one of these writes waits for the owner, on the desktop or a paired phone, even when a standing rule allows plugin actions. The card shows the YAML diff, the commands that change and the issue types that gain or lose this pipeline as their default. Invalid YAML, a stale revision, a file edited outside Quirky or a default another pipeline holds is refused before the owner is asked, and checked again before saving. Runs already started keep their revision.

Agents and scripts that reach these tools through `quirky plugin call` can preview a change but can't edit, archive or restore a definition. They can still create one that starts nothing by default.

An explanation resolves agents, tiers, inputs and commands. It doesn't check whether a skill is installed or an agent is enabled, which is only known on the host when a stage starts.

## What a new session inherits

A stage can say what its next agent session is given, in place of `continueSession`. Without `handoff`, nothing here applies.

```yaml
stages:
  - id: build
    handoff:
      policy: evidence-only
      resources: # optional, up to 20
        - provider: quirky.project-resources
          id: inp_4c1d…
          revision: <revision>
          digest: <sha-256>
          required: true
```

A stage with rounds can set it for each side (`rounds.check.handoff`, `rounds.fix.handoff` or `rounds.agent.handoff`). The policy can also be chosen in the visual editor, and then which exact copies a new agent gets.

| Policy          | A new session gets                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `continue`      | Nothing new: the agent that is running is kept. If it is lost, or the owner answers a card, the start is a `handoff` |
| `handoff`       | Verified failures, the stage's check, its `inputs`, the approved resources, and short notes marked as not verified   |
| `evidence-only` | Verified failures and the stage's check. Of the resources, only required ones                                        |
| `clean`         | The stage's `inputs` and the approved resources, but no failures                                                     |
| `adaptive`      | One of these, by how the last attempt went: kept while commits change, less context when it stops helping            |

- **Always passed on:** the goal, the acceptance criteria, the stage's instructions, a test that an earlier stage locked unless the agent declares its own, and what the owner answered. Each answer reaches a side once, and again only if the agent that got it was lost before it handed over or rejected the work.
- **Answers start a new agent:** a running one is told nothing, so it isn't kept after an answer. What the owner writes without choosing an option sends the stage back. On a card about attempts or relaunches it also allows one more. After a failed check the new agent is the one that changes the work, and a reviewer only if the review is what's missing. On a stage with a check or a review, an approval given after the work changed passes nothing: Pipelines asks again, and what the owner wrote with it goes to the next agent.
- **Never passed on:** transcripts, findings written for evaluators, or what a resource's provider marks as private.
- **Verified** means a check this plugin ran on the current commit, or a review from the reviewer it started. A folder has no commit to compare, so its failures are left out as `input_unknown`.
- **Not isolated:** agents share the workspace, and the host can't report an agent's own memory. Every manifest says so with `workspace_shared` and `memory_not_verified`. Uncommitted changes stay, and the new agent is told to keep them.
- **Limits stay:** a new session doesn't reset attempts, relaunches, spending or approvals. A lost session uses one of `limits.relaunches`, unless the owner allowed another round, or it was a reviewer whose last verdict rejected the work: then the fixer starts. The limit covers every side of a stage where one side has a handoff.
- **What counts as lost:** Workstreams found the agent's session gone in two checks a minute apart, so a replacement starts about two to three minutes after the agent ends. Closing its tab counts; stopping the run doesn't. A chat that is still open is not lost, even if its agent crashed or went quiet. See [When a worker is gone](../workstreams/README.md#when-a-worker-is-gone).
- **Resources:** each is an [exact copy](../project-resources/README.md#exact-copies) in Project Resources, named by its ID, revision and digest. Pipelines asks for it before every start and waits up to five seconds. Any other `provider` counts as no answer. An optional copy that can't be used is left out, and Run History says why. In the visual editor, only Quirky on the computer that has the project lists the copies: the panel reads the `exact-copies` view and saves with `definition.setHandoffCopies`, which keeps the policy and the comments in the file. A copy that is no longer offered stays, marked "Not available", until someone removes it.
- **When it pauses:** a required resource that is withdrawn, expired, deleted, changed or can't be read asks the owner instead of starting. The card names it by its place in the list. A start whose reply was lost is repeated as it was, because its agent may be at work.
- **Copies in a repeated start:** the repeat can be the first time an agent gets them, so each is asked for again first, required or not. If one can't be used any more, nothing is sent. The owner is asked, and the saved text is erased once the question is delivered. If Project Resources doesn't answer, that counts as an unanswered ask, also for an earlier stage's start that the next stage waits on. Run History then says to check Project Resources.
- **When no repeat is answered:** after five tries, about a minute apart, the owner is asked. **Try again** starts another agent in its place with the current settings. Pipelines asks for the earlier start once more first, unless its copies can't be used, so that agent is stopped if it is found. If it isn't, only the owner can close it, in Agent sessions, and the card says so.
- **Late results:** the start is saved before the agent is launched, and from then on a hand-over or review with an older `handoffId` is refused. A reviewer's `handoffId` is described under [Which reviewer reported](#which-reviewer-reported).
- **Workstreams:** a workstream's coordinator starts its own agents, so this applies to one-off runs.

The policy rules and the manifest come from [`@quirky/plugin-sdk/handoff`](../../docs/readme/plugin-sdk.md#handoffs), which Loops uses too.

## Progress advice

A stage can ask after each failed check whether its approach still pays off. Without `referee`, nothing here applies.

```yaml
stages:
  - id: build
    handoff:
      policy: adaptive
    referee:
      mode: advise # or act, or experiment
      minConfidence: 0.6 # optional
      cooldown: 2 # optional: attempts between two new sessions
```

- **`advise`** records the advice with the run and changes nothing. **Run History** shows it next to the checks.
- **`act`** may also follow it: keep the session, start a new one, or ask the owner. A new session needs an `adaptive` handoff on a one-off run.
- **`experiment`** is for comparing runs under the same limits, so it may only keep or replace the session.
- **Not supported:** waiting, going back, another approach, another agent, parallel attempts and stopping. They are recorded as `unsupported_action`.
- **Limits stay:** the attempt cap, round limits, relaunches, gates and open decisions come first, and advice never passes a stage or adds an attempt.
- **What it compares:** which workspaces pass, the check output without times and line numbers, the names of review findings, and the commits. Pipelines doesn't record which files an attempt touched, so it can't tell two approaches apart if they fail the same way.

The rules come from [`@quirky/plugin-sdk/referee`](../../docs/readme/plugin-sdk.md#progress-referee), which Loops uses too. They ask no model.

## Checking earlier work again after a repair

A later stage can change work that an earlier stage already proved. Quirky notices this for every `required` stage and asks the owner before a later stage passes. With `recheck`, it runs the earlier check again instead.

```yaml
stages:
  - id: build
    required: true
    recheck:
      max: 3 # repeats for each workspace, 1 to 10
      unavailable: ask # or fail
    gate:
      kind: evidence
      check: tests-pass
```

- **When:** a later stage is about to pass. The check runs in the same isolated copy as before, once for each workspace whose commit, base, command or settings changed. Other workspaces keep their result.
- **Reuse:** if a workspace is back at a commit that passed with the same inputs, that result counts and nothing runs. A new session doesn't matter. For `fails-at-base-passes-now`, a proven failure at an unchanged base is kept and only the pass is checked.
- **It fails:** the later stage fails too, and the message names the earlier stage, the commit and the requirements it affects. A failure at an unchanged commit stands and is not run again. Only the owner can skip or accept the later stage while the earlier one has not passed again, and the card names it.
- **No result:** `ask` files a card and `fail` fails the stage. This covers uncommitted changes and a command that can't run. A folder workspace has no commit to check, so the owner's answer for its stage stands.
- **The work keeps changing:** after `max` repeats the owner chooses: accept without it, allow one more recheck, send the work back or stop. An answer never runs a check itself. The next hand-over does.
- **Late results:** a result is thrown away if the workspace, attempt, workstream or run changed meanwhile.
- **Reviews are never carried over.** A changed commit needs a new review, from a session that didn't write it.

**Run History** shows each repeat with its reason, commits, result and time, and where each approved requirement stands. A paired phone shows the same panel. Without `recheck`, none of this applies.

## Run history and cost

A run keeps its definition version, stage times, attempts, checks, agents and decisions after it is stopped, switched or archived. Secrets are removed from check output before it is saved.

Cost comes from what each agent session reports. A session resumed in a later stage or run is counted once, and each stage gets what the session added while working on it. **Partial** means at least one session has not reported its cost, and **Cost unavailable** means none has; neither means zero. Agents that a workstream's coordinator starts itself are not recorded on the run, so those runs show no cost.

**Save to Project Resources** in a run saves the run, or a file that a finished stage declared in `outputs`. It keeps a reference, not a copy of the file. Other plugins check that reference with the `captures.resolve` request, which takes `{type, id}` with `run` or `output`. An output's id is `<run id>/<stage id>/<key>`.

The project home in Project Resources lists the last runs and their outputs through the `runs.recent` request. It reads whether a run was verified from the `run-delivery` live resource, because a finished run can still be unverified.

## Evidence for a reviewer

A reviewer can call `stage_behavior` with a run and a baseline to read what the workspace changed, in a few cited lines from the Code Intelligence plugin. The baseline is the full commit that the work started from, or the ID of an earlier index. For a folder it can only be an index. Someone has to build both indexes first with that plugin's `refresh_index`.

It is evidence only. No gate reads it, and a verdict still needs `stage_verdict`. When Code Intelligence is off, isn't granted to the project or can't read the workspace, the answer names the limitation and the review goes on as before.

## Replay evidence

Every run keeps a launch snapshot and one record for each attempt, agent start, hand-over, check, review, finding, resolution and decision. Records hold facts: commits, digests, IDs, times and outcomes. They are written once with the run and never changed, so later edits to a pipeline, ticket or resource don't reach them. What nobody recorded is `{ "unknown": "<reason>" }`, never zero or a pass.

**Content is off by default.** Under **Settings → Run content** the owner can keep it for one project: briefs, instructions, resources, diffs, check output, hand-over notes and review findings. Then Pipelines also reads each Git workspace before and after a gate, and reads diffs in the background.

- Content stays in this plugin's database on the computer that hosts the project. Recognized secrets are removed before it is hashed or saved. A body over 256 KiB is not kept.
- It expires after 1 to 365 days (30 unless changed) and **Delete kept content** removes it at once. The record stays and says why the body is gone.
- Transcripts and private reasoning are never read.
- Check output is the same shortened text the run history shows, up to 1,000 characters.
- Diffs are read only from this project's own workspaces. A workspace from another project reports `scope_denied`.
- Only the desktop app can change these settings. A paired phone can't.

### Which reviewer reported

Every reviewer that Pipelines starts for a review gate is told a random `handoffId` of its own, to pass to `stage_verdict`. The ID replaces a placeholder in the saved instructions when they are sent, except in the text of an exact copy. Its review record then has that session's ID, time and `chargeId`, also when several reviewers are at work, after a restart, and in folder workspaces.

- It says which launch reported, as the agent itself declares. It doesn't prove that another agent did the review, so `independence` stays `unchecked` and no approval or round reads it. A review gate reads it only to refuse: a pass from an agent that gives an author's ID fails as `verdict_from_author`.
- Without one, a verdict is recorded as before: `sessionId` is the tool's caller, and time and charge are `{ "unknown": "session_unknown" }`. That covers reviewers started by hand or by a workstream's coordinator, and agents of a one-off run that an earlier release started.
- An ID that isn't one of this stage's reviewers is never given to another one. On a stage with a handoff such a verdict is refused, as any late result is, unless it names the author that is at work. Otherwise it is recorded, and time and charge say why it belongs to nobody: `handoff_id_unknown`, `handoff_id_of_another_stage` or `handoff_id_of_an_author`. A verdict that comes before Pipelines knows its reviewer started is recorded the same way, as `start_not_confirmed`, on a stage with a handoff. Any other one-off stage refuses it until the start is confirmed.
- A reviewer that reports again after a repair keeps its charge, and its time is unknown (`started_for_earlier_attempt`).
- Saved instructions show a placeholder instead of the ID. The run keeps only its digest, and tool answers, history and exports never have it.

### Reading it from another plugin

Version 2 of the run exports is beside version 1, which hasn't changed. Ask for version 2 and use version 1 when the host answers `incompatible`. The schemas are in `src/contracts/pipelines-exports-v2.ts`, with an example of every answer in `src/contracts/pipelines-exports-v2.fixtures.json`.

| Request (version 2) | Answers with                                                                                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runs.start`        | Version 1's start, plus an optional `prompt` of up to 24,000 characters that agents get in place of `brief`, and optional acceptance criteria, purpose, parent run, and requirement and mechanism references. A committed reply says in `launch` whether the agent is confirmed |
| `runs.list`         | Version 1's list, plus purpose and parent run                                                                                                                                                                                                                                   |
| `runs.get`          | Every record of every stage, over as many pages as it takes. A stage cut by a page returns with `continued`                                                                                                                                                                     |
| `runs.snapshot`     | What the run was launched with, each member's final commit and review, and why it can't be repeated exactly                                                                                                                                                                     |
| `runs.evidence`     | The records in order, by stage or kind if asked                                                                                                                                                                                                                                 |
| `artifacts.get`     | One body in parts, or why it is unavailable                                                                                                                                                                                                                                     |

Issues sends the reviewed instructions as `prompt`. A version 2 start refused before a run is created keeps only its operation ID, workspace and tracker, not the prompt. When the first agent is refused, the run already exists: it is stopped and keeps the instructions, and its archived Workstream keeps their first 2,000 characters. To withdraw version 2 of `runs.start`, remove its manifest entry and its `provide.v2.runs.start` handler together.

`runs.changes` stays at version 1 and covers both. `operations.get` answers for a run started by either version. Requirement and mechanism references are opaque: Pipelines stores the revision and digest it was given and never looks them up. Acceptance criteria are recorded with the run and added to an agent's instructions only on stages with a handoff.

Two more requests are at version 1, in `src/contracts/pipelines-rechecks-v1.ts`. An older Pipelines answers `incompatible`. Agents can call them as `runs_rechecks` and `rechecks_report`.

- `runs.rechecks` lists the checks a run repeated, the state of each requirement from its approved snapshot, and when a failure was found, resolved or came back.
- `rechecks.report` compares what repeated checks and reviews took for each repair strategy, and runs with `recheck` against runs without it. A check starts no agent, so it has host time but no price. An unknown time or cost is never counted as zero.

- An `attempt` record is the manifest of one worker's start: parent attempt, checkpoint, input digests, session policy, reset reason and `allowedArtifacts`. Bodies marked `audit` are never in that list.
- An attempt on a stage with a handoff also has `handoff`, the handoff manifest: what was passed on or left out and why. It holds digests and IDs, never the text.
- Sessions and reviews share a `chargeId`, so cost is counted once however many records mention it.
- A finding reported again has the same `findingId`, and `firstReported` points at the first one.
- Agents that a workstream's coordinator starts itself have no attempt record, and the snapshot says so.

## Stage Agent Launches

A stage's launch is saved before it is sent and settled together with the session it binds. An unanswered
launch is sent again unchanged, under the same operation ID, and shows as unconfirmed until it is answered.
A one-off agent passes the `launch` ID from its brief to `stage_advance` and `stage_verdict`. A verdict under
the author's launch is refused.
A stage with a handoff saves its launches the same way. It also passes its agent a `handoffId`, asks again at
once when that agent reports before its start is confirmed, and stops asking after five unanswered asks.
`operations.get` version 2 adds `launch` to a committed run; version 1 is unchanged. See
[recovery guarantees](../../docs/reference/recovery-guarantees.md).

A one-off has no coordinator, so Quirky starts the next agent itself. A failed review starts the author, or the fixer
in a `check-then-fix` stage, with the findings, then a new reviewer; you are asked once the stage runs out of attempts.
**Send back** with a comment, **Keep trying**, **Retry check** and another round also start a new agent. **Send back**
without a comment leaves the stage with its own agent, unless a reviewer has already replaced it.

## Who Answers Next

In Run History, a running stage's open question shows who answers it next and its decision ID, plus the time it passes to you while the liaison has it, as of when the run was loaded. `runs_get` returns the same as `wait`. It comes from the Workstreams `scope.decisionStatus` request and changes nothing; if that can't be read, the line is left out. Upgrading to this release asks you to approve the plugin again.

## Why a Run Waits

When a running run waits on a launch, a check, a question or a workspace release, Run History says why, when Quirky looks again and what is safe to do. `runs_get` returns the same as `recovery`, and `runs_recover` checks one item again. Who may do what is in [recovery guarantees](../../docs/reference/recovery-guarantees.md#what-an-operator-can-do).

A check that a person ran again and that did not pass is one of those waits, because the stage's agent never hears its result. A run that isn't waiting shows at most how many of its requests were never answered.

Task progress, saved commits and the conversation are listed apart, because recovering one says nothing about the others. A panel on a host with an older Pipelines says it can't explain the wait.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
