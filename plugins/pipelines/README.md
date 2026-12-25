# Quirky Pipelines Plugin (`quirky.pipelines`)

First-party API 2 plugin owning Pipeline definitions, visual and YAML editors, revision history, execution state machine, isolated gate verification, one-off runs, run history, and cost attribution.

## Breaking Upgrade Notes

- Native Pipelines, one-off runs, and run history are removed with **no backward compatibility** or automatic migration.
- Finish or stop active native runs and export any valuable custom YAML definitions before upgrading.
- Existing native files and user workspaces are left untouched.
- You may explicitly open/import a YAML file through the editor to validate it against the new schema. Imported text is never auto-executed.

## Live Runs

`run`, `run-status` and `run-stage` let a declared consumer follow a run through `liveResources@1`. They are opt-in next to the v1 `runs.*` routes, and they only read. [The SDK guide](../../docs/readme/plugin-sdk.md#reading-pipeline-runs) lists their keys and records.

- SQLite triggers move a run's position in the commit that changes it. There is one position with costs and one without, so `run-status` shows no sign of a cost change.
- The background job reads new usage every minute, then one page of old usage, to find corrections to samples that were already read. Following a run never reads usage.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
