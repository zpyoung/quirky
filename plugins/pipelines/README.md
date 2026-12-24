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

## Changes made by the avatar

The avatar can list, read and explain definitions, and create, copy, edit, archive or restore them. Every one of these writes waits for the owner, on the desktop or a paired phone, even when a standing rule allows plugin actions. The card shows the YAML diff, the commands that change and the issue types that gain or lose this pipeline as their default. Invalid YAML, a stale revision, a file edited outside Quirky or a default another pipeline holds is refused before the owner is asked, and checked again before saving. Runs already started keep their revision.

Agents and scripts that reach these tools through `quirky plugin call` can preview a change but can't edit, archive or restore a definition. They can still create one that starts nothing by default.

An explanation resolves agents, tiers, inputs and commands. It doesn't check whether a skill is installed or an agent is enabled, which is only known on the host when a stage starts.

## Run history and cost

A run keeps its definition version, stage times, attempts, checks, agents and decisions after it is stopped, switched or archived. Secrets are removed from check output before it is saved.

Cost comes from what each agent session reports. A session resumed in a later stage or run is counted once, and each stage gets what the session added while working on it. **Partial** means at least one session has not reported its cost, and **Cost unavailable** means none has; neither means zero. Agents that a workstream's coordinator starts itself are not recorded on the run, so those runs show no cost.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
