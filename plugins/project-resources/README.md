# Quirky Project Resources Plugin (`quirky.project-resources`)

First-party API 2 plugin that keeps links, tracker items and other references with a project or
folder after its temporary workspaces are gone. It stores references only. It never opens, copies or
changes the original, a workspace's linked items or the `quirky reference` commands.

## Where records live

Records stay on the host that owns the project, in `project-resources.db` inside the plugin's profile
directory. Every row is keyed by host, approved project or folder, and an opaque ID.

The host's `records` contract isn't used. It partitions data by the plugin's whole set of granted
projects, so granting one more project would hide everything saved before, and it can't delete.

## Entry v1

[`resource-entry.ts`](./src/resource-entry.ts) defines the entry and
[`resource-entries-v1.json`](./src/fixtures/resource-entries-v1.json) has one example of each kind.

- `id` is the catalog's own ID. It isn't a provider ID or the address of a live resource snapshot.
- `source` is what was saved. Its `kind` is `link`, `tracker`, `live`, `project-path` or `workspace-path`.
- `user` is what the user wrote. Renaming changes only this.
- `revision` goes up with each edit.

A `project-path` means the same path in any checkout. A `workspace-path` means one exact worktree or
folder. Both hold relative paths only.

Tracker items use the same identity as a workspace's linked items, so one pull request saved from two
addresses is one entry. Web addresses match only when the URL standard says they are equal. Query,
fragment, trailing slash and scheme are kept.

A `live` source keeps another plugin's resource address exactly as the SDK defines it. The address
names one resource and grants nothing, so whoever opens it needs its own access each time. This plugin
stores no content, cursor or subscription. Its schema version doesn't affect whether two addresses are
the same entry. Nothing in the panel creates one yet.

## Commands

All commands need a `projectKey` the caller can use. Each call checks the caller and the current grant.

| Command            | Input                                            | Result                                 |
| ------------------ | ------------------------------------------------ | -------------------------------------- |
| `resources.list`   | `limit?`, `cursor?`                              | `{items, nextCursor}`, newest first    |
| `resources.save`   | `operationId`, `target`, `label?`                | `{status, entry}`, `saved` or `exists` |
| `resources.rename` | `operationId`, `id`, `expectedRevision`, `label` | `{status, entry}`                      |
| `resources.unlink` | `operationId`, `id`, `expectedRevision`          | `{status, id}`                         |

Results are `{ok: true, value}` or `{ok: false, code, message}`. A stale `expectedRevision` returns
`revision_conflict` with the `current` entry and writes nothing. Repeating an `operationId` returns the
first result for 30 days and never restores a removed entry.

Paired devices can list. Only the owning host's desktop app can write.

Addresses with credentials, signed links and schemes other than `http` and `https` are refused. The
error never repeats the value.

## Independent build and verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json > release.json
node --test release.test.mjs
```
