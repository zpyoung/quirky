# Developing an API 2 plugin

See the [SDK reference](plugin-sdk.md) for grants, limits, client compatibility and recovery. The
SDK ships in the CLI as `@quirky/plugin-sdk` version `2.0.0-alpha.1`. The scaffold copies
it into your project, so you can develop in an independent repository without importing
Quirky source or using a package registry for the SDK.

To change one of Quirky's own plugins, read [who owns what](../../plugins/README.md) first.

## Start a project

Use Node 24, a CLI and host from the same build, and a separate directory for the
plugin. Enable the plugin system in Settings → Plugins. This single setting controls
both API 1 and API 2. For the two project examples, set
`QUIRKY_PLUGIN_PROJECT_ID` to the local repository ID used by the workstream's anchor or the folder workspace key.
Those pilots use one explicitly chosen project. Changing the project requires restarting
the host and reviewing permissions again.

For a worker that needs several projects, declare `projects@1` and `projects:read`.
The owner then selects them in Settings → Plugins → Choose projects, or on a headless host with
`quirky plugin grant lab.notebook --project project:p1 --project folder:f1`. Until a project is
selected, the plugin stays listed but none of its code runs. If the owner changes only the
selection of an approved plugin, the approval carries over.

To give a plugin access to projects and folder workspaces you add later, check the future
access option in **Choose projects** or add `--auto-grant-future` to `quirky plugin grant`.
**Select all** only selects current entries. Anything you leave unchecked stays private.
Uncheck the option or pass `--no-auto-grant-future` to stop granting new access. Omitting
both flags keeps the current preference. The limit is 256 grants per plugin.

An environment variable set before starting Quirky fixes the grant and overrides Settings.

```sh
export QUIRKY_PLUGIN_PROJECT_SCOPES='{"lab.notebook":["project:p1","folder:f1"]}'
```

Review and enable the plugin after changing the variable. A missing, empty or invalid
grant fails closed, even when the single-project development variable is set.
`await ctx.projects.catalog()` returns the approved keys, matching project, repository,
folder and worktree identities, their group ancestry and any explicitly granted keys
that are no longer in the live catalog. Groups grant no access to siblings.
Re-read the catalog on the owning host for each invocation. Keep data partitioned by
key and restrict requests to the intersection with the authenticated caller’s scope.

For persistent private files, request `profile@1` and `profile:own` with explicit
project grants. `await ctx.profile.directory()` returns the plugin’s profile path and
activation generation to the trusted worker. The path is stable across approved
development links, reloads and reinstalls for that plugin key. Review the source before
granting it access to that data. Create the directory with mode 0700. Keep paths out
of client results. Use a transaction fence when writing across asynchronous operations.
The worker build supports Node built-ins via `node:` imports. Panel code remains
browser-only.

```sh
quirky plugin create my-panel --publisher lab
cd my-panel
npm ci --ignore-scripts
npm test
quirky plugin pack
quirky plugin link .
quirky plugin dev
```

You can also link the generated template before its first build. Quirky saves the folder
and expected plugin key and waits for a completed build before offering activation.
Keep the last command running. Open Settings → Plugins → Installed and choose
**Review & enable**. Check the folder, publisher, project and permissions. An approved
worker has the privileges of a normal process on your account, including filesystem
and network access. Future builds in the approved folder may run automatically.
Only link a directory whose writers you trust.

Edit `src/worker.ts` or the panel in `src/ui`. The watcher bundles the worker as one ESM
file with the project's esbuild and copies self-contained HTML. It writes a completed
tree to `.quirky/builds/<sha256>` and atomically replaces `.quirky/ready.json`. A compile
error leaves the previous marker untouched. To bundle scripts, styles and their assets,
put `<!-- quirky:inline view.ts -->` and `<!-- quirky:inline theme.css -->` in a panel.
Paths are relative to the HTML file under `src/ui/`. Panel code can import browser-safe modules
from anywhere in the project's `src/`. The resulting HTML is self-contained.
The pack command also copies a declared Node service entry such as
`src/services/sample.cjs` when its first argument is `services/sample.cjs`.
The host verifies the content hash and
makes a private copy before loading the project. Don't edit the generated files.

## Customize a chat workflow

Add this field alongside `contributes` in `quirky-plugin.json`, using your workflow's ID:

```json
{ "workflowPanels": [{ "workflowId": "check-in", "entry": "workflow.html" }] }
```

Put `<!-- quirky:inline workflow.css -->` and `<!-- quirky:inline workflow.ts -->`
in `src/ui/workflow.html`. Subscribe with
[`onWorkflowPanel`](plugin-sdk.md#workflow-panels) in `workflow.ts`. Use the SDK and
CLI from a host that supports workflow panels. With `quirky plugin dev` running on
the owning host, edit the stylesheet or script and save. The open chat picks up the
new document without restarting Quirky. Keep field IDs and the current step stable
to retain drafts. Review any new permissions in Settings before testing.

The tool ID `code-path` belongs to Quirky. A workflow that lists it with JSON input lets its agent ask
the [Code Intelligence plugin](../../plugins/code-intelligence/README.md) where a path of the code goes.
Quirky reads the workspace of the chat and returns a few cited lines, or `{status:"unavailable", reason, text}`.
The worker isn't called and the workflow doesn't move. An older Quirky sends the tool to the worker, so
return the same `unavailable` answer there.

## Worker and panel contract

Use `manifestVersion: 1` and `pluginApi: 2`. Declare required contract majors in
`requires`. Unknown names and unsupported majors fail validation. See the
[Run History manifest](../../examples/plugins/run-history/quirky-plugin.json) for the
complete example. Replace the scaffold's engine placeholder with an explicit minimum
before distribution if you want to support a particular earlier build. A build with
the placeholder uses the CLI's stamped version.

- Export the result of `definePlugin({prepare, dispose})` from `@quirky/plugin-sdk`.
  Register every declared command exactly once inside `prepare(registry)`. The host
  passes a context to each invocation. Keep preparation free of side effects. Disposal
  is optional and may be asynchronous.
- Bundle panel translations in the plugin. Desktop sets `document.documentElement.lang`
  to the client UI language when the panel opens. For clients that leave it empty,
  including the phone WebView, use `navigator.language`. Treat both as display hints.
- `commands@1` supports `registry.command(id, async (ctx, input) => result)`.
  Validate inputs and return bounded serializable data. List panel commands in
  `contributes.panelCommands` with `access: "read"` or `"preferences"`. Only reads
  and scoped project commands are available on phones. Desktop preferences may
  use plugin storage or a private profile with authenticated invocation. Check the
  desktop caller before changing a preference that applies to the whole profile.
  Grant `panel:invoke` and use `window.quirky.commands.invoke(id, input)` in the frame.
- A scoped tool catalog can request `toolSource@1` with `toolSource:read`. A verified
  local CLI or MCP call then carries `ctx.invocation.source` with the agent, a
  plugin- and project-specific session reference, the workspace and available branch
  and commit. Use the host's invocation only. Tool input cannot supply an identity.
  Calls without a verified agent have no source. The host refuses to share a verified
  source outside its project or after a session or grant change.
- With `resourceCatalog@1`, the same tools can let an agent search and read the live resources
  that your plugin may read. See [Agent catalogs](plugin-sdk.md#agent-catalogs).
- With `resourceViews@1`, an agent can also propose a read-only view of them, which the owner reviews
  before anything is saved. See [Agent-authored views](plugin-sdk.md#agent-authored-views).
- With `tools@1`, declare `botActions@1` and list the tool names in
  `contributes.botActions`. On the owning host grant the bot access to specific
  plugin projects in `QUIRKY_BOT_PLUGIN_SCOPES`, for example
  `{"bot-scout":{"lab.notebook":["folder:notes"]}}`. The plugin must already
  have access to those projects. Owner chats can use `bot_plugin_list` to
  discover the schemas. Every `bot_plugin_run` requires a fresh review of the
  plugin, project, generation, tool name and input. This includes reads.
  The worker receives `kind: "bot"`, an opaque subject for this session and
  plugin project, and one project key. Outsider chats have no access.
  Use `avatarActions@1` and `contributes.avatarActions` for Avatar's separate
  allowlist of tools in the selected project.
- `botItems@1` with `botItems:send`, authenticated jobs and project access lets a
  worker send work to specific bots. The owner lists allowed IDs per plugin and
  project in `QUIRKY_PLUGIN_BOT_SCOPES`, for example
  `{"lab.notebook":{"folder:notes":["bot-scout"]}}`. No IDs are allowed by default.
  `ctx.botItems.list({projectKey})` returns their IDs and names. A job calls
  `ctx.botItems.execute` with its lease and project key. Use `send` with a stable
  key and attempt 1. After interruption, `find` by key, then `resume` by item ID
  if delivery is incomplete. Read `status` by item ID. Advance the attempt only
  after the prior item closes. Only this plugin’s items in that project are visible.
- A background job with `projectAlerts@1`, `projectAlerts:send`, project access and
  authenticated invocation can call `ctx.projectAlerts.send({lease, projectKey,
  operationId, to, title, body})`. Choose `desktop`, `mobile` or both in `to`.
  Keep the same operation ID and payload on retry. The host records the dispatch
  before it calls the notification service. The result's `delivered` flag describes
  desktop delivery. Mobile delivery uses the paired socket and its replay buffer.
  Only devices authorized at dispatch and still authorized at delivery can read it.
- To read pipeline runs, request the `quirky.pipelines` exports. Only listed consumers
  can. See [Reading pipeline runs](plugin-sdk.md#reading-pipeline-runs).
- `storage@1` with the `storage` capability provides `ctx.storage.get(key)` and
  `ctx.storage.keys()`. Use `ctx.storage.set(key, value)` from a preferences command.
- `secrets@1` with the `secrets` capability provides `ctx.secrets.get(key)`, `set(key, value)`
  and `delete(key)`. The host seals the values. Where the system can't seal them, `set` fails,
  so decide what your plugin does without them. All of the plugin's approved projects share
  them. They are not the secrets a service gets in its environment.
- The [worker declarations](../../src/packages/plugin-sdk/worker.d.ts) describe the
  context. The [test helper](../../src/packages/plugin-sdk/test.d.ts) checks command
  and event registration and allows test contexts. It doesn't simulate host policy.

## Add an agent

A plugin can add a chat agent with no code at all: a manifest that names a program the user
installs. This one is the [Pi-Bolt plugin](../../plugins/pi-bolt/README.md), shortened.

```json
{
  "manifestVersion": 1,
  "pluginApi": 2,
  "publisher": "lab",
  "id": "pi-bolt",
  "name": "Pi-Bolt",
  "version": "1.0.0",
  "engines": { "quirky": ">=2026.1221.0" },
  "requires": { "agentHarness": 1 },
  "capabilities": [{ "kind": "agentHarness:run" }],
  "contributes": {
    "agentHarnesses": [
      {
        "id": "pi-bolt",
        "title": "Pi-Bolt",
        "driver": "pi-rpc",
        "command": "pi-bolt",
        "args": [],
        "version": { "label": "Pi-Bolt", "supported": ">=1.5.0 <2.0.0" },
        "install": "brew install opensec-git/tap/pi-bolt"
      }
    ]
  }
}
```

There is nothing to compile, so you can link the folder as it is. Write a real minimum in
`engines.quirky` instead of the scaffold's placeholder, then `quirky plugin link .` the
folder. To publish it, put the folder's files at the root of a Git repository and install that
URL with a ref. `quirky plugin dev` and `quirky plugin pack` work for an agent-only plugin too.

Open Settings → Plugins, choose **Review** on the agent and allow it. Then start a new chat
and pick the agent. After you edit the command or arguments, Quirky asks you to allow it
again. A program bundled with `./` is also asked about again after each installed update,
because the update moves it. [Agent harnesses](plugin-sdk.md#agent-harnesses) covers each
field, what else asks again, access, server approval and where the agent is offered.

## Build a chat view

The SDK carries a starter view that rebuilds the conversation from the view kit: header,
timeline, questions, subagents and composer. Every project made with `quirky plugin create`
has it in `sdk/examples/chat-view`. Copy it out with the SDK beside it, then build and link
it:

```sh
quirky plugin create board --publisher lab
cp -R board/sdk/examples/chat-view my-view
cp -R board/sdk my-view/sdk
cd my-view
npm install --ignore-scripts
quirky plugin dev
```

Leave that running. In Settings → Plugins, link the `my-view` folder, choose **Review** on
the chat view and allow it. Then pick it in a chat's **View** menu, or for all of an
agent's chats under **Chat views**. Edits to `src/chat-view/` rebuild and reload.

Make it yours in `quirky-plugin.json` (publisher, id, name and the view's title) and in
`src/chat-view/`. The source file is named after the view's `id`. To make it the default
for an agent, declare that agent in the same plugin and list its id in `defaultFor`.
`npm run typecheck` checks the source against the kit.

[Pi-Bolt](../../plugins/pi-bolt/README.md) is the starter plus a strip of extension statuses.

**A view runs as part of the Quirky app with full access**, so people approve it
separately. [Chat views](plugin-sdk.md#chat-views) covers approval, what the kit has, how
a view is chosen and what happens when it crashes.

## Run History example

Create a new directory outside the Quirky tree. Set `EXAMPLE` to an absolute path to
the directory containing [the example worker test](../../examples/plugins/run-history/test.mjs), then run the following
commands from the new directory.

```sh
quirky plugin create run-history --publisher lab
cp -R "$EXAMPLE"/. run-history/
cd run-history
npm install --ignore-scripts
npm test
quirky plugin pack
quirky plugin link .
quirky plugin dev
```

Run History reads from the `quirky.pipelines` plugin. Enable it and grant both plugins the
same project. While it is disabled, the run list is empty and marked `degraded`.

Approve the link and use the workspace jump palette (⌘J) to choose **Open Run History**.
The panel lists runs for the granted project, including archived workstreams and
replaced runs recorded since history was enabled. Older records can have partial coverage.
Select a run to inspect attempts, gates, decisions and costs. Choose **Refresh** to see
changes. With **Live updates** on, the selected run stays current by itself while its panel is visible,
including costs that arrive after it ended. With a Pipelines version that has no live runs, the panel says so
and the selected run still needs a refresh. Session links are rechecked against the owning host and project. The panel has no pipeline mutation commands.

## Follow-ups example

Use the [Follow-ups project](../../examples/plugins/follow-ups/README.md) with the same setup as
Run History. Set `QUIRKY_PLUGIN_REVIEW_AGENT` to a configured structured agent and
`QUIRKY_PLUGIN_LAUNCH_LIMIT` to a small positive integer on the host. The default is
zero. Each review can incur provider charges. Use a disposable project first.

Grant both plugins the same project or folder on the owning host using
`QUIRKY_PLUGIN_PROJECT_SCOPES`. Finish a session in that project and open Follow-ups.
After a minute the worker checks for the Issues provider using `outcome@1`.
If it is disabled or incompatible, the reminder stays queued and no paid review
starts. With the provider enabled, close the panel or rebuild the worker during
review and reopen the queue. Follow-ups sends the result via `propose@1`. The
desktop owner reviews the exact draft in **Issues → Reviews** and can approve or
refuse it. The queue reads the resulting receipt using the same operation ID.
Disable the plugin before deleting its data. Purging removes that origin's project data.
The host retains pipeline history and duplicate-prevention receipts.

## Install from Settings

Select **Install plugin**, enter an absolute folder or Git source and choose
**Preview API 2**. Check the plugin key, SHA-256 and resolved Git commit. Choose
**Link folder** to follow local builds or **Install** for a copy. Installation and
execution consent are separate. If a link goes missing, unlink it before linking
another folder. The host will revalidate the underlying installation.

## Release and recovery

Run `quirky plugin pack --json` and keep the reported path and hash. Commit just the
contents of that directory at the root of a clean release tree. Include the generated
manifest, bundled worker, declared panels and service files. Keep source files, build tooling and
dependency directories out of the release. Install on another API 2 host with an
explicit URL and ref, for example `quirky plugin install 'https://github.com/OWNER/REPO.git#TAG' --json`.
The host resolves the ref and verifies the commit and content hash before installing.
Compare the hash with the pack result and review permissions on the destination.
A local release directory also works with `quirky plugin install /absolute/path`.
Use `quirky plugin unlink lab.run-history` to remove an active development override.

Chat is not a catalog plugin. It has its own signed release channel; see [Chat releases](chat-release.md).

| Symptom                 | Action                                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No update               | Check the foreground watcher and run `quirky plugin status lab.run-history --json`. Inspect the active and failed revisions.                                    |
| Broken worker           | Fix the declared handlers and rebuild. A failed hot preparation keeps the prior verified worker available. Use `quirky plugin reload lab.run-history` to retry. |
| Need the previous build | Use `quirky plugin rollback lab.run-history`. Development rollback pauses following new builds. Use `pause` or `resume` with the same key to control watching.  |
| No project grant        | Check the repository ID on the executing host. Choosing a different tab never changes the grant.                                                                |
| Startup trouble         | Restart with `QUIRKY_PLUGIN_RECOVERY=1` to suppress discovery. Remove the affected path in Settings, quit and restart without the flag.                         |

Existing API 1 plugins can keep their manifest, worker entry and registration function.
Development folders use separate approvals and storage from installed releases on both
API versions. If you previously approved a folder by plugin key alone, review it once
in Settings → Plugins. The installed release keeps its data and approval.
To migrate, wrap worker registration in `prepare`, use invocation contexts and declare
the panel command list. Keep legacy instructional packs, VM recipes, language packs and
worker keybindings on API 1. For durable state, explicitly declare schema compatibility before
shipping a release. Follow the [migration steps](plugin-sdk.md#migrations-and-downgrades).

### Keyboard shortcuts for workspace panels

On API 2, require `commands@1` and `panels.shortcuts@1`. Add a command for an existing
main panel, then bind it in the same manifest. For example, in `contributes` use

```json
{
  "panels": [{ "id": "notes", "title": "Notes", "entry": "notes.html", "location": "main" }],
  "commands": [
    { "id": "compose", "title": "Write a note", "context": "worktree", "openPanel": "notes" }
  ],
  "keybindings": [{ "command": "compose", "key": "Mod+Alt+N" }]
}
```

Subscribe at panel startup with `onPanelCommand` from `@quirky/plugin-sdk/panel`.
The handler receives the command ID when the user opens or returns to that tab.
Keep the returned function to unsubscribe. Only the latest navigation waits for
a loading tab, for up to 15 seconds. Use it to show a view or draft. It carries
no approval or project access. Leave the command out of worker registration.

### Open a panel at the selected project

For an API 2 plugin using `ui.slots@1` and `panels.project@1`, require
`panels.slots@1` and add `"panel": "notes"` to a slot. Declare the matching
main panel and a `projects` selector. The slot command must return
`{ panelId: 'notes' }`. Register `onPanelSlot(({ slotId, projectKey }) => …)`
from `@quirky/plugin-sdk/panel` at startup. Workspace and status actions supply
the already approved project or folder key. A settings action supplies only
the slot ID. Check the selection against the current project catalog before
opening the view. All data operations still require their normal grants.

For a project or project group menu, also require `panels.menus@1`. Set
`location` to `project` or `group` and `when` to `always`. Project actions
send a single approved `projectKey`. Group actions send a `groupId` only
when a local member is approved. Resolve membership in the worker from the
current approved catalog, including descendants. A group never grants
access to its other members. Request each member’s data separately.

To open a panel from project settings, require `panels.settings@1` alongside
`panels.slots@1` and declare a `projectSettings` slot with `when: "always"`.
Supply a translated title and up to 12 search `keywords`. An approved local
project sees that entry in Settings and search. Handle the slot ID and
`projectKey` in the panel and check current permissions before saving.

### Signed branch updates

Start with a pinned Git install. The release branch must contain only prebuilt files. Keep the
private signing key outside the repository and outside the Quirky profile. The publisher signs
the UTF-8 bytes of the following JSON array with Ed25519. Use compact JSON with no trailing
newline, the exact installation URL, the short branch name, the full lowercase Git commit and
the SHA-256 content hash reported by `quirky plugin pack`.

```js
const message = Buffer.from(
  JSON.stringify(['quirky.release.v1', pluginKey, url, branch, commit, hash])
)
const signature = sign(null, message, privateKey).toString('base64')
const publicKey = createPublicKey(privateKey)
  .export({ type: 'spki', format: 'der' })
  .toString('base64')
```

Publish the base64 signature as a detached Git note on that commit in
`refs/notes/quirky-releases`. Push the notes ref alongside the release branch. Deliver the public
key independently to the owner.

```sh
quirky plugin track lab.run-history --branch releases --public-key "$PUBLIC_KEY"
quirky plugin status lab.run-history --json
quirky plugin update lab.run-history
quirky plugin untrack lab.run-history
```

Enable tracking while the installed commit is the signed branch head. Review the exact key,
origin and branch in Settings. The host checks every five minutes with up to thirty seconds of
jitter. Missing ancestry within 256 commits, changed manifest permissions, migrations, an
unreachable remote or an invalid signature pause tracking. Check the pinned revision and
publisher key before requesting another update. Install a new pinned release to review changed
permissions or move to a different publisher. Untracking restores per-build review.

### Scoped requests between API 2 workers

Use `requests@1`, `invocation@1`, `projects@1`, `commands@1` and `projects:read` on both sides.
A consumer adds `requests:send` and declares each destination in `contributes.requests`, for example
`{"pluginKey":"lab.index","name":"record","version":1}`. A provider declares
`{"name":"record","version":1,"handler":"recordNote","consumers":["lab.notebook"]}`
in `contributes.provides`. Register that handler with `registry.command` and leave it out of
the public command list. The owner grants both plugins the project on the same host.

Call `ctx.requests.send({pluginKey,name,version,projectKey,input})` from an authorized command.
The host checks both declarations and grants and supplies one project and the authenticated
consumer in `ctx.invocation`. The input and result are JSON objects up to 64 KiB each. Validate
each version's schema in both plugins. A missing or incompatible provider returns
`{available:false,reason}`. A failed call after dispatch can have an unknown outcome.
Persist an operation ID first and query the outcome before retrying a write.

For delayed approval, store the host-supplied `authority` with the original subject, project,
operation, payload, revision and expiry. Declare `requests:verify` and call
`ctx.requests.verify({consumer,projectKey,name,version,authority})` before committing. Reject
changes to either grant or code identity. Do all external calls outside private storage transactions.

A provider handler cannot send another request by default. A consumer that needs a specific
provider dependency declares `requests.dependencies@1` in `requires` and lists the exact routes
on the originating request. For example, a notebook can let its index append an archive entry
during `record` with this entry in `contributes.requests`.

```json
{
  "pluginKey": "lab.index",
  "name": "record",
  "version": 1,
  "dependencies": [{ "pluginKey": "lab.archive", "name": "append", "version": 1 }]
}
```

The index must separately declare `requests:send` and the archive request. The archive must
list `lab.index` as a consumer. It sees the index as the caller. All three need approval for
the same project. The host checks the live parent commands and grants before dispatch and
again before returning a result. Only one additional hop is allowed. Read-only commands,
cycles, calls to other projects and undeclared routes remain blocked. A changed dependency
list changes the consent fingerprint.

#### Reads by the app itself

A provider can also answer the host, for a window, the CLI or a paired device. Add `quirky.host`
to the `consumers` of the operation. No plugin can have that key. A client calls
`plugins.readProvider` over the runtime RPC with the same `{pluginKey,name,version,projectKey,input}`
and gets the same `{available:true,result}` or `{available:false,reason}`. In a window,
`runtime:call` reaches this route on the local host. A host that is older doesn't have the method.
A client that knows only its workspace sends `workspace` in place of `projectKey`: a worktree ID or a
`worktree:<id>` or `folder:<id>` key. The host finds the project, and answers `scope_denied` alike for
an unknown workspace and one whose project isn't granted.

The host checks the approval, the declared version and the project grant before it starts the
worker, after it starts, and again before it returns the result. A paired device also needs a grant
for that plugin and project. `ctx.invocation` holds one project and names the person's client:
its `kind` is `desktop`, `local-cli` or `paired-device`. A handler that lists `quirky.host` is
read-only for all its consumers, so it can only call host methods that read. The Avatar and bots
can't use this route.

Quirky adds such answers to a prompt only when its owner asked for that. `cited_summary@1` of the Code
Intelligence plugin is the example to follow: it takes a byte limit, cites the source of every line and
has a cursor for the rest. If the plugin is off, too old, not granted or slow, the prompt gets one line
that names the limitation, and the work goes on. A plugin that asks through `requests:send` should do the same.

### Contributing project tools

Declare `commands@1`, `projects@1`, `invocation@1`, `tools@1` and the
`projects:read` capability. Set `contributes.tools` to the ID of one dedicated
worker command. The host keeps this ID out of the command palette. For this
contract only the desktop may call ordinary commands directly. Jobs and
provider requests retain their own dispatch paths.

The worker receives the authenticated subject and exactly one project in
`ctx.invocation`. Accept two JSON requests on the dedicated handler.

- `{"method":"list","projectKey":"folder:b"}` returns a skill with `name` and
  `instructions` and an array named `tools`. Each tool supplies a unique portable
  name, description and object input schema. Validate inputs again in the worker.
- `{"method":"call","projectKey":"folder:b","name":"append","input":{"text":"Reminder"}}`
  returns `{"ok":true,"value":...}` or `{"ok":false,"code":"...","message":"..."}`.
  Allow only explicitly published actions. Never derive authority from input.

Use `quirky plugin tools lab.notebook --project folder:b --json` to read the
catalog. Use `quirky plugin call lab.notebook append --project folder:b --input
'{"text":"Reminder"}'` to invoke an action. Configure a stdio MCP client with
the executable `quirky` and arguments `["plugin","mcp","lab.notebook","--project","folder:b"]`.
Restart the MCP connection after replacing a plugin.

The owner grants a paired device a subset of the plugin's projects by setting
`QUIRKY_PLUGIN_DEVICE_SCOPES='{"device-id":{"lab.notebook":["folder:b"]}}'`
on the owning host. Restart the host to change its environment. Missing or
malformed grants deny access. Both the plugin grant and device grant must match.

### Saving a reviewed Consult debate

An API 2 worker can declare `requires.consultExports: 1` and a single
`contributes.consultExports` entry with a title, optional translations and a
dedicated internal command. It also needs `commands@1`, `projects@1`,
`invocation@1` and the `projects:read` capability. Direct invocations of the
command are denied.

The owning host resolves the debate workspace to one approved project and
intersects paired-device grants before disclosing the target. It checks the
selected generation and authority again at dispatch. The worker receives a
`ConsultExport` with the project key and the four reviewed fields. The
`consult` invocation's subject is a stable opaque operation ID for the debate
and destination. Persist it with the write, replay the same `ConsultReceipt`
for the same content, and refuse a different payload on retry. The receipt
contains only a short display reference.

### Scoped panel commands

A project panel declares `panels.project@1` alongside `commands@1`, `projects@1`
and `invocation@1`. It needs `projects:read` and `panel:invoke`. Mark worker
commands that have no standalone UI with `"internal": true` to keep them out
of the palette. The manifest can grant a panel two additional access modes.

- `{"id":"choose","access":"projects"}` accepts only an empty object and runs
  with the read-only host methods. Filter the project catalog to the keys in
  `ctx.invocation.projectKeys` before returning selector labels.
- `{"id":"edit","access":"project"}` requires a top-level `projectKey`.
  The host supplies exactly that key after checking plugin and device grants.
  Validate the action and payload in the worker. Reserve owner decisions for
  desktop invocations and keep setup out of all panel handlers.

Both modes require a desktop or paired caller. The existing panel session
token still binds the frame, owning connection, plugin and generation.

A project panel can also declare `panels.mobile@1`. Only the authenticated mobile
panel session supplies both `ctx.invocation.kind === 'paired-device'` and
`ctx.invocation.clientKind === 'mobile'`. The host checks the device grant again
after worker activation. This signal identifies a phone and grants no additional
projects or host capabilities. A runtime pairing, CLI argument or panel payload
cannot supply it. Limit mobile review to an exact pending action in the current
project and reject stale decisions. Keep profile administration on the owner.

A panel opens `http` and `https` links when the manifest declares `shell:openExternal`. A link opens
where its user is: a paired phone, desktop or browser opens it itself, never the owning host. A phone
delivers `onPanelHidden` when the app goes to the background and `onPanelShown` when it returns. Drop
reads that are still on their way when hidden, and read again when shown, because a grant can end in
between.
