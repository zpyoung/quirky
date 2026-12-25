# Quirky Project Resources Plugin (`quirky.project-resources`)

First-party API 2 plugin that keeps links, tracker items, text snippets, files and folders with a
project or folder after its temporary workspaces are gone, and organizes them into ordered collections.
It stores references and the user's own text only. It never copies or changes the original, a
workspace's linked items or the `quirky reference` commands.

## Where records live

Records stay on the host that owns the project, in `project-resources.db` inside the plugin's profile
directory. Every row is keyed by host, approved project or folder, and an opaque ID.

The host's `records` contract isn't used. It partitions data by the plugin's whole set of granted
projects, so granting one more project would hide everything saved before, and it can't delete.

## Store versions

[`resources-db.ts`](./src/store/resources-db.ts) upgrades the file step by step when it is first opened.
All steps run in one transaction, so a failed upgrade leaves the older store as it was.

| Version | Adds                                                                       |
| ------- | -------------------------------------------------------------------------- |
| 1       | Resources and operation receipts                                           |
| 2       | Collections, memberships, the shared note, pins and text snippets          |
| 3       | What a path was, saved lines, live resources and items outside the project |
| 4       | The search index                                                           |
| 5       | Kept text and who may use a resource                                       |
| 6       | Links from resources and collections to work                               |

There is no downgrade. A plugin older than the file answers `unsupported_version` and writes nothing,
so updating the plugin again brings everything back. To go back for good, restore a copy of the profile
directory from before the upgrade. [`store-v1.sql`](./src/fixtures/store-v1.sql),
[`store-v2.sql`](./src/fixtures/store-v2.sql), [`store-v3.sql`](./src/fixtures/store-v3.sql),
[`store-v4.sql`](./src/fixtures/store-v4.sql) and [`store-v5.sql`](./src/fixtures/store-v5.sql) are the older files that the upgrade tests start from.

## Entry v4

[`resource-entry.ts`](./src/resource-entry.ts) defines the entry and
[`resource-entries-v4.json`](./src/fixtures/resource-entries-v4.json) has one example of each kind a
`target` can name.

- `id` is the catalog's own ID. It isn't a provider ID or the address of a live resource snapshot.
- `source` is what was saved. Its `kind` is `link`, `tracker`, `live`, `project-path`, `workspace-path`,
  `external-item`, `snippet`, `chat`, `artifact` or `record`.
- `user` is what the user called it. Renaming changes only this.
- `guidance` is the note that every collection shows: a description, an assumption, the source revision
  it describes, its author and when it was edited.
- `excerpt` is text the user picked with the source and chose to keep, or null.
- `visibility` is `people` or `agents`. Agents can't read saved resources yet, so it only records the
  user's choice.
- `provenance.capturedFrom` names the surface it was picked on: `page`, `chat`, `terminal`, `artifact` or
  `record`.
- `pinnedAt` puts it at the top of the full list.
- `revision` goes up with each edit.

A `project-path` means the same path in any checkout. A `workspace-path` means one exact worktree or
folder. Both hold relative paths only, with the `item` it was (`file` or `folder`) and the `lines` the
user selected, if any. Lines are kept as a start, an end and a digest, never as text. An
`external-item` is outside the project. It holds a name and a handle that only the owning host can
read. A `snippet` is up to 2,000 characters of plain text that can only
be shown and copied.

## Files and folders

The host's `fileReferences` contract does everything that touches a disk: it shows the chooser, checks
the real path against the project's workspaces on every call, and opens the item. This plugin never sees
contents, a listing or a path outside the project, and it doesn't use `workspaces:manage`. A folder is
one entry, and saving it grants nothing inside it.

"Save file or selection to Project Resources" takes the file open in the editor. If it has unsaved
changes, only the whole file is taken, because the selected lines may not match the file on disk.

`resources.check` returns a `state` for each file, and a `repair` the desktop app can offer:

| Repair         | When                                        | What it does                              |
| -------------- | ------------------------------------------- | ----------------------------------------- |
| `accept`       | The lines changed, or the file ends earlier | Keeps the current lines or the whole file |
| `any_checkout` | Its checkout is gone, but another has it    | Turns it into a `project-path`            |
| `choose`       | It is missing, replaced or leads outside    | Asks for the file or folder again         |
| `retry`        | Its disk isn't connected or didn't answer   | Checks again                              |

A repair keeps the entry's ID, name, notes and collections. Removing the project's grant stops all of
this at once.

Quirky versions without `fileReferences@1` or `editorLocation.range@1` refuse this plugin before it runs
and leave its data as it is. On a host without a window, files can be checked but not chosen or opened.

## Saving from other places

Someone can pick a web page, a chat message, a decision card, terminal text, an artifact, an issue or a
pipeline run where it is shown. The host holds that one thing as a versioned draft in memory and opens
this panel to review it. [`capture-review.js`](./src/ui/capture-review.js) is the review and
[`capture-commands.ts`](./src/capture-commands.ts) has its commands.

By default only a reference is saved and only people can use it. The review shows any text that came
with the draft, up to 2,000 characters, and saves it only when the user ticks the box. Nothing leads
back to terminal output, so it can only be saved as a snippet. It is never run. Cancelling drops the
draft, and nothing about it is stored or logged.

`captures.save` asks the host to check the source and the project again. For a `record` it also asks the
plugin that owns it, through `captures.resolve` version 1. A deleted source, a provider that is off or
has no access, and a draft that was replaced are all refused. Saving a source that is already here
returns the entry as it was and changes nothing.

A `chat` or an `artifact` holds a handle that only the owning host can read, like an `external-item`. A
`record` holds the plugin's key and its own type, ID and revision. `resources.open` asks for the source
again each time, so a link still works after a restart if its owner still has it.

## Identity

Tracker items use the same identity as a workspace's linked items, so one pull request saved from two
addresses is one entry. Web addresses match only when the URL standard says they are equal. Query,
fragment, trailing slash and scheme are kept.

A `live` source keeps another plugin's resource address exactly as the SDK defines it. The address
names one resource and grants nothing, so whoever opens it needs its own access each time. This plugin
stores no content, cursor or subscription. Its schema version doesn't affect whether two addresses are
the same entry. Nothing in the panel creates one yet.

## Collections

[`collection.ts`](./src/collection.ts) defines collections and memberships. A resource is in a
collection at most once. The membership holds why it matters there, an optional name and an optional
note, and no other collection shows them. The resource and its shared note stay when a workspace is
removed, a membership is removed or a collection is deleted.

A collection's `revision` covers its name, members and order. A membership's covers its text, so one
person can edit while another reorders.

`placements` lists the collections in the same project or folder that use the returned resources. It
never says that another project uses the same source.

## Links to work

[`association.ts`](./src/association.ts) defines a link from one resource or collection to one target: the
project, the folder, one of its worktrees or a Workstream. Both ends name their host, namespace, project
and ID. A link has its own purpose, note and `revision`, so one file can matter to several Workstreams for
different reasons. A subject and a target have at most one link. Linking them again answers `exists` and
changes nothing. One subject can have 50.

A link only records why something matters. It never adds a folder to a scope, claims a workspace, copies
a source or puts anything in a cleanup set, and removing one changes neither end.

The owner of a target decides whether it is there. The host's catalog answers for projects, folders and
worktrees. Workstreams answers for its records through `workstreams.list` version 1. `associations.list`
reports `active`, `stopped`, `closing`, `archived`, `missing` or `unavailable` for each link.
`unavailable` means that Workstreams is off, too old, not shared with the project or didn't answer, and
never that the target is gone. The link is kept in every case, so a Workstream that is reopened has it
again. Only an active or stopped Workstream can be linked.

A link never crosses projects. A resource that another project uses is saved and linked there on its own,
with that project's grant.

Workstreams can ask for its own links through four version 1 requests: `associations.list`,
`associations.candidates`, `associations.link` and `associations.unlink`. The host verifies each one, and
the project comes from that check and not from the input. Workstreams can only name its own records as
targets. A page has up to 20 summaries, so it fits in one answer. Each has `basis: 'linked'`. Nothing
records observed use or verified input today.

## Search and links

`resources.search` is the one query across projects, for the panel and for Quirky's command palette. It
keeps only the projects that are both granted to this plugin and allowed for the caller, then matches,
ranks and counts. A project the caller can't use looks the same as one with nothing in it.

It reads a rebuildable index of names, addresses, relative paths, snippets, shared notes and what
collections say. The index has no worktree keys or handles, and nothing reads what a resource points
to. Database triggers drop a resource's row when any of that text changes, and the next search adds it
again. Emptying `search_index` rebuilds all of it.

Every word of the query has to be there, without regard to case or accents. An exact name comes first,
then names that start with the query, other names, addresses, collection text, notes and snippets. Ties
go to the newest. `matches` holds up to three excerpts with the reason. A cursor belongs to one query and
one set of projects, so a lost grant makes it `invalid_cursor`.

`association` limits a search to one place: a `collection`, a `workspace`, or any kind a link can have as
its target, such as `{kind: 'workstream', id}`. A search in one Workstream finds what is linked to it and
what is in a collection linked to it. It never matches what another collection or link says.

`uses` names the first three collections and linked places of a resource, and `resources.backlinks` pages
through all of them. A place linked to the resource and to one of its collections counts once. Each has
`basis: 'curated'`, because someone put the resource there. This plugin can't see what agents used, so it
never reports an `observed` use. A worktree is named by its folder, and its `id` is that of the link,
because its key holds a path.

A `route` is a link to copy, such as `quirky://resources/res_…` or `quirky://resources/mem_…`. It holds a
random ID and no names. Following one is a search for it, which checks access at that moment, so a
removed resource and one in a project that isn't shared answer the same.

## Commands

All commands except `resources.search` need a `projectKey` the caller can use. Each call checks the caller and the current grant.
Every write also needs an `operationId`, and a change to an existing record needs its `id` and
`expectedRevision`.

| Command                | Other input                                                        | Result                                                      |
| ---------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------- |
| `resources.list`       | `limit?`, `cursor?`, `only?`                                       | `{items, placements, associations, nextCursor}`             |
| `resources.search`     | `query`, `projectKeys?`, `association?`, `limit?`, `cursor?`       | `{items, total, nextCursor}`                                |
| `resources.backlinks`  | `id`, `limit?`, `cursor?`                                          | `{items, total, nextCursor}`                                |
| `resources.save`       | `target`, `label?`, `addTo?`                                       | `{status, entry}`, `saved` or `exists`                      |
| `resources.rename`     | `label`                                                            | `{status, entry}`                                           |
| `resources.annotate`   | `description`, `assumption`, `sourceRevision`                      | `{status, entry}`                                           |
| `resources.pin`        | `pinned`                                                           | `{status, entry}`                                           |
| `resources.share`      | `visibility`                                                       | `{status, entry}`                                           |
| `captures.review`      | `captureId`                                                        | `{draft}`                                                   |
| `captures.save`        | `captureId`, `title`, `purpose`, `visibility`, `keepText`, `addTo` | `{status, entry}`, `saved` or `exists`                      |
| `resources.unlink`     | `confirmedMemberships?`, `confirmedAssociations?`                  | `{status, id}`                                              |
| `resources.relink`     | `target`, a file or folder                                         | `{status, entry}`                                           |
| `resources.check`      | `ids`, up to 50                                                    | `{states}`                                                  |
| `resources.open`       | `id`, `workspaceKey?`                                              | `{opened, state, reason}`                                   |
| `files.pick`           | `operationId`, `item`                                              | `{status, target?, checkout?}`                              |
| `files.describe`       | `workspaceKey`, `path`, `lines?`                                   | `{target, checkout}`                                        |
| `collections.list`     |                                                                    | `{items, workstreams}`                                      |
| `collections.read`     | `id`, `limit?`, `cursor?`, `only?`                                 | `{collection, items, placements, associations, nextCursor}` |
| `collections.create`   | `name`                                                             | `{status, collection}`                                      |
| `collections.rename`   | `name`                                                             | `{status, collection}`                                      |
| `collections.delete`   | `confirmedAssociations?`                                           | `{status, id}`                                              |
| `collections.add`      | `members`                                                          | `{status, collection, memberships}`                         |
| `memberships.update`   | `purpose`, `label`, `note`                                         | `{status, membership}`                                      |
| `memberships.move`     | `after`, the collection's `expectedRevision`                       | `{status, collection}`                                      |
| `memberships.remove`   |                                                                    | `{status, id}`                                              |
| `associations.list`    | `subject`, `limit?`, `cursor?`                                     | `{items, total, nextCursor}`                                |
| `associations.targets` |                                                                    | `{places, workstreams}`                                     |
| `associations.link`    | `subject`, `target`, `purpose`, `note`                             | `{status, association}`, `linked` or `exists`               |
| `associations.update`  | `purpose`, `note`                                                  | `{status, association}`                                     |
| `associations.unlink`  |                                                                    | `{status, id}`                                              |
| `associations.open`    | `id`, of a link to a Workstream                                    | `{opened, state}`                                           |

Results are `{ok: true, value}` or `{ok: false, code, message}`. A stale `expectedRevision` returns
`revision_conflict` with the `current` record and writes nothing. Repeating an `operationId` applies
nothing again for 30 days, returns the first outcome with the record as it is now, and never restores a
removed entry.

`resources.unlink` also removes the resource from every collection and removes its links. If it is in a
collection that `confirmedMemberships` doesn't name, or has a link that `confirmedAssociations` doesn't
name, it returns `placements_changed` with the full lists and removes nothing. `collections.delete` checks
the collection's own links the same way. `collections.add` adds every member or none. `resources.save` with `addTo` saves and adds
together or does neither.

Paired devices can search, list, read and copy, and see links and whether a saved file is still there. Only the owning
host's desktop app can write, choose and open files, or review something to save.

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
