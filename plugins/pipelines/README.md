# Quirky Pipelines Plugin (`quirky.pipelines`)

First-party API 2 plugin owning Pipeline definitions, visual and YAML editors, revision history, execution state machine, isolated gate verification, one-off runs, run history, and cost attribution.

## Breaking Upgrade Notes

- Native Pipelines, one-off runs, and run history are removed with **no backward compatibility** or automatic migration.
- Finish or stop active native runs and export any valuable custom YAML definitions before upgrading.
- Existing native files and user workspaces are left untouched.
- You may explicitly open/import a YAML file through the editor to validate it against the new schema. Imported text is never auto-executed.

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

## Stage Agent Launches

A stage's launch is saved before it is sent and settled together with the session it binds. An unanswered
launch is sent again unchanged, under the same operation ID, and shows as unconfirmed until it is answered.
A one-off agent passes the `launch` ID from its brief to `stage_advance` and `stage_verdict`.
`operations.get` version 2 adds `launch` to a committed run; version 1 is unchanged. See
[recovery guarantees](../../docs/reference/recovery-guarantees.md).

## Who Answers Next

A running stage's open question shows who answers it next, the time it passes to you and its decision ID, as of when the run was loaded. `runs_get` returns the same as `wait`. It comes from the Workstreams `scope.decisionStatus` request and changes nothing; if that can't be read, the line is left out. Upgrading to this release asks you to approve the plugin again.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
