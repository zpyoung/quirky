# Quirky Pipelines Plugin (`quirky.pipelines`)

First-party API 2 plugin owning Pipeline definitions, visual and YAML editors, revision history, execution state machine, isolated gate verification, one-off runs, run history, and cost attribution.

## Breaking Upgrade Notes

- Native Pipelines, one-off runs, and run history are removed with **no backward compatibility** or automatic migration.
- Finish or stop active native runs and export any valuable custom YAML definitions before upgrading.
- Existing native files and user workspaces are left untouched.
- You may explicitly open/import a YAML file through the editor to validate it against the new schema. Imported text is never auto-executed.

## Stage Agent Launches

A stage's launch is saved before it is sent and settled together with the session it binds. An unanswered
launch is sent again unchanged, under the same operation ID, and shows as unconfirmed until it is answered.
A one-off agent passes the `launch` ID from its brief to `stage_advance` and `stage_verdict`.
`operations.get` version 2 adds `launch` to a committed run; version 1 is unchanged. See
[recovery guarantees](../../docs/reference/recovery-guarantees.md).

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
