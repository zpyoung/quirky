# Plugin SDK 2.0.0-alpha.1

Use the [author guide](plugin-development.md) to create, link, sign and recover a release.
The SDK travels with the CLI and in the `standalone-plugin-kit` artifact from
[the kit workflow](../../.github/workflows/plugin-kit.yml). To install the SDK alone,
run `npm install --save-dev --ignore-scripts ./quirky-plugin-sdk-2.0.0-alpha.1.tgz` in
a Node 24 project. The example source archives include the SDK under `sdk/`. The
`-release.tar.gz` archives contain only the loadable tree.

## Compatibility

| Host                | Caller                          | Behavior                                                                                            |
| ------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------- |
| 6110134a with API 1 | API 1 manifest                  | Existing registration, panels and commands                                                          |
| 6110134a with API 1 | API 2 manifest                  | Refused during manifest parsing                                                                     |
| Plugin system off   | API 1 and API 2                 | Discovery and execution stop for both API versions.                                                 |
| Plugin system on    | Local desktop or headless owner | API 1 and 2, subject to grants, project and contract checks                                         |
| Plugin system on    | Older paired desktop            | Only panels declaring `clientApi: 1` from API 2 plugins. No native slots or direct API 2 commands.  |
| Plugin system on    | Paired phone                    | Read commands in eligible main panels over a leased connection. No preferences writes or approvals. |

Version 2026.1212.0 is the build stamp used for pilot testing. A stock release with
the same stamp may lack API 2. Check `plugins.protocol` for majors, contracts, slots,
reload and bridge limits. A missing method means API 1. A remote caller advertises
`plugins.catalog.v2` to receive the expanded catalog. Execution and data stay on the
selected host. Only the local desktop can delete project data. Providers own approval decisions.

## Entry points

- `@quirky/plugin-sdk/manifest` exports the bundled host validator
  `parsePluginManifest(value)`, `satisfiesQuirkyEngineRange(version, range)` and
  `PLUGIN_V2_CONTRACTS`. Replace the engine placeholder before parsing.
- `@quirky/plugin-sdk/worker` and the root export `definePlugin`. See the
  [worker types](../../src/packages/plugin-sdk/worker.d.ts). A worker is trusted
  Node code. Grants control host APIs. They cannot prevent direct filesystem
  or network access by a process running as the owner.
- `@quirky/plugin-sdk/panel.css` provides a panel container and native controls.
  Import it with `@import "@quirky/plugin-sdk/panel.css";` in an inlined stylesheet.
  Wrap the view in `<main class="quirky-panel">` and use ordinary buttons, labels,
  inputs, text areas and selects. Use `role="status"` for updates. The
  [host token list](../../src/shared/plugins/plugin-panel-shell.ts) defines the
  available CSS variables, including `--background`, `--foreground` and `--ring`.
- `@quirky/plugin-sdk/panel` exports `invoke(id, input)` for bundled browser code.
  Inline HTML can call `window.quirky.commands.invoke` and subscribe with
  `window.quirky.on('publish', handler)`. Refresh authoritative data on load and
  on the desktop's `quirky.resync` notification. Keep a versioned view in preferences
  for document replacements. Discard responses superseded by a later request.
  To transfer transient view state between open desktop documents, call
  `registerView(1, capture, restore)` from the panel entry point or use
  `window.quirky.view(1, capture, restore)`. Return non-sensitive JSON from
  `capture` within 250 ms. The version and value together must fit in 32 KiB.
  The new document receives the value only for the same version, host, source,
  project, panel and grant. Validate the value in `restore`. Always support
  a cold start, including on older clients, phones and host reconnects.
- `@quirky/plugin-sdk/test` exports `preparePlugin(plugin, commands, events)`.
  The returned function invokes a registered handler with a test context.
  Use `.emit(event, context, payload)` for events. Run a real host test for permission,
  timing, process and persistence behavior.

## Contracts and grants

Declare each required major in `requires`. All entries below have major 1.
Unknown majors fail admission. Register declared handlers exactly once during
`prepare(registry)`. The host supplies contexts per invocation after publication.
Do not keep an invocation context in module state. Optional `dispose()` runs on shutdown.

| Contract         | Operations                                    | Grant and bounds                                                                                                                                    |
| ---------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commands`       | `registry.command`, `registry.on`             | `panel:invoke` plus an explicit panel command list. Event listeners need `events:subscribe` and access to the source.                               |
| `storage`        | `get`, `keys`, `set`                          | `storage` grants 1,024 keys, 256 KiB per value and 5 MiB total. Use a preferences command for writes.                                               |
| `pipelines.runs` | `list`, `get`, `pipeline.run.changed`         | `pipelines:read` within the host-selected project. List pages contain up to 100 summaries.                                                          |
| `records`        | `get`, `list`, `commit`                       | `records:own` grants scoped records. A transaction checks up to 100 expected revisions. Use 0 for creation. The record quota is 100 MiB per plugin. |
| `jobs`           | `enqueue`, `checkpoint`, `cancel`             | `jobs:own` and a declared handler ID, version and worker command. Use epoch milliseconds for `dueAt`.                                               |
| `agents`         | `completed`, `inspect`, `start`, `message`    | `agents:read`, `agents:launch` and `agents:message` are separate. Use opaque references. Prompts are limited to 4,096 characters.                   |
| `requests`       | `send`, `verify`                              | Declare the provider, name and version. The caller needs `requests:send`, an authenticated invocation and a project granted to both plugins.        |
| `plugins`        | `call`                                        | `plugins:call`, an exact declared target, name and version, and an export allowing this consumer in the same project                                |
| `ui.slots`       | Workspace, status and Settings actions        | Declare localized titles, built-in icons, a predicate and a command.                                                                                |
| `sidebar`        | Desktop workspace links and resource lists    | `sidebar:contribute` and a workspace slot with a main panel. Up to 500 items per slot.                                                              |
| `services`       | `window.quirky.service.fetch(id, path, init)` | `service` plus a declared port and health check. Use a loopback listener and verify the injected service token.                                     |

A service may opt into `prepareSafe: true` only on an automatic port. The old and
new process can overlap. Avoid shared writers during preparation. For a fixed port,
the host stops the old process before starting its replacement and attempts restoration
on failure. Close the server when standard input ends. The supervisor handles escalation.

### Sidebar resources

To let users open a specific resource from the desktop sidebar, add `sidebar: 1` to
`requires` and request `sidebar:contribute`. Add `"sidebar": {"command": "panel.projects"}`
to a workspace slot that opens a main panel. The named command must be an internal
panel command with `access: "projects"`. Quirky calls it with `{}`, not the user's
current workspace or path. Return `sidebarItems` alongside any other response fields:

```json
{
  "sidebarItems": [
    {
      "projectKey": "project:example",
      "resourceId": "review-42",
      "title": "Review checkout",
      "description": "Payment flow",
      "badge": "2 open"
    }
  ]
}
```

Use a stable `resourceId` unique within the project and slot. Read `slotId`, `projectKey`
and `resourceId` in `onPanelSlot`, including when the panel is already open. Only return
items for projects in the caller's grants. A title and ID can each contain up to 256
characters. Descriptions (512) and badges (32) are optional. Keep each field on one line.

To open the resource from an existing row, include `workspaceKey` (`folder:<id>` or
`worktree:<id>`) and its `hostId` (defaults to `local`). Worktrees must belong to the
specified project. For a granted folder, `homePath` can match its exact path instead
of its key. A project can link an existing folder by its opaque workspace key, for
example after an import. This does not grant access to the folder's files. Folder-scoped
items can bind only their own folder. A workspace key takes precedence over a path.
When multiple items claim one row, that row keeps its normal behavior and the
resources remain separate. The sidebar refreshes on plugin changes and every
30 seconds while visible. Older hosts need an update before accepting this contract.

### Pull request observations

Declare `pullRequests@1`, `projects@1`, the `pullRequests:read`, `projects:read`
and `events:subscribe` capabilities and the `pullRequest.observed` event.
On a desktop refresh the owning host resolves the current worktree before
fetching the description and again before delivery. The worker receives only
the approved project key, worktree ID, description and projected pull request
metadata. A missing or oversized description is `null`. It must not be treated as
an empty description. Refreshes can repeat or coalesce. Handlers should be
idempotent and avoid logging private content.

### Panel dialogs

Require `panels.dialog@1` and add `"presentation": "dialog"` to a command with `openPanel` to show
that main panel in a modal over the current view instead of in a tab.

- `onPanelCommand` receives `(command, selection, "dialog")`, so the panel can show a compact view.
- `closePanel()` closes the dialog hosting that frame and does nothing in a tab. Escape and the close
  button close it too. Call `preventDefault()` on an Escape keydown the panel handles itself.
- A view registered with `registerView` is captured on close and restored on the next open, until
  Quirky quits or the plugin is disabled. Clear finished input before calling `closePanel()`.
- A plugin with at least one granted project can open its dialog from any view. `selection` is
  missing when the active workspace is not a granted project, so offer a project chooser.
- One plugin dialog is open at a time. Running a dialog command again focuses it.

## Data and side effects

The [Run History example](../../examples/plugins/run-history/README.md) reads summary and detail
pages from the executing host. Restart pagination on `cursor_expired`. A result may
cover the current state, saved history or degraded storage. Use `quality` with
`currency` and decimal-string `micros`. Missing usage has no numeric value. A
partial sum omits unknown usage and mixed currencies cannot be added.

The [Follow-ups example](../../examples/plugins/follow-ups/README.md) uses completion event IDs
as operation IDs. Reconcile against `agents.completed` after gaps. Event delivery can
repeat. Workflow requests and responses are limited to 1 MiB. Job leases expire in
60 seconds. A new generation can reclaim an unfinished job. An unknown handler
version or repeated abandoned attempts pause the job. Checkpoint with the current
lease. The host counts launch receipts against the configured limit for the scope.

A write or launch that loses confirmation can return `outcome_unknown`. Inspect the
actual session or Issue and receipt before intervening. Do not invent another operation
ID to force a retry. Owner decisions bind the exact text, project, base revision,
operation ID and digest. The authenticated Avatar caller can discover and read
the `reminders` export with `plugins.listExports` and `plugins.readExport`.
It receives IDs and statuses only.

### Avatar actions

An API 2 worker with `tools@1` can opt in with `"avatarActions": 1` in `requires`
and a list such as `"avatarActions": ["append"]` in `contributes`. Expose only
project edits that are safe for Avatar to request. Validate the input in the worker
and restrict results to what the caller needs. Keep launches and approval commands
private. The tool receives an `avatar` invocation with one project and a session
identifier scoped to that project and plugin.

The local Avatar calls `plugins.listActions` to discover the selected project's
actions. The host intersects approved declarations with the live tool catalog.
`plugins.runAction` takes the listed plugin key, project key, generation, version,
name and a matching input object. It uses Avatar's scoped write policy. A reload,
disabled plugin or revoked grant invalidates the selection.

## Migrations and downgrades

1. Declare `dataSchema.min`, `max` and `write`. Ship a reader covering both versions
   before raising the writer. Both versions must be able to read each other's writes.
2. Put additive defaults under `dataSchema.additions` with collection, field, value
   and version. Keep prior additions unchanged. The host compares checksums and
   applies defaults transactionally to records missing the field. Preserve unknown
   fields on later writes. Test replay, rollback and a quota failure before publishing.
3. For incompatible changes, pause tracking, stop new work, finish pending decisions
   and drain history delivery on the current host. Check for degraded history and
   pending workstream outbox entries before downgrading. Disable the plugin.
4. Quit all processes using the profile. Copy the whole profile and installation
   directory to a protected backup, including SQLite sidecars, workstream JSON,
   `history/pipelines.sqlite`, `plugins-data/workflows.sqlite`, the lockfile and
   `plugin-dev` selections. Verify readability on a separate copy. Keep the original
   untouched if opening it with an older host could discard fields.
5. Use a plugin-specific offline converter on a copy for destructive schema changes.
   Quirky refuses incompatible hot rollback. Restore the full backup with its original
   binary to recover. Start with `QUIRKY_PLUGIN_RECOVERY=1` if activation is unsafe.

#### Agent sessions

`ctx.sessions.launch` starts an agent the same way the app does, in a background tab.
`workspaceId` is a worktree or folder workspace id (with or without its `worktree:` /
`folder:` prefix), or a folder your plugin created. A plugin folder is not a registered
workspace, so its agent runs as a terminal in the floating workspace, started in that folder.

- `systemPrompt` has no launch field of its own: it is submitted ahead of `prompt` in the
  first turn.
- `continueSessionId` is refused with `launch_failed`.
- The agent starts in a terminal, as an agent launch does in the app when no surface is
  asked for. `interactive: true` asks for one explicitly.
- A `started` result with `promptDelivered: false` means the agent runs without its prompt.
- SSH hosts are not connected to: `launch` and `workspaces.createWorktree` refuse with
  `peer_offline`, and `agents` rejects with the reason.
- `model` and `effort` are launch preferences. An agent with no matching option runs with its
  own default.
- A paired-host `hostId` is refused with `peer_offline`.

Retrying with the same `operationId` never starts a second agent, also after a restart. A
call that rejects instead of returning `refused` has an unknown outcome: show it to the user
and do not retry under a new id.

With `sessions.directory@1`:

- `ctx.sessions.agents({ projectKey, workspaceId? })` lists detected, enabled agents and
  marks the user's default.
- `ctx.sessions.list({ projectKey })` lists open agent chats and terminals in that project.
  `unavailable` says why one cannot take a prompt, such as a terminal agent Quirky did not
  start. Prompts, transcripts and paths are not included.
- `ctx.sessions.send({ operationId, projectKey, sessionId, prompt })` sends one prompt. The
  same `operationId` sends once.

`workspaces.createWorktree` uses `branch` as the exact branch name, and the same
`operationId` returns the same worktree.

## Chat workflows v1

See [check-in](../../examples/plugins/check-in/src/worker.ts) for a standalone API 2 project and
[the type declarations](../../src/packages/plugin-sdk/chat.d.ts) for inputs, views and effects.
Declare `commands: 1` and `"chat.workflows": 1` in `requires`, request `chat:context`,
`chat:render` and `chat:effects`, then register each private handler exactly once with
`registry.workflow` during preparation. A handler gets a frozen input and returns JSON.
Never perform I/O in a transition. A trusted worker runs with the user's OS privileges.

The host publishes approved routes through `plugins.workflowCatalog` and invalidates
them through `plugins.workflowChanges`. Remote clients must negotiate
`plugins.chat.workflows.v1`. A duplicate slash command disables both claims.
The composer starts a workflow on the session's own host, workspace and project.
A paired phone can answer cards using the owner transport, including explicit confirmations.
This gives no permission to approve a plugin, change its grants or act from a workspace panel.

Each transition returns version 1, the complete next state, a view, a policy, instructions
and up to six effects. Controls have stable IDs unique within a view. Set `layout` to
`columns`, `stack` or `compact`. Pair an HTML artifact's optional `pointField` with a text
field in the same block to receive a picked percentage pair such as `25,80`. Static inline
HTML and interactive artifact previews run in the host's sealed frames. The host persists
drafts separately. Owner actions include the values keyed by field ID.

The agent can enumerate its tools with `quirky plugin chat list`. Invoke a declared tool
with `quirky plugin chat TOOL --file PATH` from the owning provider session, using a file
in `$QUIRKY_CHAT_SCRATCH_DIR`. Omit the file for input kind `none`. A tool can store
artifacts and update the view. It cannot answer a card or launch work. A completed turn
without an open step can request one reminder. An owner resume can request a restart.
For hand-off, display the Markdown artifact, request an `authorize` confirmation, then
request a separate `launch` confirmation. A launch identifies the approved artifact by ID.
Only Git workspaces support a new worktree.

Keep a pending step ID and schema stable across compatible builds. The host preserves
its fields, draft and instruction snapshot and validates the response against those
controls. The replacement worker must understand the pending state. Use a new schema
version for incompatible data. The host suspends access until a compatible version
returns or the owner exits. Retries of the same operation keep the same operation ID
even across generations. An uncertain worktree launch requires reconciliation.

### Workflow panels

To render cards inside chat, add a top-level `workflowPanels` array to your API 2
manifest. Each entry names one `workflowId` from `contributes.chatWorkflows` and
an HTML `entry` under `src/ui/`. This creates no workspace tab. Keep returning the
complete `ChatView`: older hosts ignore this extension and clients without an isolated
frame use native controls.

Import `onWorkflowPanel` from `@quirky/plugin-sdk/panel`. Its callback receives
[the current state and controls](../../src/packages/plugin-sdk/panel.d.ts). Each frame
draws one consecutive group of blocks on `transcript` or `sidePanel`. The first
side panel group can also receive progress. Read `values` for the current draft and
disable inputs while `busy`. Call `resize(height)` with the content height after
rendering and whenever it changes. If the document doesn't report a height within
five seconds, Quirky restores the native controls.

`update(fieldId, value)` edits a field in that group. `act(actionId)` submits the
current workflow inputs. Their promises acknowledge delivery to the client, not
completion of a worker transition. Use the controls from the current callback:
closing the frame, reloading the plugin or advancing the workflow invalidates them.
The frame can't call plugin commands, open links or choose a session.

Quirky keeps previews, artifacts, rich content such as diagrams, and blocks with
confirmation actions in native UI. It also handles resume, exit and pending actions.
Treat agent text as data. Use `textContent`, never `innerHTML`, for labels and messages.

### Repository reviews

An API 2 worker can declare `repositoryReviews@1`, `pullRequests@1`, `projects@1`
and `invocation@1` with the `pullRequests:read` and `projects:read` permissions.
The host checks the current invocation and project grant. It verifies that the
repository belongs to the project before the read and again before delivery.

Call `ctx.repositoryReviews.inspect({ projectKey, repoId, kind: 'head', branch })`
for a local branch head. Use `kind: 'contains'` with a full commit ID and `baseRef`
to check ancestry against the locally available base. The worker cannot fetch
refs, supply a path or evaluate arbitrary Git revisions. Missing or inaccessible
data may yield `unknown`. Remote repositories only support hosted review reads.

For `kind: 'review'`, pass a branch and a full `headCommit` or null. Supply
`known: { provider, repo, number }` when tracking an existing review, so that
branch reuse cannot silently switch the result to a different pull request.
A worker must leave dependent operations pending if the answer is uncertain.

### Checking a declared provider

With `availability@1`, `requests@1` and the `requests:send` permission, a worker
can check a declared route before showing an action. For example, a notebook can
check `ctx.availability.check({ pluginKey: 'lab.index', name: 'record', version: 1, projectKey })`.
The result is `{ available: true }` or `{ available: false, reason }`. Reasons include
`not_enabled` and `incompatible`. The host rejects ungranted scopes and undeclared
requests. The check never starts a worker or reserves a resource. Dispatch checks
both parties and the route again. If availability changes after a dispatch,
keep the existing operation ID and resolve its outcome before retrying.

### Isolated execution snapshots

An API 2 worker can declare `executionSnapshots@1`, `projects@1` and `invocation@1`
with `executionSnapshots:run` and `projects:read`. The host verifies the caller's
project scope and workspace membership before and after every call.

- `ctx.executionSnapshots.readState({ projectKey, workspaceId, hostId? })` reports
  Git HEAD, branch, dirty status and active sessions, folder status, or an explicit
  `unavailable` reason (`not_found`, `peer_offline`, `peer_unsupported`, `git_unreadable`).
- `ctx.executionSnapshots.run({ operationId, projectKey, workspaceId, baseRef?, overlays?, command, cwdRelative?, env?, timeoutSeconds })`
  materializes a temporary detached worktree, applies any validated overlays inside
  the snapshot only, runs the bounded command, and removes the temporary worktree on
  completion, timeout, cancellation or crash recovery. It never resets or edits the
  user's active working tree or index, and reports `sourceChanged: true` if the
  source workspace moved while the check ran.

### Durable session usage

Declare `agentUsage@1`, `projects@1` and `invocation@1` with `agentUsage:read` and
`projects:read`. `ctx.agentUsage.changes({ projectKey, cursor?, limit? })` pages
durable turn-level usage samples captured on the host even while the plugin was
stopped, keyed by stable `sampleId` and `revision` for idempotent deduplication.
`ctx.agentUsage.session({ projectKey, sessionId })` reads all samples for a single
session with explicit `complete`, `partial` or `unavailable` coverage.

### Generic workspaces, sessions, execution leases and owner approvals

An API 2 worker can also declare the following project-scoped contracts alongside
`projects@1` and `invocation@1`:

- `workspaces@1` (`workspaces:manage`): create/remove managed worktrees, create/delete
  plugin-owned folders with seed files, inspect workspace Git/session status, and
  read/write/copy relative files confined within approved workspaces.
- `sessions@1` (`sessions:manage`): idempotently launch, inspect, title, and stop agent
  sessions in approved workspaces, optionally bound to an active execution lease.
- `sessions.directory@1` (`sessions:manage`, needs `sessions@1`): list the agents a
  project can start and its open agent sessions, and send a prompt to one.
- `executionLeases@1` (`executionLeases:own`): acquire, update, inspect, and release
  host-enforced workspace boundary and worker-limit leases. The host enforces
  exclusivity, non-expansion, worker caps, TTL expiry, and generation fencing even if
  the plugin worker crashes or reloads.
- `ownerApprovals@1` (`ownerApprovals:request`): idempotently submit, withdraw, and
  consume resumable cursor resolutions for owner decisions across desktop and mobile.
  Each submission waits in Needs you until the owner answers with one of its options, or
  with free text if it has none. Older phone apps can answer only
  two-option questions. With a `floor`, only the owner at the desktop or on their
  phone can answer. `informational: true` (needs `ownerApprovals.updates@1`) posts a
  notice that nobody answers. The host keeps pending approvals and resolutions in memory,
  so resubmit every open `correlationId` when your worker activates: an item still shown
  is re-attached without a second alert, and it can't be answered until you do. A cursor
  from before a restart reads from the start, and only the newest 500 resolutions per
  plugin are kept.
