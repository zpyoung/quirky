# Quirky Project Resources Plugin (`quirky.project-resources`)

First-party API 2 plugin that keeps links, tracker items, text snippets and other references with a
project or folder after its temporary workspaces are gone, and organizes them into ordered collections.
It stores references and the user's own text only. It never opens, copies or
changes the original, a workspace's linked items or the `quirky reference` commands.

## Where records live

Records stay on the host that owns the project, in `project-resources.db` inside the plugin's profile
directory. Every row is keyed by host, approved project or folder, and an opaque ID.

The host's `records` contract isn't used. It partitions data by the plugin's whole set of granted
projects, so granting one more project would hide everything saved before, and it can't delete.

## Store versions

[`resources-db.ts`](./src/store/resources-db.ts) upgrades the file step by step when it is first opened.
All steps run in one transaction, so a failed upgrade leaves the older store as it was.

| Version | Adds                                                              |
| ------- | ----------------------------------------------------------------- |
| 1       | Resources and operation receipts                                  |
| 2       | Collections, memberships, the shared note, pins and text snippets |

There is no downgrade. A plugin older than the file answers `unsupported_version` and writes nothing,
so updating the plugin again brings everything back. To go back for good, restore a copy of the profile
directory from before the upgrade. [`store-v1.sql`](./src/fixtures/store-v1.sql) is a version 1 file
that the upgrade test starts from.

## Entry v2

[`resource-entry.ts`](./src/resource-entry.ts) defines the entry and
[`resource-entries-v2.json`](./src/fixtures/resource-entries-v2.json) has one example of each kind.

- `id` is the catalog's own ID. It isn't a provider ID or the address of a live resource snapshot.
- `source` is what was saved. Its `kind` is `link`, `tracker`, `project-path`, `workspace-path` or
  `snippet`.
- `user` is what the user called it. Renaming changes only this.
- `guidance` is the note that every collection shows: a description, an assumption, the source revision
  it describes, its author and when it was edited.
- `pinnedAt` puts it at the top of the full list.
- `revision` goes up with each edit.

A `project-path` means the same path in any checkout. A `workspace-path` means one exact worktree or
folder. Both hold relative paths only. A `snippet` is up to 2,000 characters of plain text that can only
be shown and copied.

Tracker items use the same identity as a workspace's linked items, so one pull request saved from two
addresses is one entry. Web addresses match only when the URL standard says they are equal. Query,
fragment, trailing slash and scheme are kept.

## Collections

[`collection.ts`](./src/collection.ts) defines collections and memberships. A resource is in a
collection at most once. The membership holds why it matters there, an optional name and an optional
note, and no other collection shows them. The resource and its shared note stay when a workspace is
removed, a membership is removed or a collection is deleted.

A collection's `revision` covers its name, members and order. A membership's covers its text, so one
person can edit while another reorders.

`placements` lists the collections in the same project or folder that use the returned resources. It
never says that another project uses the same source.

## Commands

All commands need a `projectKey` the caller can use. Each call checks the caller and the current grant.
Every write also needs an `operationId`, and a change to an existing record needs its `id` and
`expectedRevision`.

| Command              | Other input                                   | Result                                        |
| -------------------- | --------------------------------------------- | --------------------------------------------- |
| `resources.list`     | `limit?`, `cursor?`                           | `{items, placements, nextCursor}`             |
| `resources.save`     | `target`, `label?`, `addTo?`                  | `{status, entry}`, `saved` or `exists`        |
| `resources.rename`   | `label`                                       | `{status, entry}`                             |
| `resources.annotate` | `description`, `assumption`, `sourceRevision` | `{status, entry}`                             |
| `resources.pin`      | `pinned`                                      | `{status, entry}`                             |
| `resources.unlink`   | `confirmedMemberships?`                       | `{status, id}`                                |
| `collections.list`   |                                               | `{items}`                                     |
| `collections.read`   | `id`, `limit?`, `cursor?`                     | `{collection, items, placements, nextCursor}` |
| `collections.create` | `name`                                        | `{status, collection}`                        |
| `collections.rename` | `name`                                        | `{status, collection}`                        |
| `collections.delete` |                                               | `{status, id}`                                |
| `collections.add`    | `members`                                     | `{status, collection, memberships}`           |
| `memberships.update` | `purpose`, `label`, `note`                    | `{status, membership}`                        |
| `memberships.move`   | `after`, the collection's `expectedRevision`  | `{status, collection}`                        |
| `memberships.remove` |                                               | `{status, id}`                                |

Results are `{ok: true, value}` or `{ok: false, code, message}`. A stale `expectedRevision` returns
`revision_conflict` with the `current` record and writes nothing. Repeating an `operationId` applies
nothing again for 30 days, returns the first outcome with the record as it is now, and never restores a
removed entry.

`resources.unlink` also removes the resource from every collection. If it is in one that
`confirmedMemberships` doesn't name, it returns `placements_changed` with the full list and removes
nothing. `collections.add` adds every member or none. `resources.save` with `addTo` saves and adds
together or does neither.

Paired devices can list, read and copy. Only the owning host's desktop app can write.

Addresses with credentials, signed links and schemes other than `http` and `https` are refused, and so
is any text with a known credential format. The error never repeats the value.

## Independent build and verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json > release.json
node --test release.test.mjs
```
