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

## Run history and cost

A run keeps its definition version, stage times, attempts, checks, agents and decisions after it is stopped, switched or archived. Secrets are removed from check output before it is saved.

Cost comes from what each agent session reports. A session resumed in a later stage or run is counted once, and each stage gets what the session added while working on it. **Partial** means at least one session has not reported its cost, and **Cost unavailable** means none has; neither means zero. Agents that a workstream's coordinator starts itself are not recorded on the run, so those runs show no cost.

**Save to Project Resources** in a run saves the run, or a file that a finished stage declared in `outputs`. It keeps a reference, not a copy of the file. Other plugins check that reference with the `captures.resolve` request, which takes `{type, id}` with `run` or `output`. An output's id is `<run id>/<stage id>/<key>`.

The project home in Project Resources lists the last runs and their outputs through the `runs.recent` request. It reads whether a run was verified from the `run-delivery` live resource, because a finished run can still be unverified.

## Evidence for a reviewer

A reviewer can call `stage_behavior` with a run and a baseline to read what the workspace changed, in a few cited lines from the Code Intelligence plugin. The baseline is the full commit that the work started from, or the ID of an earlier index. For a folder it can only be an index. Someone has to build both indexes first with that plugin's `refresh_index`.

It is evidence only. No gate reads it, and a verdict still needs `stage_verdict`. When Code Intelligence is off, isn't granted to the project or can't read the workspace, the answer names the limitation and the review goes on as before.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
