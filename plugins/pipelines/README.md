# Quirky Pipelines Plugin (`quirky.pipelines`)

First-party API 2 plugin owning Pipeline definitions, visual and YAML editors, revision history, execution state machine, isolated gate verification, one-off runs, run history, and cost attribution.

## Breaking Upgrade Notes

- Native Pipelines, one-off runs, and run history are removed with **no backward compatibility** or automatic migration.
- Finish or stop active native runs and export any valuable custom YAML definitions before upgrading.
- Existing native files and user workspaces are left untouched.
- You may explicitly open/import a YAML file through the editor to validate it against the new schema. Imported text is never auto-executed.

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

`runs.changes` stays at version 1 and covers both. `operations.get` answers for a run started by either version. Requirement and mechanism references are opaque: Pipelines stores the revision and digest it was given and never looks them up. Acceptance criteria are recorded with the run and not added to any agent's instructions.

- An `attempt` record is the manifest of one worker's start: parent attempt, checkpoint, input digests, session policy, reset reason and `allowedArtifacts`. Bodies marked `audit` are never in that list.
- Sessions and reviews share a `chargeId`, so cost is counted once however many records mention it.
- A finding reported again has the same `findingId`, and `firstReported` points at the first one.
- Agents that a workstream's coordinator starts itself have no attempt record, and the snapshot says so.

## Stage Agent Launches

A stage's launch is saved before it is sent and settled together with the session it binds. An unanswered
launch is sent again unchanged, under the same operation ID, and shows as unconfirmed until it is answered.
A one-off agent passes the `launch` ID from its brief to `stage_advance` and `stage_verdict`. A verdict under
the author's launch is refused.
`operations.get` version 2 adds `launch` to a committed run; version 1 is unchanged. See
[recovery guarantees](../../docs/reference/recovery-guarantees.md).

A one-off has no coordinator, so Quirky starts the next agent itself. A failed review starts the author, or the fixer
in a `check-then-fix` stage, with the findings, then a new reviewer; you are asked once the stage runs out of attempts.
**Send back** with a comment, **Keep trying**, **Retry check** and another round also start a new agent. **Send back**
without a comment leaves the stage with its own agent, unless a reviewer has already replaced it.

## Who Answers Next

In Run History, a running stage's open question shows who answers it next and its decision ID, plus the time it passes to you while the liaison has it, as of when the run was loaded. `runs_get` returns the same as `wait`. It comes from the Workstreams `scope.decisionStatus` request and changes nothing; if that can't be read, the line is left out. Upgrading to this release asks you to approve the plugin again.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
