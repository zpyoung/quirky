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
