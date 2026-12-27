# Quirky Project Resources Plugin (`quirky.project-resources`)

First-party API 2 plugin that keeps links, tracker items, text snippets, files and folders with a
project or folder after its temporary workspaces are gone, and organizes them into ordered collections.
It stores references and the user's own text, and an [exact copy](#exact-copies) of an item only when
the user asks for one. It never changes the original, a workspace's linked items or the
`quirky reference` commands.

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
| 7       | Bindings, everything they replaced, and what the last check found          |
| 8       | The order and shelf of pins, and each project's handoff note and layout    |
| 9       | Work started from resources, and which ones it was started from            |
| 10      | Workspace presets, what each step holds in a workspace, and their runs     |
| 11      | Exact copies of resources, and which loops and runs opened them            |
| 12      | Per-task agent policies, and agent-suggestion drafts awaiting review       |

There is no downgrade. A plugin older than the file answers `unsupported_version` and writes nothing,
so updating the plugin again brings everything back. To go back for good, restore a copy of the profile
directory from before the upgrade. [`store-v1.sql`](./src/fixtures/store-v1.sql),
[`store-v2.sql`](./src/fixtures/store-v2.sql), [`store-v3.sql`](./src/fixtures/store-v3.sql),
[`store-v4.sql`](./src/fixtures/store-v4.sql), [`store-v5.sql`](./src/fixtures/store-v5.sql),
[`store-v6.sql`](./src/fixtures/store-v6.sql), [`store-v7.sql`](./src/fixtures/store-v7.sql),
[`store-v8.sql`](./src/fixtures/store-v8.sql), [`store-v9.sql`](./src/fixtures/store-v9.sql) and
[`store-v10.sql`](./src/fixtures/store-v10.sql) and [`store-v11.sql`](./src/fixtures/store-v11.sql) are the older files that the upgrade tests
start from.

## Entry v5

[`resource-entry.ts`](./src/resource-entry.ts) defines the entry and
[`resource-entries-v5.json`](./src/fixtures/resource-entries-v5.json) has one example of each kind a
`target` can name.

- `id` is the catalog's own ID. It isn't a provider ID or the address of a live resource snapshot.
- `source` is what was saved. Its `kind` is `link`, `tracker`, `live`, `project-path`, `workspace-path`,
  `external-item`, `snippet`, `chat`, `artifact` or `record`.
- `binding` says which source this is for the entry: its own `revision`, the `sourceRevision` it was
  bound to and `boundAt`.
- `user` is what the user called it. Renaming changes only this.
- `guidance` is the note that every collection shows: a description, an assumption, the source revision
  it describes, its author and when it was edited.
- `excerpt` is text the user picked with the source and chose to keep, or null.
- `visibility` is `people` or `agents`. Work can only be started from a resource that is for `agents`.
  Agents can't read saved resources by themselves.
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

Quirky versions without `fileReferences@1` or `editorLocation.range@1` refuse this plugin before it runs
and leave its data as it is. On a host without a window, files can be checked but not chosen or opened.

## Health and repairs

[`source-health.ts`](./src/source-health.ts) defines what is known about each source. The panel asks when
it is opened or refreshed, and "Check all" goes through the whole project. Nothing is watched, and no
address is ever fetched.

| State          | Means                                                                              |
| -------------- | ---------------------------------------------------------------------------------- |
| `current`      | It is there, and the same as before if there was a revision to compare             |
| `changed`      | It says something else, or something else is in its place                          |
| `missing`      | Its owner answered that it isn't there                                             |
| `ambiguous`    | More than one checkout has it                                                      |
| `inaccessible` | It leads outside the grant, is on another computer, or its plugin is off           |
| `superseded`   | Its plugin named the record that replaced it                                       |
| `offline`      | Its disk or its workspace didn't answer                                            |
| `unknown`      | Nobody could tell, such as when a provider failed or for a kind that can't be read |

Each one comes with a `reason`, `coverage` (`revision`, `presence` or `none`), the `observedRevision` and
`checkedAt`. A host or provider that doesn't answer never makes something `missing`. A provider that
answers that a record is gone does. Links, tracker items, chats, artifacts and live resources can't be
checked without fetching or opening them, so they stay `unknown` with the reason `not_checkable`.

The host recognizes a file by its identity on disk, so a renamed one in the same checkout is followed by
itself on the desktop. A paired device never moves a binding. Anything less certain changes nothing until
the user answers a question that names every collection and link it affects, also the links of those
collections:

| Repair         | When                                                | What it does                         |
| -------------- | --------------------------------------------------- | ------------------------------------ |
| `accept`       | It changed where it was                             | Binds to the current revision        |
| `follow`       | The original was renamed and another took its place | Binds to the original's new path     |
| `successor`    | The record was superseded                           | Binds to the record that replaced it |
| `any_checkout` | Its checkout is gone, but another has it            | Turns it into a `project-path`       |
| `choose`       | It is missing, replaced or leads outside            | Asks for the file or folder again    |
| `retry`        | Nobody could tell                                   | Asks again, also a failing provider  |

`resources.relink` names what the user was shown, as `{kind: 'current', observed}`, `{kind: 'moved', path}`
or `{kind: 'successor', id}`, or a new file `target`. It checks the source again first. If that differs, it
answers `source_changed` and writes nothing. It also needs the `expectedRevision` and every use confirmed,
like a removal.

Each repair makes a new `binding.revision` and keeps the entry's ID, name, notes, collections and links.
[`binding-store.ts`](./src/store/binding-store.ts) keeps every source it replaced, and a database trigger
refuses to change one. Work that must stay on what it used should save the resource's ID with its
`binding.revision`. `resources.bindings` answers what that was, also after a relink.

[`record-check.ts`](./src/record-check.ts) asks each plugin about its records with at most two reads open,
over every check in this worker. Two failures in a row end the reads for that provider, and it is left
alone for 30 seconds, then twice as long each time up to ten minutes. The others go on. Every resource
gets a row with `checked`. It is false when nobody answered now, even if an earlier check found
something, so a partial result is never shown as a whole one. `resources.refresh` does up
to 50 resources for each call, and the panel stops asking when the user stops it or shows another project.
Losing the grant ends a check and stores nothing.

When a resource with a linked Workstream changes, is gone, is superseded or points somewhere else,
[`owner-notices.ts`](./src/owner-notices.ts) sends Workstreams `resources.changed` version 1 with the
reason, both revisions and the binding. Each change is sent until Workstreams takes it once. What it means
for the work is up to its owner. Nothing here marks a requirement or evidence as invalid.

## Saving from other places

Someone can pick a web page, a chat message, a decision card, terminal text, an artifact, an issue, a
pipeline run or a saved view where it is shown. The host holds that one thing as a versioned draft in
memory and opens this panel to review it. [`capture-review.js`](./src/ui/capture-review.js) is the review
and [`capture-commands.ts`](./src/capture-commands.ts) has its commands.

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
records observed use or verified input today. Workstreams sends `forPairedDevice` with `associations.list`
when a paired device will read the answer, which then leaves out host paths and what was checked, as
this plugin's own answers do.

## Starting work

Someone can start work from up to 20 resources: a task, a read-only investigation, a loop or a Workstream.
Nothing starts without two steps on the computer that owns the project. `starts.plan` saves a draft and
answers with exactly what would be sent. `starts.confirm` sends it, once, with the digest of that draft.

| Target          | What confirming does                                        | It counts as started when                                    |
| --------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| `task`          | Launches one agent with `sessions.launch`                   | The host's record of the launch holds a session              |
| `investigation` | The same, with Claude in a terminal in Plan mode            | The same                                                     |
| `loop`          | Fills in New loop with `sessions.draftLoop`. Nothing runs   | Someone pressed Start loop, and the host recorded the loop   |
| `workstream`    | Asks Workstreams for one, with `work.createFromResources` 1 | Workstreams saved it. Its coordinator is reported on its own |

Plan mode is Claude's own setting, and nothing here enforces it. Quirky can't tell the permissions of every
agent, and shows `own-settings` for those.

[`start-prompt.ts`](./src/start-prompt.ts) writes the prompt once, during the plan. After the goal comes one
JSON line for each resource: its ID, title, kind, revision, address or relative path, and line numbers. Its
saved text is only added when the user ticks it. A path on this computer, a worktree key, a handle, a line
digest and a note are never sent, and neither is what a file or page holds. A prompt over 32,768 characters or a
request over 64 KB is refused as `start_too_large`, and never cut.

A resource that is only for people is refused as `people_only`, and an item outside the project as
`start_unavailable`. A `workspace-path` only works in its own workspace. A `project-path` is looked at in the
workspace where the agent would start, because another checkout can have another version of it.

Confirming checks everything again: the grant, the workspace, the agent and its permissions, and each
resource's revision, binding, visibility and health. A difference ends the draft with `start_changed`, so
changing it back doesn't help. Taking the project back from this plugin ends every draft in it too, also when
nobody pressed anything before it was given back. If nobody could tell, it answers `start_unavailable` and the
draft stays. A draft lasts 10 minutes, or 30 for a loop. The host asks `loops.verifyDraft` version 1 for the same checks right before
New loop starts its agent.

The operation ID is `start:` and the digest, so every retry names the same request. When an answer is lost,
the start is `unknown`, and `starts.check` only asks its owner what became of it. It can be sent again only when
the owner says that it has nothing of it, between one minute and one day after it was sent, while the draft is
still valid. That state is `not_found`. The others are `draft`, `sending`, `opened`, `applied`, `refused` and
`canceled`. `applied` says that work was started, never that it still runs.

A start that was confirmed shows up in the `uses` of its resources, as `session` or `loop` with the name of its
place. A Workstream is linked with the purpose "Started from this" instead, or shown like the others when a
resource already has 50 links. A start that the host stopped again is in no `uses`. What was sent is deleted
once the start is settled. Drafts that ended are deleted after 30 days.

### In the panel

**Start work** in the toolbar takes the place of the list and holds three things:

- The choices: resources, what to start, the goal, the workspace and the agent. Whatever can't be used says
  why. **Let agents use this** shares a resource that is only for people, here or in its row.
- The preview: everything that was frozen, the exact prompt, the permissions the agent would start with and
  what confirming does. Codex gets its own text for `ask`, because its sandbox lets it change files in its
  workspace without asking.
- The history of what was planned or started, with **Check**, **Open again**, **Send again**, **Open** and
  **Cancel** where they apply. **Send again** shows the frozen preview first.

A lost answer to a confirm reads as "Asked to start. Waiting for an answer." While the panel shows a start that
its owner may still answer about, it calls `starts.check` after 5, 10, 20, 40 and 60 seconds, and then every
minute up to 10 minutes, or until its draft is too old for a loop that waits in New loop. An `unknown` start waits for **Check**. When something changed after the preview, the
choices stay and the panel asks for a new one.

A paired device has **Started work** instead. It lists the kind, the place, the time and the state of each
start, and has no way to start, check or cancel one.

This needs `sessions:manage`, so everyone who had the plugin before is asked to allow it again.

## Exact copies

`inputs.freeze` copies the text of a resource as it is at that moment, for work that must get exactly
that text. Only a resource that agents can use is copied, and only from the desktop app of the owning host.

| Resource                                        | Text                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| File, lines or folder in a project or workspace | What the host's source snapshot of the working files reads          |
| Snippet, or a chat or artifact with kept text   | The text that is stored                                             |
| Issue or decision of `quirky.issues`            | What that plugin's `captures.export` answers                        |
| Anything else                                   | None. It answers `copy_reference_only`, and no other owner is asked |

A copy holds up to 24,000 characters and 40,000 bytes, counted with the `| ` that marks each line for a
worker. A larger one is refused and never cut. So is text that holds a known credential format, isn't plain
text, or changed while it was read. A Git file also records its commit and whether it
differed from it, or that nobody could tell.

A folder becomes one text with a heading before each file, which gives its path and how many lines follow.
When files can't be copied, the answer is `partial_source` with `omitted`, the count for each reason. Nothing
is saved until the user agrees to that number in `accept`. Files that Git ignores don't count. When more than
one checkout has a project file and `workspaceId` names none, the answer is `choose_checkout` with `checkouts`.

Text picked from a chat, an artifact or a terminal is cut after 2,000 characters when it is saved.
`provenance.excerptShortened` notes whether that left something out, and `source.keptText` of a copy is then
`start`. It is `unknown` for text that an earlier release saved. The panel says so for both.

A copy keeps the name its resource had. A snippet without a label is called "Text snippet", because its name is
its own text, which would outlast the copy and reach paired devices.

Each copy has a `revision` and a `digest` over a random salt and the text, so a digest can't confirm a guess at
a short text. The same content of the same source is one copy, and copying it again keeps it for longer. Any
other content is a new copy, and the earlier one stays as it was.

A copy lasts 90 days, and a project holds up to 200. It stays when its resource is removed. It is withdrawn for
good when the resource is kept to people or the project is taken back from this plugin. After its last day
nobody gets the text, and the next time the store is opened it is erased. Deleting a copy erases it at once.
The digests stay in both cases.

Loops and Pipelines name a copy by its ID, revision and digest, and ask for it through two requests. The app
asks as the owner's desktop, for one project. A plugin needs to be a named consumer that the host confirms.
Anyone else gets `scope_denied`, and so do agents and paired devices.

| Request         | Input                                                    | Value                                                                                                 |
| --------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `inputs.open@1` | `id`, `revision`, `digest`, `use: {kind, placeId, name}` | `{status: "ok", revision, digest, salt, label, completeness, text}`, or a `status` that says why not  |
| `inputs.list@1` | `limit?` up to 25, `cursor?`                             | `{items, total, nextCursor}`: what can be opened now, with an `origin` that names no path, never text |

The other states are `expired`, `deleted`, `withdrawn`, `mismatch` and `missing`. A copy of another project is
`missing`. The digest is the SHA-256 of the salt, a NUL and the text, so the consumer can check what it got.
`completeness` is `partial` when files or part of the picked text were left out, `unknown` when nobody noted it,
and otherwise null. The worker is told. It is also told when the text has CRLF or CR line endings, because a
terminal can change those while the text is typed in.

`inputs.open` notes the loop or run as one that opened the copy, at most once an hour. That says who asked, not
that an agent got the text. A copy with less than 60 days left is then kept for 90 more.

A paired device sees the name, dates and state of a copy, and how many loops and runs opened it. It never gets
the text, a digest, a revision or where the copy came from.

In the panel, a row that can be copied has **Save exact copy**, which shows the saved text at once, and **Exact
copies**. **All exact copies**, below the resources of a project, also lists those whose resource was removed.
Each copy says where it came from, how long it is kept, which loops and runs opened it, and what a folder was
copied without. **Keep to people** asks first when it would end one. A paired device can only read the list.

Copying files needs `sourceSnapshots:read`, so everyone who had the plugin before is asked to allow it again.

## Workspace presets

A preset is a named, ordered list of saved resources, blank terminals and agents that belong together, such as
everything for a release review. It is opened in one workspace: the folder itself or any worktree of the
project. Opening it never changes the layout, closes a tab, or runs a setup hook, a default tab or a command.

[`workspace-preset.ts`](./src/workspace-preset.ts) defines what is saved: up to 20 steps, each `required` or
not, with a resource's ID, a terminal's title, or an agent and its target. An unknown field is refused, so a
command, a goal, an environment or a path never gets in. A project can have 50 presets.

| Step                      | What opening does                                            |
| ------------------------- | ------------------------------------------------------------ |
| A file                    | Finds its tab in any split of the workspace, or adds one     |
| A link or a tracker item  | Finds the page in the workspace, or adds a browser tab       |
| A dashboard or saved view | Is shown in the panel, because it has no tab                 |
| A terminal                | Waits. `presets.startTerminal` starts one blank shell        |
| An agent                  | Waits. `starts.plan` and `starts.confirm` start it, as above |

`presets.preview` changes nothing and says what each step would do now: `reuse`, `open`, `show`, `skipped`,
`missing` or `permission`, with a reason. `presets.open` gets the `digest` of that preview and works everything
out again. Any difference that the person hasn't seen answers `preset_changed`. A tab that was opened or closed
in the meantime isn't one. A required step that is missing or skipped answers `preset_blocked`, and a workspace
that was never opened `workspace_not_opened`. None of them opens or saves anything.

**One tab, shell or agent for each step.** A _slot_ holds the one operation or start that a step stands for in
one workspace, and every run reads it. It is saved before the host is asked, and the host makes the same tab for
the same operation, so a double click, a second run and a retry after a lost answer all find what is there.
Slots stay for 30 days after their preset was deleted. The newest 10 runs of a preset in a workspace are kept.

**After an interruption** a step is `pending` when it was never tried and `unknown` when its answer was lost.
`presets.resume` without a step opens the pending ones and only looks for the unknown ones. With a `stepId` it
tries that one again: a tab under the same operation, a terminal only for a day after it was first asked for.
Nothing goes on by itself after a restart. A command stops before its 30 seconds are over and answers
`isComplete: false`, and only the panel that opened the preset then goes on.

**Before anything is sent**, by `presets.open`, `presets.resume`, `presets.startTerminal` or `starts.confirm`,
the preset, its revision, the workspace, the project's approval and every required step are checked again
([`preset-gate.ts`](./src/preset-gate.ts)). A terminal or an agent also waits until every required tab is open.
Each claim reads the store once more, so a required resource that was deleted or repointed in the meantime stops
what is left. Tabs that opened before that stay, and are saved with the run.
A start that was planned for a preset and fails this is `canceled` and sends nothing. The link to a preset
approves nothing: the person still reviews the start.

A page can redirect. Its tab is then known by its operation and reported as `elsewhere`, and a second one is
only opened when someone asks for it with `choice: 'open'`.

Presets are saved and opened on the computer that has the project. A paired device can list them, choose a place
and preview, and gets a handle for each place in place of its key, which would hold a path. Terminals and agents
aren't started on an SSH host, and its files are skipped. This needs `workspaceTabs:open`.

### In the home

**Presets** is above the pins ([`workspace-presets.js`](./src/ui/workspace-presets.js)). It shows one of these at
a time, and a problem with the presets never hides the rest of the home:

- The list, with **Open preset**, **Edit** and **Delete**. Deleting names each terminal and agent that may still
  be open. An opening that was interrupted has **Continue**.
- The form. An entry gets a new step ID when its agent or its way to start changes, because an earlier agent
  would stand for it otherwise. A conflict keeps what was typed and saves over the newer revision only when
  asked again.
- The preview, for the workspace that the panel was opened from when that is known.
- The results. The panel calls `presets.resume` by itself while `isComplete` is false, unless a call got no
  further. Each terminal has its own question.

**Review start** opens **Start work** for one agent. The preset gives the workspace, the agent and the way to
start, which can't be changed there. Its resources that agents can use are chosen, without their saved text, and
the goal is empty. `starts.plan` needs at least one resource, so an agent of a preset without one waits until
someone chooses a resource.

A paired device has the list and the preview, and no control that changes, opens or continues anything.

## Project home

Each approved project or folder has one home. Its row in the sidebar opens this panel with the slot
`project-home`, the resource ID `home` and the `projectKey`, also when no workspace is open. The project's
menu opens it through `project-home-menu`.

[`project-home.ts`](./src/project-home.ts) defines what a home keeps, and nothing else about it is stored:

- the order of the pins, and a shelf for each: `pins`, `documentation`, `dashboards` or `snippets`. Without a
  chosen one, [`usualShelf`](./src/project-home.ts) goes by what the resource is.
- the handoff note: a last outcome and a next step of up to 2,000 characters each. Only the note's form
  changes it. No agent and no run writes one.
- the layout: compact or not, which parts are collapsed, and `updates: "off"` when the pins shouldn't update
  by themselves.

The order and the note each have their own revision, so moving a pin never refuses someone's note.

`home.read` answers from this store alone, so the pins and the note are there before anyone else is asked.
The panel then reads each part that isn't collapsed with `home.section`, two at a time:

| Part          | Owner                                                                            | Opens             |
| ------------- | -------------------------------------------------------------------------------- | ----------------- |
| `decisions`   | The host's `projectActivity`                                                     | What asked for it |
| `workstreams` | Workstreams, `workstreams.list` version 1                                        | The Workstream    |
| `sessions`    | The host's `projectActivity`                                                     | The session       |
| `runs`        | Pipelines, `runs.recent` version 1, and its `run-delivery` resource for each run | The run or output |

Each answer has up to 10 `items`, the `total`, `checkedAt` and a `state`. `partial` means that something
couldn't be told. `unavailable` means that the owner is off, has no access to the project, failed or took more
than 8 seconds, and never that there is nothing. An answer isn't stored, and a failed one replaces the one
before it. Changing the project drops what is still waiting and ignores late replies. These parts aren't watched,
so the panel says when it asked and has a Refresh button.

A run that finished only says that it ended. "Verified" comes from Pipelines, and the panel stops showing it
as current when `validUntil` has passed.

`home.open` asks the owner again and shows the item there. The home never answers a decision, starts work or
changes a task.

### Pins that stay current

A pinned pipeline run and a pinned view from Run History show their state in the home.
[`live-binding.ts`](./src/live-binding.ts) works out from the saved reference what to read, so nothing about it
is stored: no field of the run, no subscription and no definition of a view. Any other pin stays as it was saved,
and a live resource of a type or version that this plugin can't read says so.

| Pin  | Reads                                              | Follows                                                |
| ---- | -------------------------------------------------- | ------------------------------------------------------ |
| Run  | Pipelines' `run-delivery`, version 1               | The same resource                                      |
| View | `resourceViews.open`, by the saved resource's `id` | The view's sources, only to know when to open it again |

The panel follows a pin through [`@quirky/plugin-sdk/resource-follower`](../../docs/readme/plugin-sdk.md#moving-an-existing-panel)
while the pin is on screen, and releases it when the pin is scrolled away, collapsed or removed, the panel is
hidden, or the project changes. Two homes with the same run share one read of its plugin. A paired device has its own.

- When a pin can't be followed, or someone turned "Keep pins updated" off, the panel reads it once with
  `live.read` or `live.view`, says so and offers Refresh. What was read is dropped after 5 minutes.
- Refresh, and opening the home again, open every pinned view on screen again. Otherwise a view that was
  changed or removed in Saved views stays for up to 5 minutes, unless its sources change first.
- While the connection is down, the last state stays with "Reconnecting" until it expires. Lost access clears it at once.
- Each pin says when it was checked, the revision of each source, and what was withheld or missing. As shipped,
  Pipelines doesn't share costs with this plugin. A state this version doesn't know reads "Can't tell how this
  run is going", never as running or finished.

The pin, its name, its notes and its place stay when its plugin is off or its view was removed.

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

`uses` names the first three collections, linked places and starts of a resource, and `resources.backlinks` pages
through all of them. A place linked to the resource and to one of its collections counts once. Each has
`basis: 'curated'`, because someone put the resource there. This plugin can't see what agents used, so it
never reports an `observed` use. A worktree is named by its folder, and its `id` is that of the link,
because its key holds a path.

A `route` is a link to copy, such as `quirky://resources/res_…` or `quirky://resources/mem_…`. It holds a
random ID and no names. Following one is a search for it, which checks access at that moment, so a
removed resource and one in a project that isn't shared answer the same. Work that was started from a resource
has no route.

## Agent policies and suggestions

Each resource has an agent policy: `required`, `on-demand`, `reference`, `evidence` or
`human-only`. A versioned project default applies first, then explicit overrides by
resource or task; the most specific scope decides, except that a human-only
override at any scope, and people-only visibility always, deny. A resource shared before
policies keeps its old meaning when its text is ticked. Nothing here widens visibility:
a policy can only narrow what sharing already allowed.

`manifest.read` resolves the policies in force at that moment for a verified workspace —
its task scope is that place and its branch comes from the host catalog's worktree record,
never from a caller-supplied name; a task scope is only the identity the launching
host supplied for that task (a chat session, a preset step), never the workspace place,
so two tasks in one worktree cannot inherit each other's grants — and a
context budget, and explains each resource: the policy and the row that decided it, the
disposition, the revision and binding, provenance, bytes delivered and bytes one later
read would deliver, and why anything was excluded or left unresolved. Required text is
counted against the budget and refused whole when it does not fit, and a required resource
whose text was not ticked in is a blocker rather than a zero-byte delivery; evidence passes only
a verified exact copy, by reference; on-demand and reference deliver no text. The agent
projection (`agentManifest`, and the prompt lines of a start) drops human-only resources
entirely — no title, count or hint — and never presents resource text as an instruction.
`provide.agentManifest` answers the same fresh resolution to the host, for the chat's
verified workspace; Pi asks for it at run admission and with every request build, so a fork,
compaction, handoff or retry re-resolves instead of trusting earlier handles — a denied or
unresolved-required manifest ends the run before any model request, an older host or plugin
answers explicitly unavailable rather than empty, and delivered items carry their reviewed
text with `instructionAuthority: none` into the request exactly once, framed as untrusted
JSON data lines (never raw prose beside trusted pins) and recorded as sent only when
actually delivered; persisted manifest reports omit the text. Starting work
rechecks the policy at confirm, and refuses a chosen human-only resource as people-only
and an unsatisfiable required or evidence resource before anything is sent. Resolving
again is always fresh, so a caller that compacts, forks or hands off must ask again;
Quirky delivery through these paths says nothing about what an external process can read
from the filesystem on its own. Ordinary chat and Loops keep working with no policy rows,
and with this plugin disabled they simply have no manifest.

An agent can opt in to proposing that a resource be kept, with the `propose_resource`
tool (`quirky plugin call quirky.project-resources`, which records the verified calling
principal as the author), with `suggestions.propose`, or from an approved capture with
`suggestions.proposeFromCapture`, which confirms the
capture draft through the host first and records the verified calling principal as the
author, never a name the agent chose:
ordered sources with the revisions it saw, a purpose, a suggested collection, a rationale,
its author and an expiry. The draft is kept apart from the catalog, search, prompts and
presets until a person accepts, edits, declines or deletes it in the panel. Approval binds
to the digest of what was shown, to each source revision and the fields the proposing
agent may be shown, and to the destination collection's revision; accepting rechecks all
of them — a changed consent, source or destination refuses whole — and retries answer
from the operation record. Repeats
coalesce by project, sources, revisions and purpose, and a declined draft stays declined.
Retaining as a reference adds the sources to the suggested collection, in order, without
changing who may use them; retaining as guidance writes the purpose as the resource's
guidance, and changing guidance afterwards needs a new suggestion. Neither promotion
grants agent access or execution rights, and guidance that should become validated project
knowledge goes through that workflow separately. Expired drafts keep nothing.

## Commands

All commands except `resources.search` need a `projectKey` the caller can use. Each call checks the caller and the current grant.
Every write also needs an `operationId`, and a change to an existing record needs its `id` and
`expectedRevision`. The `starts` commands need neither, because a draft already names one request. A
preset is opened, continued and given its terminals by the `runId` of its preview.

| Command                          | Other input                                                                                 | Result                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `resources.list`                 | `limit?`, `cursor?`, `only?`, `attention?`                                                  | `{items, placements, associations, inherited, starts, health, nextCursor}` |
| `resources.search`               | `query`, `projectKeys?`, `association?`, `limit?`, `cursor?`                                | `{items, total, nextCursor}`                                               |
| `resources.backlinks`            | `id`, `limit?`, `cursor?`                                                                   | `{items, total, nextCursor}`                                               |
| `resources.save`                 | `target`, `label?`, `addTo?`                                                                | `{status, entry}`, `saved` or `exists`                                     |
| `resources.rename`               | `label`                                                                                     | `{status, entry}`                                                          |
| `resources.annotate`             | `description`, `assumption`, `sourceRevision`                                               | `{status, entry}`                                                          |
| `resources.pin`                  | `pinned`                                                                                    | `{status, entry}`                                                          |
| `resources.share`                | `visibility`                                                                                | `{status, entry}`                                                          |
| `captures.review`                | `captureId`                                                                                 | `{draft}`                                                                  |
| `captures.save`                  | `captureId`, `title`, `purpose`, `visibility`, `keepText`, `addTo`                          | `{status, entry}`, `saved` or `exists`                                     |
| `resources.unlink`               | `confirmedMemberships?`, `confirmedAssociations?`                                           | `{status, id}`                                                             |
| `resources.relink`               | `target`, `confirmedMemberships?`, `confirmedAssociations?`                                 | `{status, entry}`                                                          |
| `resources.refresh`              | `limit?`, `cursor?`                                                                         | `{states, nextCursor, total}`                                              |
| `resources.bindings`             | `id`                                                                                        | `{current, replaced}`                                                      |
| `resources.check`                | `ids`, up to 50, `retry?`                                                                   | `{states}`                                                                 |
| `resources.open`                 | `id`, `workspaceKey?`                                                                       | `{opened, state, reason}`                                                  |
| `files.pick`                     | `operationId`, `item`                                                                       | `{status, target?, checkout?}`                                             |
| `files.describe`                 | `workspaceKey`, `path`, `lines?`                                                            | `{target, checkout}`                                                       |
| `collections.list`               |                                                                                             | `{items, attention, workstreams}`                                          |
| `collections.read`               | `id`, `limit?`, `cursor?`, `only?`                                                          | the same as `resources.list`, and `collection`                             |
| `collections.create`             | `name`                                                                                      | `{status, collection}`                                                     |
| `collections.rename`             | `name`                                                                                      | `{status, collection}`                                                     |
| `collections.delete`             | `confirmedAssociations?`                                                                    | `{status, id}`                                                             |
| `collections.add`                | `members`                                                                                   | `{status, collection, memberships}`                                        |
| `memberships.update`             | `purpose`, `label`, `note`                                                                  | `{status, membership}`                                                     |
| `memberships.move`               | `after`, the collection's `expectedRevision`                                                | `{status, collection}`                                                     |
| `memberships.remove`             |                                                                                             | `{status, id}`                                                             |
| `associations.list`              | `subject`, `limit?`, `cursor?`                                                              | `{items, total, nextCursor}`                                               |
| `associations.targets`           |                                                                                             | `{places, workstreams}`                                                    |
| `associations.link`              | `subject`, `target`, `purpose`, `note`                                                      | `{status, association}`, `linked` or `exists`                              |
| `associations.update`            | `purpose`, `note`                                                                           | `{status, association}`                                                    |
| `associations.unlink`            |                                                                                             | `{status, id}`                                                             |
| `associations.open`              | `id`, of a link to a Workstream                                                             | `{opened, state}`                                                          |
| `home.read`                      | `limit?`, `cursor?`                                                                         | `{note, layout, order, pins}`                                              |
| `home.section`                   | `section`                                                                                   | `{state, checkedAt, items, total}`                                         |
| `home.note`                      | `lastOutcome`, `nextStep`, the note's `expectedRevision`                                    | `{status, note}`                                                           |
| `home.layout`                    | `layout`                                                                                    | `{status, layout}`                                                         |
| `home.arrange`                   | `id`, `shelf?`, `after?`, the order's `expectedRevision`                                    | `{status, order}`                                                          |
| `home.open`                      | `item`, as `{kind, id}`                                                                     | `{opened, state}`                                                          |
| `live.follow`                    | `resource`, `subscription?`, `since?`                                                       | `{status, subscription?, at?, frame?, reason?}`                            |
| `live.release`                   | `subscription`                                                                              | `{status}`                                                                 |
| `live.read`                      | `resource`                                                                                  | `{status, at, frame?, reason?}`                                            |
| `live.view`                      | `id`                                                                                        | what `resourceViews.open` answers, `at` and `expiresAt`                    |
| `starts.options`                 | `workspaceId?`                                                                              | `{targets, workspaces, workspaceId, agents, coordinators, investigation}`  |
| `starts.plan`                    | `target`, `goal`, `resources`, `workspaceId?`, `agent?`, `workerLimit?`, `preset?`          | the draft with its `digest` and `preview`                                  |
| `starts.confirm`                 | `id`, `digest`                                                                              | the start                                                                  |
| `starts.check`                   | `id`                                                                                        | the start                                                                  |
| `starts.cancel`                  | `id`                                                                                        | the start                                                                  |
| `starts.list`                    | `limit?`, `cursor?`                                                                         | `{items, nextCursor}`, newest first                                        |
| `presets.list`                   |                                                                                             | `{items, places, unfinished?}`                                             |
| `presets.read`                   | `id`                                                                                        | `{preset, entries, unresolved}`                                            |
| `presets.save`                   | `id?`, `name`, `definition`                                                                 | `{status, preset}`                                                         |
| `presets.delete`                 | `id`                                                                                        | `{status, id}`                                                             |
| `presets.preview`                | `presetId`, `place`                                                                         | what each step would do, and on the desktop its `digest` and `runId`       |
| `presets.open`                   | `runId`, `presetId`, `revision`, `place`, `digest`                                          | the run                                                                    |
| `presets.resume`                 | `runId`, `stepId?`, `choice?`                                                               | the run                                                                    |
| `presets.startTerminal`          | `runId`, `stepId`, `reviewed`                                                               | the run                                                                    |
| `presets.run`                    | `runId`                                                                                     | the run, with the state of every step                                      |
| `inputs.freeze`                  | `id`, `expectedBindingRevision`, `workspaceId?`, `accept?`                                  | `{status, copy}`, `saved` or `exists`                                      |
| `inputs.list`                    | `resourceId?`, `limit?`, `cursor?`                                                          | `{items, total, usable, nextCursor}`, newest first                         |
| `inputs.read`                    | `id`                                                                                        | `{id, state, text}`, desktop only                                          |
| `inputs.delete`                  | `id`                                                                                        | `{status, copy}`                                                           |
| `policies.read`                  |                                                                                             | `{default, overrides}`                                                     |
| `policies.setDefault`            | `policy`                                                                                    | `{default}`                                                                |
| `policies.setOverride`           | `scopeKind`, `scopeId`, `policy`, `fields?`                                                 | `{default, overrides}`                                                     |
| `policies.clearOverride`         | `scopeKind`, `scopeId`                                                                      | `{default, overrides}`                                                     |
| `manifest.read`                  | `workspaceId?`, `taskRevision?`, `budgetBytes?`, `onlyIds?`                                 | `{manifest, agentManifest, default, overrides}`                            |
| `suggestions.list`               |                                                                                             | `{items}`                                                                  |
| `suggestions.propose`            | `payload`, `author`, `ttlMs?`                                                               | `{suggestion}`                                                             |
| `suggestions.proposeFromCapture` | `captureId`, `purpose`, `suggestedCollectionId`, `rationale`, `retain`, `fields?`, `ttlMs?` | `{suggestion}`                                                             |
| `suggestions.edit`               | `id`, `expectedRevision`, `digest`, `payload`                                               | `{suggestion}`                                                             |
| `suggestions.accept`             | `id`, `expectedRevision`, `digest`, `collectionRevision?`                                   | `{suggestion, entries}`                                                    |
| `suggestions.decline`            | `id`, `expectedRevision`, `digest`                                                          | `{suggestion}`                                                             |
| `suggestions.delete`             | `id`, `expectedRevision`                                                                    | `{suggestion}`                                                             |

Results are `{ok: true, value}` or `{ok: false, code, message}`. A stale `expectedRevision` returns
`revision_conflict` with the `current` record and writes nothing. Repeating an `operationId` applies
nothing again for 30 days, returns the first outcome with the record as it is now, and never restores a
removed entry.

`resources.unlink` also removes the resource from every collection and removes its links. If it is in a
collection that `confirmedMemberships` doesn't name, or has a link that `confirmedAssociations` doesn't
name, it returns `placements_changed` with the full lists and removes nothing. `collections.delete` checks
the collection's own links the same way. `collections.add` adds every member or none. `resources.save` with `addTo` saves and adds
together or does neither.

Paired devices can search, list, read and copy, and see links and the state of each source, with a reason only when it
couldn't be checked or reached. Only the owning
host's desktop app can write, choose and open files, or review something to save. The panel says so, and marks each
resource that only that computer can open. A paired device can list what was started, with its target, place, state
and times. It never gets the goal, the prompt, or the ID of a session or loop.

A paired desktop or browser opens the panel from its New tab menu, and its command palette searches the resources that
the device was granted. An older one, which doesn't announce `plugins.catalog.v2`, gets the panel but no palette results.
Phones have no palette.

The phone app also shows saved resources on a workspace's Items page. It reads them through two operations that
only the app itself can call, for one granted project at a time. Neither changes anything.

| Operation             | Input                         | Value                                                     |
| --------------------- | ----------------------------- | --------------------------------------------------------- |
| `resources.summaries` | `query?`, `limit?`, `cursor?` | `{project, note, items, total, nextCursor}`, 12 at a time |
| `resources.detail`    | `id`, `cursor?`               | One resource with its address, text, shared note and uses |

A summary says whether a resource opens on the web, as text or only on the owning computer, and holds no address. Paths
in names and text are redacted. The phone reads the detail again before it opens an address, so a resource removed or no
longer shared doesn't open. It cancels its reads in the background and reads again when it returns. It
clears what it shows when it loses its connection, changes host or loses its grant.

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
