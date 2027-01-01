# Plugin SDK 2.0.0-alpha.1

Use the [author guide](plugin-development.md) to create, link, sign and recover a release.
The SDK travels with the CLI and in the `standalone-plugin-kit` artifact from
[the kit workflow](../../.github/workflows/plugin-kit.yml). To install the SDK alone,
run `npm install --save-dev --ignore-scripts ./quirky-plugin-sdk-2.0.0-alpha.1.tgz` in
a Node 24 project. The example source archives include the SDK under `sdk/`. The
`-release.tar.gz` archives contain only the loadable tree.

## Compatibility

| Host                | Caller                          | Behavior                                                                                                                                                                                                            |
| ------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6110134a with API 1 | API 1 manifest                  | Existing registration, panels and commands                                                                                                                                                                          |
| 6110134a with API 1 | API 2 manifest                  | Refused during manifest parsing                                                                                                                                                                                     |
| Plugin system off   | API 1 and API 2                 | Discovery and execution stop for both API versions.                                                                                                                                                                 |
| Plugin system on    | Local desktop or headless owner | API 1 and 2, subject to grants, project and contract checks                                                                                                                                                         |
| Plugin system on    | Older paired desktop            | Only panels declaring `clientApi: 1` from API 2 plugins. No native slots or direct API 2 commands.                                                                                                                  |
| Plugin system on    | Paired phone                    | Main panels over a leased connection. `project`, `projects` and `search` panel commands, never `preferences`. `read` ones only from a plugin without `invocation` and `tools`. No plugin consent or grant approval. |

The stock v2026.1212.0 release (6110134a) supports API 1 only. The
[qualification record](../reference/plugin-platform-qualification.md) lists which pairings
CI exercises. Check `plugins.protocol` for majors, contracts, slots,
reload and bridge limits. A missing method means API 1. A remote caller advertises
`plugins.catalog.v2` to receive the expanded catalog, as paired desktops and browsers do. Phones
don't, so a main panel reaches them only when it declares `clientApi: 1`. Execution and data stay on
the selected host. Only the local desktop can delete project data. Providers own approval decisions.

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
  on the desktop's `quirky.resync` notification, which `onPanelResync(handler)` receives.
  `onPanelShown(handler)` runs when the
  panel's tab is shown again after being hidden (the `quirky.shown` topic), so a tab left open
  can catch up; older hosts never send it. `onPanelHidden(handler)` (the `quirky.hidden` topic) runs
  when the tab is hidden, so the panel can stop following what nobody sees. Older hosts don't
  send that either, and no message tells a panel that its tab was closed. Keep a versioned view in preferences
  for document replacements. Discard responses superseded by a later request.
  To transfer transient view state between open desktop documents, call
  `registerView(1, capture, restore)` from the panel entry point or use
  `window.quirky.view(1, capture, restore)`. Return non-sensitive JSON from
  `capture` within 250 ms. The version and value together must fit in 32 KiB.
  The new document receives the value only for the same version, host, source,
  project, panel and grant. Validate the value in `restore`. Always support
  a cold start, including on older clients, phones and host reconnects.
- `@quirky/plugin-sdk/copy-text` exports `copyText(text)` for a panel, whose sandboxed frame can't use
  `navigator.clipboard`. Call it from the user's own click. It answers `false` when nothing was copied.
- `@quirky/plugin-sdk/paired-text` exports `forPairedDevice(value)`. A panel with `"clientApi": 1` also
  opens on paired phones and desktops. When `ctx.invocation.kind` is `paired-device`, answer for
  `ctx.invocation.projectKeys` only, and pass the answer through this function. It replaces each host path
  in any text with `[redacted-path]`, including one inside a workspace ID, so don't use the replaced ID
  in a later call. `withoutHostPaths(text)` does it for one text. Neither function removes secrets.
  Do the same in your tools command, which a paired device can call too. The host removes the paths it
  recognizes from an error your command throws.
  `panelMessages(catalogs, tag)` returns the panel's `language` and a `t(key, values)` that fills
  `{name}` slots and falls back to English. Key the catalogs by message ID or by the English text.
- `@quirky/plugin-sdk/scenario-text` exports `scenariosIn(text)`, the parser Heimdall uses for Given/When/Then
  scenarios. A scenario starts at a list entry, heading or line that begins with an ID such as `SC-2` or with
  `Scenario:`, and a `---` always ends it. Each has an `id`, `title`, `given`, `when`, `outcome` (the Then
  step), `mustNot`, `complete` and line `range`. Its ID is the written one, or a digest: of the title when
  there is no ID, and of the wording when two scenarios share an ID or title. No ID follows a scenario's
  position. `mustNot` can miss a prohibition, so show `outcome` too. Use `scenariosAcross(texts)` for texts
  that belong together. `lineKindsIn(text)` tells headings, `---` and empty lines from words by the same
  rules, so use it to show what no scenario covers.
- `@quirky/plugin-sdk/test` exports `preparePlugin(plugin, commands, events)`.
  The returned function invokes a registered handler with a test context.
  Use `.emit(event, context, payload)` for events. Run a real host test for permission,
  timing, process and persistence behavior.

## Contracts and grants

Declare each required major in `requires`. All entries below have major 1.
Unknown majors fail admission. Register declared handlers exactly once during
`prepare(registry)`. The host supplies contexts per invocation after publication.
Do not keep an invocation context in module state. Optional `dispose()` runs on shutdown.

| Contract       | Operations                                       | Grant and bounds                                                                                                                                                                         |
| -------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commands`     | `registry.command`, `registry.on`                | `panel:invoke` plus an explicit panel command list. Event listeners need `events:subscribe` and access to the source.                                                                    |
| `storage`      | `get`, `keys`, `set`                             | `storage` grants 1,024 keys, 256 KiB per value and 5 MiB total. Use a preferences command for writes.                                                                                    |
| `secrets`      | `get`, `set`, `delete`                           | `secrets` keeps short text sealed by the host's secret store. `set` fails where the system can't seal it, such as on many headless hosts.                                                |
| `records`      | `get`, `list`, `commit`                          | `records:own` grants scoped records. A transaction checks up to 100 expected revisions. Use 0 for creation. The record quota is 100 MiB per plugin.                                      |
| `jobs`         | `enqueue`, `checkpoint`, `cancel`, `verify`      | `jobs:own` and a declared handler ID, version and worker command. Use epoch milliseconds for `dueAt`.                                                                                    |
| `jobs.waits`   | `jobs.wait`, `jobs.signal`                       | Needs `jobs@1` and `projects@1` or `profile@1`. See [Durable waits and signals](#durable-waits-and-signals).                                                                             |
| `checks`       | `checks.wait`, `checks.control`, `checks.status` | Needs `jobs.waits@1`, `projects@1`, `pullRequests@1` and `invocation@1` with `jobs:own`, `projects:read` and `pullRequests:read`. See [Waiting for a CI check](#waiting-for-a-ci-check). |
| `agents`       | `completed`, `inspect`, `start`, `message`       | `agents:read`, `agents:launch` and `agents:message` are separate. Use opaque references. Prompts are limited to 4,096 characters.                                                        |
| `requests`     | `send`, `verify`                                 | Declare the provider, name and version. The caller needs `requests:send`, an authenticated invocation and a project granted to both plugins.                                             |
| `plugins`      | `call`                                           | `plugins:call`, an exact declared target, name and version, and an export allowing this consumer in the same project                                                                     |
| `ui.slots`     | Workspace, status and Settings actions           | Declare localized titles, built-in icons, a predicate and a command.                                                                                                                     |
| `sidebar`      | Desktop workspace links and resource lists       | `sidebar:contribute` and a workspace slot with a main panel. Up to 500 items per slot.                                                                                                   |
| `search`       | Results in the command palette                   | `search:contribute` and a workspace slot with a main panel. Up to 50 items per reply. See [Search results](#search-results).                                                             |
| `services`     | `window.quirky.service.fetch(id, path, init)`    | `service` plus a declared port and health check. Use a loopback listener and verify the injected service token.                                                                          |
| `agentHarness` | `contributes.agentHarnesses`, no worker calls    | `agentHarness:run`, then the owner allows each agent. See [Agent harnesses](#agent-harnesses).                                                                                           |
| `chatView`     | `contributes.chatViews`, no worker calls         | `chatView:appCode`, then the owner allows each view. See [Chat views](#chat-views).                                                                                                      |

These contracts also have major 1. The
[manifest validator](../../src/shared/plugins/plugin-manifest.ts) enforces what each one needs.

- `agentHarness.durable` is required with the [`pi-durable` driver](#the-pi-durable-driver), and
  refused without it.
- `avatarReadActions`, `avatarCreateActions` and `avatarStatusActions` mark subsets of
  `contributes.avatarActions`. Creations and status edits cannot also be reads.
- `avatarPreviewActions` marks other writes in `contributes.avatarActions` whose change the
  owner always reviews. Each entry names the read action that previews it.
- `editorLocation` pairs `editorLocation:read` with an `openPanel` command that declares
  `"selection": "editor"`.
- `editorLocation.range` extends it. A command that declares `"selection": "editorRange"` also gets
  the exact `workspaceId`, the whole `lines` the owner selected, and `unsaved` when the buffer
  differs from the file on disk.
- `captures` needs `captures:review` and `contributes.captureReview`. See [Captures](#captures).
- `projectActivity` needs `projects@1`, `invocation@1`, `projectActivity:read` and `projects:read`. See
  [Project activity](#project-activity).
- `panels.session` adds `panel: true` to `ctx.invocation` when a `project`, `projects` or `search` panel
  command came through a panel the host opened, on the desktop or a paired device. A command invoked any other
  way, such as `plugins.invokeCommand`, never has it. It needs `invocation@1`.
- `panels.badges` needs an internal `project` panel command. `panels.dock` needs a main panel.
- `projects.relatedReads` needs `projects@1`, `invocation@1` and `projects:read`.
- `ctx.projects.catalog()` of `projects@1` adds the `branch` of a worktree only for a plugin that
  provides `agentManifest` version 1 to `quirky.host`, because that answer depends on the branch.
  An update that adds this provider needs the owner's approval again.
- `profile.setup` needs a `profileSetup` entry and `profile:own`.
- `schedules` allows `"onActivation": true` on a job. It needs `invocation@1` and
  `projects:read`.

### Durable waits and signals

`jobs.waits@1` parks a job until a result arrives, without a lease or a running worker. It needs
`projects@1` or `profile@1`, because every key names a granted project. Listing it in `requires` means an older host refuses that version. To keep working on older hosts, leave it
out and check `context.contracts['jobs.waits'] === 1`. Raise the job handler's `version` when it
starts waiting, so a downgraded plugin doesn't receive work it can't read.

- `ctx.jobs.wait({ lease, checkpoint, wait: { projectKey, operationId, occurrence, attempt, signal: { name, version }, deadline? } })`
  saves the checkpoint and releases the lease in one step. It returns `waiting`, or `woken` when the
  signal had already arrived.
- `ctx.jobs.signal({ projectKey, operationId, occurrence, attempt, signal, payload, expiresAt? })`
  returns `stored`, `woken` or `closed`. Command and `agent.session.completed` handlers can call it.
- The next claim of a woken job carries `wake`: `{ kind: 'signal', key, signal, payload, receivedAt }`
  or `{ kind: 'timeout', key, deadline }`.

Name the key after what you await: `operationId` is the operation whose outcome you want,
`occurrence` is which outcome, and `attempt` counts your retries from 1. A key settles once.

- A wake repeats until your next `checkpoint` or `wait`. Save the key with your own state change and
  ignore one you already applied.
- A claim without `wake` for a job that was waiting means: read your own state again.
- Send the same value when you retry a signal. Reordered object keys count as a different payload
  and are refused as `revision_conflict`. If a `wait` reply is lost, the retry gets `stale_lease`;
  the claim loop still delivers any wake.
- A signal received before the deadline wins. Deadlines are wall-clock, checked about every
  2 seconds, later while another of your jobs runs, and not while the plugin is off.
- After a grant change, register the wait again from a new job. Stored signals are kept. A wake the
  old job hadn't acknowledged moves to the new one, and `wait` returns `woken`. The old job is
  removed, so its `operationId` can be enqueued again.
- Payloads are JSON objects up to 64 KiB, and a waiting checkpoint up to 896 KiB. Each project holds
  1,000 unread signals and each grant set 1,000 waiting jobs. A signal expires after 7 days, or up
  to 30 with `expiresAt`. Settled records are kept for 30 days.

Errors: `scope_denied`, `stale_lease`, `occurrence_closed`, `revision_conflict`,
`unsupported_schema`, `quota_exceeded`, `invalid_expiry` and `payload_too_large`.

### Waiting for a CI check

`checks@1` parks a job until a CI check that already exists finishes on the revision you name. The
host follows the check, so no worker or agent runs meanwhile, and the wait survives a restart and
runs on a headless host. The host only reads: it can't start or rerun a workflow, push, or grant a
repair.

- `ctx.checks.wait({ lease, checkpoint, wait: { projectKey, operationId, occurrence, attempt }, task: { id, generation }, workspaceId, check, revision, runId?, budget: { expiresAt, reads } })`
  saves the checkpoint and releases the lease, like `jobs.wait`. It returns `waiting`, or
  `unsupported` with a `reason` and leaves the job yours. Pass `runId` when more than one run on the
  revision has a check with that name (`check_ambiguous`).
- `ctx.checks.control({ projectKey, task, state })` tells the host what your controller decided:
  `active`, `paused`, `over_budget` or `stopped`. While a task is paused or over budget, nothing is
  read and nothing wakes. `stopped` cancels its waits for good. A higher `generation` takes the task
  over: earlier waits and wakes are cancelled, and calls from the old one fail with
  `controller_superseded`. Starting a wait never resumes a paused or stopped task, not even with a
  higher `generation`. Send `active` first.
- `ctx.checks.status({ projectKey, operationId, occurrence, attempt })` returns the state, the reason
  and the saved result, or null for a key the host doesn't know.

The wake carries the signal `checks.result` version 1, which only the host can send to a plugin that
declares `checks@1`. Its payload is
`{ task, run, expected, result }`, where the last two are [shared check results](#shared-check-results).
`expected.grant` is your task and generation. A failed, canceled or skipped check wakes the job too,
so read `result.status`. A runner failure is `unavailable` with a reason that starts with
`infrastructure_`.

Before the job starts, the host reads the task state, the workspace and the published branch head
again. A wait that no longer matches closes with its job cancelled and no wake, and
`checks.status` gives the reason:

| Reason                                               | Meaning                                              |
| ---------------------------------------------------- | ---------------------------------------------------- |
| `attempt_superseded`                                 | The run was rerun                                    |
| `published_revision_changed`                         | The remote branch moved, for example by a force-push |
| `input_changed`, `uncommitted_changes`               | The workspace has another commit or edited files     |
| `controller_superseded`, `task_stopped`              | A later generation took over, or you stopped it      |
| `wait_expired`, `read_budget_spent`, `job_cancelled` | The budget ran out, or you cancelled the job         |

A wake repeated after a crash is checked again too. Save a checkpoint before you edit files, commit or
push, or your own change closes the wait and cancels the job.

If a new version of your plugin drops `checks@1`, the host stops reading runs for it. A wake that is
already queued is still checked and delivered, and so is a result read in the last 5 minutes. Any other wait
closes when its budget ends.

If your task needs to hear about a wait that closes, enqueue your own job for `expiresAt` and read
the status there. A provider outage closes nothing: the wait stays open with the reason
`provider_unavailable` until its budget ends.

The host has no webhook endpoint, so it reads each run at most every 30 seconds, slower as the wait
gets longer or the provider fails, and shares one read between every wait on the same run. It
supports GitHub Actions and GitLab CI in worktrees on the host that runs the plugin. Folders
(`folder_without_revision`), SSH workspaces (`remote_workspace`), other providers
(`provider_unsupported`) and checks with no run behind them (`run_unidentified`) are refused. A pull
request run is identified by its head commit, so a later change to the base branch isn't noticed. The
published branch is the one the host would push to. If the local branch tracks a branch of another
name on `origin` or `upstream`, a force-push there isn't noticed.

### Reading pipeline runs

The host no longer has a pipeline runs contract: `pipelines.runs`, `pipelines:read` and the
`pipeline.run.changed` event are gone. The `quirky.pipelines` plugin provides `runs.list`,
`runs.get` and `runs.changes`, version 1, through `requests@1`. Call
`ctx.requests.send({ pluginKey: 'quirky.pipelines', name: 'runs.list', version: 1, projectKey,
input: { limit: 25 } })` and declare the same route in `contributes.requests`. Poll
`runs.changes` with its cursor in place of the old event.

Only the consumers named in the
[Pipelines manifest](../../plugins/pipelines/quirky-plugin.json) can call these routes:
`quirky.issues`, `quirky.workstreams`, `lab.run-history`, `quirky.evaluations` and
`quirky.avatar` (`quirky.avatar` has no `runs.changes`). A plugin with any other key cannot read
pipeline runs until the provider lists it. Both plugins need a grant for the project.

`runs.changes` returns a `null` cursor at the end of the feed. Resume from the last event's cursor,
not from that `null`. Late usage changes a run's cost without an event or a new revision, so list
the runs again to see it. The [Evaluations plugin](../../plugins/evaluations/README.md) does both.

`quirky.project-resources` can only call `runs.recent`, version 1. It takes `{ limit? }`, up to 10, and
answers with the last runs and the files they declared as outputs, without costs, sessions or check
results. A run that is `completed` there has ended. Whether it was verified is in `run-delivery`.

To follow one run instead of polling, declare a `liveResourceReads` entry for
`quirky.pipelines`. This is opt-in. The three routes above stay as they are, and starting or
stopping work still goes through `runs.start`, `operations.get` and the other request routes.

| Type               | Key                 | Holds                                                                     | Consumer                                      |
| ------------------ | ------------------- | ------------------------------------------------------------------------- | --------------------------------------------- |
| `run`              | the run ID          | The run and a summary of each stage, costs                                | `lab.run-history`                             |
| `run-status`       | the run ID          | The same without costs                                                    | `lab.run-history`, `quirky.project-resources` |
| `run-stage`        | `<runId>.<ordinal>` | One stage's gates, checks, sessions and cost                              | `lab.run-history`                             |
| `run-cost`         | the run ID          | The run's cost and how it splits between stages                           | `lab.run-history`                             |
| `run-verification` | the run ID          | Each stage's required check and what it found on which commit             | `lab.run-history`, `quirky.project-resources` |
| `recent-runs`      | `recent`            | The project's 20 newest runs with stage and progress, without costs       | `lab.run-history`                             |
| `run-delivery`     | the run ID          | One summary, derived from `run-status`, `run-cost` and `run-verification` | `lab.run-history`, `quirky.project-resources` |

- `run` and `run-status` have one record named `run` and one `stage.<ordinal>` per stage. A
  change carries only the records that changed. `totals` counts everything a stage has.
- `run-stage` lists 50 checks, sessions and decisions and 100 gates a page, oldest first. Add
  `.1` to the key for the second page, `.2` for the third and so on. A page past the end is `missing`.
- `lastEventId` on the `run` record is a `runs.changes` cursor, so a reader can go back to polling
  without missing an event.
- A late cost moves `run` and `run-stage` even when the run ended long ago, and so does a later run
  that resumes one of its agent sessions. Neither moves `run-status`, and nothing in that type says
  that costs exist.
- While costs are incomplete, `coverage.missing` names `cost.micros`. When usage hasn't been read
  for five minutes, `health` is `degraded` with the reason `usage_late`.
- `run-delivery` has a `summary` record and one `stage.<ordinal>` per stage. `delivery` is `running`,
  `stopped`, `verified`, `unverified` or `unknown`. Only `verified` means that the run completed and
  every required check passed on the attempt, round and newest commit of its stage, with no agent at
  work after the last check. An owner's approval is `unverified`. Anything missing, stale, withheld or
  read from another revision of the run makes it `unknown`. `sources` gives the state and revision
  behind each part.
- `recent-runs` has one record per place in the list, `recent.0` for the run that changed last. The
  phone and paired browser use it to pick a run, then follow that run's `run-delivery`.
- Paired devices can read all of these except `run-stage`, because check output can name files on
  the host.

### Reading ownership

The optional [Ownership plugin](../../plugins/ownership/README.md) provides `lookup`, version 1, through
`requests@1`. It says who owns a path, behavior or contract at one commit. The same rules apply: declare
the route, be listed as a consumer, and keep working when the plugin isn't there.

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

When a workspace menu, badge or status action opens the panel, `onPanelSlot` receives
`workspaceKey` instead: the `folder:<id>` or `worktree:<id>` the action was used on.
`resourceId` is only ever one of your own IDs. Older hosts never send `workspaceKey`, so
treat it as optional.

To open the resource from an existing row, include `workspaceKey` (`folder:<id>` or
`worktree:<id>`) and its `hostId` (defaults to `local`). Worktrees must belong to the
specified project. For a granted folder, `homePath` can match its exact path instead
of its key. A project can link an existing folder by its opaque workspace key, for
example after an import. This does not grant access to the folder's files. Folder-scoped
items can bind only their own folder. A workspace key takes precedence over a path.
When multiple items claim one row, that row keeps its normal behavior and the
resources remain separate. The sidebar refreshes on plugin changes and every
30 seconds while visible. Older hosts need an update before accepting this contract.

### Search results

To answer searches in the command palette, add `search: 1` to `requires` and request
`search:contribute`. Add `"search": {"command": "notes.search"}` to a workspace slot that opens a main
panel. The named command must be an internal panel command with `access: "search"`, and the plugin's own
panel can call it too. It runs with the read-only host methods.

Quirky calls it with `query` (up to 200 characters), an optional `limit` (up to 50), and `projectKeys`
when the user filtered the palette by project. The command can accept more fields, such as a `cursor`,
for its panel. `context.invocation.projectKeys` already holds only the projects that this caller can use
and asked for. Filter on it before you match, rank or count anything. It can be empty, and then the reply
is empty too. Quirky rejects a reply that names any other project.

```json
{
  "ok": true,
  "value": {
    "items": [
      {
        "route": "quirky://notes/4f0c",
        "projectKey": "project:example",
        "project": "Example",
        "title": "Runner costs",
        "matches": [{ "field": "note", "excerpt": "The July baseline", "use": null }],
        "uses": [
          {
            "route": "quirky://notes/91ab",
            "kind": "collection",
            "name": "Costs",
            "basis": "curated"
          }
        ],
        "useCount": 1
      }
    ],
    "total": 1,
    "nextCursor": null
  }
}
```

- `route` comes back as `resourceId` in `onPanelSlot`. It must name nothing by itself, because a user can
  copy it. Check access again when it is opened, and answer a missing item and a forbidden one the same way.
- `field` says why it matched: `name`, `address`, `text`, `note` or `use`. For `use`, the match is in what
  one use says about the item, and `use` names it.
- `basis` is `curated` when a person put the item there and `observed` when an agent was only seen using it.
- `{"ok": false, "code": "…"}` shows that this plugin couldn't be searched, next to the other results.

Paired desktops search a host's plugins with the device's own grants. Older hosts refuse a plugin that
requires this contract, and older clients don't ask.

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
pages from the executing host and follows the open run live. Restart pagination on `cursor_expired`. A result may
cover the current state, saved history or degraded storage. Use `quality` with
`currency` and decimal-string `micros`. Missing usage has no numeric value. A
partial sum omits unknown usage and mixed currencies cannot be added.

The [Follow-ups example](../../examples/plugins/follow-ups/README.md) uses completion event IDs
as operation IDs. Reconcile against `agents.completed` after gaps. Event delivery can
repeat. Workflow requests and responses are limited to 1 MiB. Job leases expire in
60 seconds. A new generation can reclaim an unfinished job. An unknown handler
version or repeated abandoned attempts pause the job. Checkpoint with the current
lease. The host counts launch receipts against the configured limit for the scope,
except those for a launch it can prove never started.

`agents.start`, `agents.message` and `projectAlerts.send` record a receipt before they
act. Repeating an operation ID returns the recorded result, and runs the effect again only
when nothing was sent the first time. Changed input is `revision_conflict`. A result that
arrives after the job lease expired is still recorded: that call returns `stale_lease` and
the next claim of the job reads the result.

Receipts belong to the plugin's current set of project grants. Changing that set starts an
empty one: the same operation ID runs again, including an unresolved effect, and the launch
limit starts over. Restoring the earlier set brings its receipts back.

A write or launch that loses confirmation can return `outcome_unknown`. Inspect the
actual session or Issue and receipt before intervening. Do not invent another operation
ID to force a retry. Owner decisions bind the exact text, project, base revision,
operation ID and digest. The authenticated Avatar caller can discover and read
the `reminders` export with `plugins.listExports` and `plugins.readExport`.
It receives IDs and statuses only.

### Avatar actions

An API 2 worker with `tools@1` can opt in with `"avatarActions": 1` in `requires`
and a list such as `"avatarActions": ["append"]` in `contributes`. Expose only
project actions that are safe for Avatar to request, including launches that retain
owner approval. Validate the input in the worker and restrict results to what the
caller needs. Keep commands that decide approvals private. The tool receives an
`avatar` invocation with one project and a session identifier scoped to that project
and plugin.

The local Avatar calls `plugins.listActions` to discover the selected project's
actions. The host intersects approved declarations with the live tool catalog.
Every declared read is listed. Writes are listed per plugin and project, whole or
not at all, within a size budget, and each entry of a project listed whole carries
`listedInFull: true`.
`plugins.runAction` takes the listed plugin key, project key, generation, version,
name and a matching input object. It uses Avatar's scoped write policy. A reload,
disabled plugin or revoked grant invalidates the selection.

An entry in `avatarPreviewActions`, such as
`{ "name": "save", "summary": "Edit note", "preview": "preview_save" }`, puts the change itself
on the approval card. Before asking, the host calls the preview read with
`{ "action": "save", "input": { ... } }`. Return `{ ok: true, value: { title, lines, recordId } }`,
where `lines` describe the whole change, or `{ ok: false, code, message }` to refuse it before
the owner is asked. The host shows control and formatting characters as code points and refuses
a preview over 24,000 characters. It reads the preview again after approval and runs nothing if
the lines differ. Standing allow rules don't skip this review, and the write is refused with
`review_required` when Quirky can't prepare it. Bind the write to the record's
revision, because the record can still change between that read and the write. Choosing the
answered card under **Recent** in Needs you opens the plugin's main panel with `slotId` set to
`record` and `resourceId` set to `recordId`.

The Pipelines plugin exposes `runs_apply` and `one_off_start`, and previews its definition
creations, copies, edits, archives and restores. Workstreams exposes
`workstreams_create`, which can start its coordinator with `launchOrchestrator: true`.
Each `plugins.runAction` request is held for the owner's approval of the exact action
and input before execution. A request whose name isn't among a plugin and project's
actions listed in full, whose generation is stale, or whose input doesn't match the
listed schema, is sent back to Avatar before any approval is shown. The refusal names
the listed actions, the plugin's current generation and the action's input schema, so
Avatar can retry without reading the listing again. These actions don't let Avatar answer
owner-only stage or workstream decisions.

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
   directory to a protected backup, including SQLite sidecars, each plugin's private
   `plugin-data/<plugin key>/` directory (Pipelines keeps `pipelines.db` there),
   `plugins-data/` (which holds `workflows.sqlite`), the lockfile and `plugin-dev`
   selections. Verify readability on a separate copy. Keep the original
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
- A start for work that a loop's agent began is refused with `scope_denied` while the loop can't pay for it,
  such as after it ended. Nothing started, so the same `operationId` can be used again. This also goes for
  chats and for starts under a lease that the work acquired.

Retrying with the same `operationId` never starts a second agent, also after a restart. A
call that rejects instead of returning `refused` has an unknown outcome: show it to the user
and do not retry under a new id.

`ctx.sessions.inspect` adds `asleep: true` to `ended` when the agent's process has stopped but
opening its terminal resumes it. Starting a new agent then leaves the user with two. `stop` closes
that terminal. It rejects if the host can't find or close the terminal, and says that the user has to close it.

With `sessions.directory@1`:

- `ctx.sessions.agents({ projectKey, workspaceId? })` lists detected, enabled agents and
  marks the user's default. With `details: true` each agent also carries `defaultModel` (the
  model it starts with by the owner's settings, null for its own), `isStructuredNativeChat`
  (whether this host can open a structured chat for it in the workspace) and `skills` (the
  skill names it can load there, plugin skills as `<plugin>:<name>`), and the result carries
  top-level `skills` for the workspace. Only pass `details` when
  `context.contracts['sessions.catalog'] === 1`; an older host rejects the field.
- `ctx.sessions.cancelTurn({ operationId, projectKey, sessionId, turnId? })` cancels the
  current turn without stopping the session, only for sessions this plugin launched. With
  `sessions.turnControl@1`, `inspect` also reports `lastActivityAt`, `hasCompletedTurn`,
  `turnId` and minimal `toolCalls` (failures carry a `signature`, never raw output).
- `ctx.sessions.list({ projectKey })` lists open agent chats and terminals in that project.
  `unavailable` says why one cannot take a prompt, such as a terminal agent Quirky did not
  start. Prompts, transcripts and paths are not included.
- `ctx.sessions.send({ operationId, projectKey, sessionId, prompt })` sends one prompt. The
  same `operationId` sends once.

The chat contracts below (`sessions.chats`, `sessions.limits`, `sessions.isolated`,
`sessions.readOnly` and `sessions.continue`) need no entry of their own in `requires`: `sessions@1` is
enough. Check `context.contracts['sessions.chats'] === 1`, and the same for each of the others, before
you use it. An older Quirky then refuses only the call, not your whole plugin. You can still list one,
and then an older Quirky doesn't load the plugin.

With `sessions.chats@1`:

- `ctx.sessions.startChat` takes the parameters of `launch` without `interactive` and
  `continueSessionId`, needs a `prompt`, and starts a chat that has no tab. It never starts a
  terminal: an agent that can't run as a chat here is refused with `chat_unsupported`. The
  chat can work in a folder your plugin created. It returns once the chat and its prompt are
  saved, before the agent runs.
- The chat's permission mode is the one the person chose for that agent's new chats. You
  can't pass one. Nobody but the person answers its questions and permission requests, so it
  stays `waiting` until they do.
- `title` can be read by other agents. Don't put anything in it that the agent shouldn't know.
- The `systemPrompt` and `prompt` together can't start with a slash, because agents read that as a
  command. Such a start is refused with `launch_failed`.
- Repeating a start with the same `operationId` answers the first chat's `sessionId`, also after a
  crash or a restart, after its cost limit was lowered, and after it was stopped, even when it was
  stopped because your plugin lost access. A repeat never stops that chat. If it asks for something else,
  it is refused with `operation_reused`. If you get `operation_reused`, your plugin used one
  operation ID for two different starts. Another `title` or `effort` is ignored.
- Repeating a start tells you in `promptDelivered: false` that the agent never received its
  prompt, as when Quirky quit before handing it over. Quirky doesn't send it again.
- `ctx.sessions.readChat({ projectKey, sessionId })` reads a chat that your plugin started in
  that project with `startChat`, also after a restart. Anything else is `found: false`. `startedAt`
  and the other times are ISO strings, except `limits.deadlineAt`.
- `newestTurn` is the agent's newest turn: which of your operations it answers (`null` for a
  person's message), how it ended, and when. Only `completed` means that the agent finished.
  `unknown` means that nothing recorded how it ended.
- `undelivered` names your newest message when it never reached the agent, with the reason. No answer
  will come for it, and `cost.isComplete` may then stay false. So check this before you wait for the
  cost.
- `model` is the model the chat is set to: the one you asked for, else the person's own default, or
  what a person changed it to. `newestTurn.model` is the one the agent named in its replies. Only Claude names
  one, sometimes with a date at the end. It is `null` for other agents and for older turns.
- `ctx.sessions.readReply({ projectKey, sessionId })` gives the last text the agent wrote in its newest
  turn, not the whole conversation, for the same chats as `readChat`. It works after `stop` and after a
  restart. `text` is at most 262,144 bytes. `isComplete` is false if Quirky cut it, or if the turn failed or was
  interrupted.
- `reply` is `null` while the agent works, when the turn wrote no text, and when `readChat` has a
  `refusal`. Right after `continueChat` it can still be the reply before. So compare
  `reply.operationId` with the operation you wait for.
- `ctx.sessions.stop` ends the agent and keeps the chat. State, cost and reply stay readable. It isn't
  final: `continueChat`, or a person who writes in the chat, starts the agent again.
- `agentEnded` is true only with proof that the agent's process is gone. `unverifiable` means
  that Quirky can't tell. A finished chat's agent is also shut down once it has been idle for
  a while, so a chat can go from `idle` to `ended` by itself.
- `cost.micros` is what the chat's own turns cost so far, in millionths of a US dollar. Treat
  it as final only when `isComplete` is true, which it can be both at rest and once the chat has ended.
  An agent that reports no cost has the quality
  `unavailable`.
- `hasOtherMessages` is true once anything but the first prompt and your `continueChat` messages
  was sent in the chat, whoever sent it, your own `send` included.
- `permissionMode` is `agent-default` for an agent whose chats offer no modes.

With `sessions.limits@1`, `startChat` also takes `limits: { costMicros?, activeMs? }`:

- `activeMs` works for every agent. It counts from your request by the clock on the wall, so
  waiting for a person counts too. At the deadline Quirky stops the agent and keeps trying until
  its process is proven gone. `state` stays `unverifiable` until then.
  `endedBy` is `'time'` only if the agent still had work then.
- `costMicros` works for Claude only, with a `model` you name and whose price Quirky knows.
  Otherwise the start is refused with `limit_unsupported` or `model_unpriced`, and nothing
  starts. You can then ask again with `activeMs` alone.
- The cost limit is an allowance, not a cap. Claude finishes the reply in progress, so a chat can
  go over by one reply. `limits.overrunMicros` says by how much. Programs that the agent starts in
  a shell, such as another agent, aren't counted.
- A chat with a cost limit can't use subagents. In a chat with either limit the agent can't use
  the `quirky` command, apart from ending a pipeline stage.
- A person can write in the chat, but nothing starts once a limit has ended it. `/clear`, a
  rewind, another model and another agent are refused.
- A chat with a limit stops when Quirky quits, with `endedBy: 'app-closed'` if it was still
  working. Quirky never continues it by itself.
- A repeat must ask for the same `limits` as the first request, or it is refused. Ask for the first
  ones also after `continueChat` lowered the cost limit.
- When Quirky starts a chat's agent again, it takes the agent's own running total as going on from
  before. If a crash made Claude lose the last part of that total, Quirky can't tell, and counts too
  little. This hasn't been tried with a signed-in Claude.

With `sessions.isolated@1`, `startChat` also takes `isolation: 'no-personal-settings'`. The agent
then runs without the person's own settings and keys, at every start of that chat. Only Claude Code
2.1.284 or later can, and only when it signs in with an account or an API key from the environment.
Otherwise the start is refused with `access_unsupported`, and nothing starts. The version is only
known when the agent starts: with an older one the chat is saved, but its prompt is never delivered.

- Claude reads the project's own settings and instructions, and an organization's managed ones. It
  gets no personal settings, hooks, memory, plugins, MCP servers, launch arguments or shared
  skills, and none of the instructions in folders above the workspace.
- It keeps only the tools for work in the workspace. Web tools, `Monitor`, schedules, cloud agents,
  agents in another worktree and any tool that Quirky doesn't know are refused.
- A project is refused if its Claude settings change the sandbox, or allow a folder or a website
  (`WebFetch(...)`) outside it.
- It gets a short list of environment variables: the basic ones, proxy and certificate settings,
  and its own sign-in. All others are removed, also those the person set for this agent. Quirky's
  log names them, without their values.
- Shell commands run in Claude's own sandbox, without network access and without the home folder.
  Programs that keep files elsewhere in the home folder can fail. Claude's file tools are refused
  any path outside the workspace, links included, and can't change Claude's settings files or
  anything in `.git`.
- Git commits under the person's name and email, but refuses `https` and `ssh`, and `gh` isn't
  signed in.
- The person's permission mode stays as it is. In "Ask", every command still waits for them.
- A person can write in the chat. `/clear`, a rewind, another model and another agent are refused,
  and the agent can't use the `quirky` command, apart from ending a pipeline stage. The chat stops
  when Quirky quits.
- A repeat must ask for the same `isolation` as the first request, or it is refused.

**This isn't a wall, and it isn't proven yet.** The agent runs as the same macOS user, can use the
socket of the `quirky` command, and can write to the repository's shared `.git` folder. The
project's own hooks run outside the sandbox. No test on a Mac where Claude is signed in has shown
yet that Claude still signs in, that files outside the workspace can't be read, that the network is
closed to shell commands, that commits work, and that a stage can be handed over. Don't give such a
chat anything it must not find out.

With `sessions.readOnly@1`, `startChat` also takes `access: 'read-only'`, for a chat that only
reads, such as a judge. Everything above holds for it too, with or without `isolation`, so it is
refused with `access_unsupported` in the same cases, except that the project's settings don't
matter: it never reads them. Beyond that:

- Only Claude can. Every other agent is refused with its reason.
- Claude has the tools `Read`, `Grep` and `Glob` and no other: no shell, edits, subagents, skills or
  questions. Every other call is denied at once, whatever the person's permission mode, and nobody
  is asked. The chat shows the mode "Read only", which can't be changed; an older app shows "Ask" and is
  refused when a person picks another. `readChat` says `ask`. Claude's own slash
  commands are off too, `/compact` included, because some write files or settings.
- The three tools open files in the chat's own folder only, with links resolved. That is the
  workspace, also when it is a folder without Git. Deny rules for the rest of the home folder,
  Quirky's own files and the repository's other worktrees back this up. They leave out a link that
  leads to the workspace, because Claude would then deny the workspace too.
- Claude reads no settings at all, so also none of the project's settings and instructions. It is
  told that the session is read-only and to answer from what it has. Put what it needs in the
  prompt or in the folder.
- Quirky compares the tools that Claude reports at each turn with those three. If there is any
  other, the chat is closed for good. Claude reports them only once it has the prompt, so it can
  have begun to answer. `readChat` then has a `refusal` that names the tools: don't use that answer.
  `continueChat` is refused with `access_unsupported`. Repeating `startChat` still gives you the
  chat. A Claude without `Grep` or `Glob` goes on with what it has.
- A person can write in the chat, and so can your plugin with `continueChat`. It stays read-only,
  also after a restart. A fork or a fresh start of it is read-only too, but has none of its limits.
  It can't be opened in a terminal, where its agent would have every tool.
- It takes `limits` and a `leaseId` like any other chat. A repeat must ask for the same `access`.
- It runs on this Mac only. In a workspace on a remote host the start is refused with
  `peer_offline`. An older Quirky doesn't have `sessions.readOnly` in `context.contracts`: don't
  start the chat there, because it would refuse the unknown `access`.

Not proven on a Mac where Claude is signed in: that Claude reports exactly these tools, that its
deny rules hold, and that no file outside the folder can be read.

`ctx.sessions.accessSupport({ projectKey, agent })` needs either contract. It says whether an agent
can be isolated here, which tools a read-only chat has (`readOnlyTools`, or `null` if the agent
can't be held to reading), and in `reason` why not or what isn't proven. `filesOutsideWorkspace` is
`'not-denied'` until that proof exists.

With `sessions.continue@1`,
`ctx.sessions.continueChat({ operationId, projectKey, sessionId, prompt, leaseId?, costMicros? })`
sends one more message in a chat that your plugin started in that project with `startChat`:

- The chat keeps its workspace, agent, model, limits, isolation and access. If its agent has ended,
  Quirky starts it again with the saved conversation. If that conversation is gone, or a person cleared
  the chat or gave it to another agent, the call is refused with `conversation_lost`: it never
  starts an empty conversation instead. Only Claude's and Codex's saved conversations can be checked, so
  other agents are only continued while they still run.
- It is refused with `not_ready` while the agent works or the chat waits for a person. It never
  answers a question or a permission request.
- `costMicros` needs `sessions.limits@1`. It is a new, lower total for the whole chat. A higher one
  is refused with `limit_raised`, and the deadline never moves. To lower it, Quirky first ends an
  agent that still runs, but never one that is answering a person: that is refused with `not_ready`. `limit_reached` and `spend_unknown` say why a limited chat can't go on, and
  `access_unsupported` why a read-only one can't.
- `stop` waits for a message that is being sent, so that message can't start the agent again.
- The same `operationId` sends one message, also after a restart, and is refused with
  `operation_reused` for another message. On a repeat, `promptDelivered: false` means that the agent never received it. Quirky
  doesn't send it again.
- A prompt can't start with a slash, because agents read that as a command.

This is tested with a scripted agent only. No test on a Mac where Claude or Codex is signed in has
shown yet that an agent which was ended and continued still knows the chat's earlier messages.

With `sessions.reviewedStart@1`, a plugin can show a person how an agent will start, then start it
that way or not at all:

- `agents` adds `starts` to each agent. Each entry has the `surface` (`chat` or `terminal`) and the
  `permissionMode`: `plan`, `ask`, `accept-edits`, `auto`, `full-access`, or `own-settings` when the
  agent's own setup decides and the host can't tell.
- `launch` takes one of those entries as `reviewed`. If the agent would now start with other
  permissions, it answers `refused` with `agent_unavailable` and starts nothing. A chat that can't
  open is refused, not started in a terminal. Any plugin with `sessions@1` may send `reviewed`.
- `ctx.projects.catalog()` adds `withdrawals`, how often the owner took each approved project back from
  your plugin. Keep the number with what a person reviewed. If it changed since, ask them again.
- `ctx.sessions.receipt({ projectKey, operationId })` says what became of a launch whose reply you
  lost, and never starts one.

  | `state`   | Meaning                                                                         |
  | --------- | ------------------------------------------------------------------------------- |
  | `missing` | Nothing started. You can launch again with the same `operationId`.              |
  | `pending` | The launch is still in progress.                                                |
  | `started` | An agent started. `prompt` is `sent`, `missed` or `unconfirmed`.                |
  | `stopped` | An agent started, then the host stopped it because your plugin lost access.     |
  | `unknown` | The host can't tell. An agent may be running, so ask the person before a retry. |

  `agent` is `null` when the host stopped before it recorded the reply and the session has closed.

  For a chat from `startChat`, `prompt` is always `unconfirmed`, and `unknown` means that no reply was
  recorded. Repeat the same `startChat` instead: it never starts a second chat.

  Once it answers `started`, `inspect`, `stop` and `setTitle` accept its `sessionId` like any other.

- `ctx.sessions.draftLoop({ operationId, projectKey, workspaceId, name, prompt })` fills in New loop
  in the app. `opened` means it was sent to a window, not that anyone saw it or started a loop. Only
  a desktop command can call it, and the command must still be running.
- `ctx.sessions.loopStart({ operationId, projectKey })` says what became of the draft: `draft`,
  `pending`, `started` with the `loopId` and `name`, `missing` or `unknown`. Add `withdraw: true` to
  end a draft that nobody started. A draft lasts 30 minutes and ends when the app quits.

`draftLoop` needs a provider that lists `quirky.host` as a consumer. The host asks it again when the
person presses Start loop, because what the draft was made from can change while New loop is open:

```json
{
  "contributes": {
    "provides": [
      {
        "name": "loops.verifyDraft",
        "version": 1,
        "handler": "loop-draft.verify",
        "consumers": ["quirky.host"]
      }
    ]
  }
}
```

It gets `{ operationId }` and answers `{ ready: true }`, or `{ ready: false }` to end the draft. If
it fails, nothing starts and the person can try again.

`workspaces.createWorktree` uses `branch` as the exact branch name, and the same
`operationId` returns the same worktree.

With `workspaces.discard@1`, a plugin can make a worktree for a short trial and remove it again,
changed or not:

- `ctx.workspaces.createBareWorktree` takes the same input as `createWorktree`, but the worktree
  holds only what Git checks out: no linked, shared or copied files, no setup script and no
  first terminal.
- `ctx.workspaces.discardPreview({ projectKey, workspaceId })` returns `headOid`, `changeDigest`,
  `changedFiles` and `ignoredFiles`. The digest covers the commit, the index, and the contents of
  changed and untracked files. Ignored files are only counted.
- `ctx.workspaces.discardWorktree({ operationId, projectKey, workspaceId, expectedHeadOid,
  expectedChangeDigest, deleteBranch })` removes the worktree for good. Quirky keeps no copy, so
  save the patch before you call it. A merged branch goes with it. An unmerged branch stays, and
  `branchKept` names it, unless `deleteBranch` is true and the branch is still at
  `expectedHeadOid` and was never pushed.

A refusal has a `code`:

| Code              | Meaning                                                                |
| ----------------- | ---------------------------------------------------------------------- |
| `not_found`       | The worktree isn't on this host                                        |
| `not_owned`       | This plugin didn't make it, or it is on another branch now             |
| `active_sessions` | An agent, chat or terminal runs in it, or Quirky can't rule that out   |
| `shared`          | It is locked or pinned, or its branch was pushed or has a pull request |
| `changed`         | The commit or the digest differs from the ones you passed              |
| `too_large`       | More than 2,000 files or 200 MB changed                                |
| `unreadable`      | Quirky can't compare every change, see below                           |
| `removal_failed`  | The removal failed, or the `operationId` was used for another discard  |

`unreadable` covers a nested repository, a submodule that changed or has commits no remote has,
and a file marked assume-unchanged or skip-worktree, because your patch would miss them too.

After a crash, call `discardWorktree` again with the same input: it finishes the removal and
returns `discarded`. Worktrees made before the host offered this contract are `not_owned`.

## Agent harnesses

An agent harness is a program that Quirky runs as a chat agent. Quirky owns the chat: it
saves the history, handles questions and approvals, and serves the phone. The plugin only
names the program, so it needs `pluginApi: 2` and no worker. Declare `"agentHarness": 1` in
`requires`, the `agentHarness:run` capability and up to four entries in
`contributes.agentHarnesses`. [Add an agent](plugin-development.md#add-an-agent) shows a
complete manifest.

| Field               | Value                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `id`                | Matches `^[a-z][a-z0-9-]{0,26}$` and is unique in the plugin.                                                               |
| `title`             | The agent's name, 1 to 40 characters on one line.                                                                           |
| `icon`              | Optional `.svg` or `.png` in the plugin, up to 32 KiB. Phones show a generic icon for SVG.                                  |
| `driver`            | `pi-rpc` for Pi's RPC protocol, `acp` for the Agent Client Protocol, or [`pi-durable`](#the-pi-durable-driver).             |
| `command`           | A program name found on the login shell's `PATH`, or `./` and a file in the plugin. No absolute paths, `..` or backslashes. |
| `args`              | Required, may be empty. Up to 32 strings of up to 1,024 characters each.                                                    |
| `version.args`      | The arguments that print the version. Defaults to `["--version"]`.                                                          |
| `version.label`     | Literal text that comes before the version, up to 40 characters.                                                            |
| `version.supported` | Space-separated comparators on full versions that must all hold, such as `>=1.5.0 <2.0.0`. No `^`, `~` or `\|\|`.           |
| `install`           | Optional install command on one line, up to 512 characters. Quirky shows it and never runs it.                              |
| `extension`         | Optional, `pi-rpc` only: code Quirky loads into the agent. See [Agent extensions](#agent-extensions).                       |

With `pi-rpc`, Quirky adds `--mode rpc` and the session flags itself. The manifest can't
pass `--mode`, `--print`, `-p`, `--no-session`, `--session`, `-r`, `--resume`, `-c`,
`--continue` or `--fork`, and `--provider` needs `--model`.

### The version label

Quirky runs `command` with `version.args` and takes the first `x.y.z` after the first
`label` in the first 4 KiB of output. With the label `Pi-Bolt`, the line
`Pi-Bolt 1.5.0, Pi 1.10.0` gives 1.5.0 and ignores Pi's number. The label is plain text,
so there is no pattern to write. The program has 5 seconds to answer and should exit 0.

### Approval

Quirky offers the agent only after the owner allows it from the plugin's row in Settings →
Plugins. The dialog shows the full command, the file it resolves to and the access it gets.
A plugin made only of agents and chat views asks for no other consent. One that also has a
worker, panels or other contributions needs both.

Quirky asks again when any of these change:

- the driver, `command`, `args` or `version.args`
- the path the command resolves to
- the contents of a `./` program bundled in the plugin

Each installed update moves a bundled program, so Quirky asks about that agent again after
every update. For a linked folder the path stays the same, and only a changed program asks.

It doesn't ask when you upgrade a program on the `PATH` that stays at the same path, or when
an update changes that agent's title, icon, label, supported range or install command. A
linked folder and an installed copy are approved separately.

The dialog shows only the chat command when `version.args` is one plain flag: `--version`,
`-v` or `-V`. Any other version check is shown as a second command.

Approval and version are checked again before each chat starts. If the program is missing
or its version is unsupported, the chat doesn't start and Quirky shows the install command.
Existing chats stay readable.

### Access and limits

A `pi-rpc` agent always runs with full access. Pi's protocol has no approval mode, so tools
run without asking and Quirky can't limit what the program reads, changes or sends. It also
uses the owner's Pi folder (`PI_CODING_AGENT_DIR`, or `~/.pi/agent`), so it shares Pi's
sign-ins, settings, extensions and sessions. An `acp` agent keeps the permission modes of
ACP agents, but it is still a process running as the owner.

A plugin's files can total at most 50 MB. Install a larger program separately and name it
in `command`.

### The pi-durable driver

`pi-durable` runs an agent whose work is saved by the program itself, so it goes on after a killed worker, a
crash or a restart. [Pi Durable](../../plugins/pi-durable/README.md) is the only agent on it. It is
experimental and not bundled with Quirky. It calls no AI model until a person approves one on the host: its
answers are fixed practice text.

**Why it has its own driver.** ACP has no message id to look a lost message up by, cancels running work to
steer, and drops an approval when the agent restarts. Adding private requests to ACP needs the same new
code and leaves two records of every turn. `pi-rpc` runs a Pi program with Pi's own
sign-ins, settings and sessions, and this agent never reads those. [The comparison](../reference/pi-durable-decision.md) has the evidence.

**What an older host does.** The manifest needs `"agentHarness.durable": 1` in `requires` beside
`"agentHarness": 1`. A host from before the driver refuses the plugin, and its message names `driver` and the
ones it does know. The contract is what a host that knows the driver, but not this version of it, refuses by
name. No host runs the agent through ACP or `pi-rpc` instead. If the driver goes away, turn the plugin off: its chats
stay readable, and any of them can continue with another agent.

**Why one file.** The library installs 92 packages, 105 MB, over the 50 MB limit for a plugin's files. The plugin
ships one 1.1 MB file, and the app depends on none of those packages. `command` must be a `./` path, so
the approval covers the exact file that runs. The host runs it on its own runtime, without the
tokens in your environment.

**Messages.** Each message is saved under its chat and its own id, with a digest of its text. A retry of one
id makes one submission, the same id with other text is refused, and two equal texts with different ids
are two messages. When nobody can tell whether a message or an edit went through, the chat says so and
a person settles it. Later edits wait for that answer.

**Saved sessions.** Each one is a folder of its own, beside the chat's other data on the host that runs it.
That is the same for a git worktree, a plain folder and an SSH host, and nothing is written to the workspace.
The program can't copy or rewind a saved session. After a fork or a rewind, Quirky starts a new one from the
visible messages, and the chat says so. If the saved session is missing, the chat stays readable and refuses
to go on.

**Models.** The host that runs the chat holds the approved models, their keys and the spending record. The program
holds none of them. It asks the host before every HTTP request, and the host answers with a loopback address and
headers for that one attempt, or with a reason. The headers work once, and only with the effort and kind of
request that were asked for. Quirky's [Mercury relay](../architecture/mercury-spend-limits.md)
then adds the key on the way out. So no key is in the program, its environment, its database or its output, and
a retry, a compaction or a child's request can't skip the spending check. A request for a model that isn't
approved there is refused. It never falls back to another model or to the client's own sign-in. A program from
before this can't ask, so its host refuses the model and says to update the plugin.
[The plugin's README](../../plugins/pi-durable/README.md#use-an-ai-model) has the commands.

**Not there yet.** The agent always has full access: it asks only about an edit whose outcome is unknown. Two
things are left as extension points:

- Asking before an edit belongs in the program's approval step. The host already shows and answers its cards.
- Waiting for CI is in the program and its recovery suite, but no chat can start such a wait yet.

### Approving on a server

Each host runs its own agents and keeps its own approvals. A paired desktop or phone can't
approve one. On the host, run:

```sh
quirky plugin approve <plugin key> [--agent <id> | --view <id> | --extension <agent id>]
```

On quirkyd, or `quirky serve` with no window, the command shows what the dialog shows and
asks you to type `yes` in an interactive terminal. No flag skips the question, and a Quirky
agent session is refused. If the host runs the desktop app, the command decides nothing:
the approval waits in the app, even when its window is closed. Chat views are approved only
on the desktop that shows them.

These checks guard against accidents and ordinary agent use. They aren't a security
barrier, because an agent running as you can still call the host or edit your settings.

### Where plugin agents appear

You can start a chat with a plugin agent, switch a chat to or from it, and use it with
`quirky chat`, on desktop and phone. It is not offered for:

- consult and debate, which only take agents proven to stay read-only
- terminal tabs and terminal launch menus, because it runs only as a chat
- chats started by other plugins

Apps released before agent harnesses can't be updated in place. Older phones show "Update
to view", older paired desktops don't list the chat, and apps that already support added
agents show the agent's id with a letter icon.

Turning off or removing the plugin keeps its chats readable, and the desktop asks first if
a turn is running. You can turn it on again or continue a chat with another agent.

### Agent extensions

A `pi-rpc` agent can bring a Pi extension made of modules that Quirky knows:

```json
"extension": { "entry": "extension/index.mjs", "modules": ["run-summary"] }
```

`entry` is one `.mjs` file of up to 1 MiB, bundled from `src/extension/<agent id>.ts`. `modules`
names 1 to 16 modules from `src/shared/harness-bridge/harness-module-contracts.ts`; one that a
Quirky doesn't have stays off there. A Quirky without this field refuses the manifest, so
`engines.quirky` must name a release that has it, which 2026.1224.0 doesn't. Left as
`>=__FIRST_V2_HOST__`, it becomes the version of the Quirky that packs the plugin.

**An extension has its own approval, and every module starts off.** The owner turns modules on
from **Modules inside <agent>** in Settings → Plugins, or on a host with no window:

```sh
quirky plugin approve <plugin key> --extension <agent id> --module <id> [--module <id>] [--allow-untested] [--cards <mode>]
quirky plugin approve <plugin key> --extension <agent id> --cards text|on-request|automatic
quirky plugin approve <plugin key> --extension <agent id> --off
```

Approving the agent or the chat view turns nothing on, and turning modules on or off doesn't ask
about those again. Quirky asks again when the file or its list of modules changes. `--cards` alone
keeps the modules as they are and only sets [when reports are shown](#reports-from-a-tool).

#### What runs

- Quirky checks the file against its approved SHA-256 and copies it, under that hash, into its own
  `harness-extensions` folder. Pi gets the copy's absolute path with `-e`. The copy and the
  approval are checked again right before Pi starts. A workspace can't choose or change the file.
- A running chat keeps the build it started on, a `/reload` in Pi included. A newly approved build
  starts with the next chat process. Old copies stay, since a chat may still use them.
- Turning a module off stops it in running chats at once and takes its line out of the status strip.
  So does turning off untested versions, for a module that runs on one. A chat that started with it
  picks it up again when you turn it back on. Any other module starts with the next chat process.
- The first start with a new copy or a new Pi-Bolt loads it once without a session. If Pi can't
  load it, the chat starts without it.
- The owner's Pi folder, settings and extensions aren't changed, and their extensions still load.

#### Tested versions

Each module names the parts of Pi-Bolt it needs, and Quirky ships the
probe reports in `config/scripts/pi-bolt-probe/results` that say which builds have them.

| The build that starts                                  | What the module does                            |
| ------------------------------------------------------ | ----------------------------------------------- |
| Has a report for its version, Pi version and platform  | Runs if the report says its parts work          |
| Failed the module's checks on another platform         | Stays off                                       |
| Has no report                                          | Stays off, unless untested versions are allowed |
| Has no report, and the owner allowed untested versions | Runs if it only reads, and the chat says so     |

A module that can make changes never runs on a build without a report. When a module that is on
can't run, the chat works without it and a row in the chat says why, on phones, paired desktops and
in the built-in view too.

#### Talking to Quirky

`@quirky/plugin-sdk/harness-bridge` connects the extension to the Quirky that runs the chat, over a
private socket. Each message names its host, workspace, session, process and agent run. Quirky
refuses a connection that speaks for another session or shares no version, and drops messages over
64 KiB. Outside Quirky the extension does nothing.

```ts
import { defineHarnessModule, harnessExtension } from '@quirky/plugin-sdk/harness-bridge'

const runSummary = defineHarnessModule({
  id: 'run-summary',
  start(bridge) {
    bridge.on('agent_settled', () => bridge.report('run-finished', counts))
    bridge.onCommand('show-totals', (totals) => {
      bridge.showStatus(`${totals.runs} runs`)
      return { shown: true }
    })
  }
})
export default harnessExtension([runSummary])
```

| Call         | Delivery                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `showStatus` | Display only. It uses Pi's own status, which [chat views read](#chat-views), and sends Quirky nothing.                                                                                                                                                                                                                                            |
| `request`    | A question with a deadline of up to 30 seconds. It rejects with a code such as `expired`, `module-off` or `disconnected`.                                                                                                                                                                                                                         |
| `report`     | A fact Quirky stores before it confirms it. It is sent again under the same id until then, and stored once. One that waits too long shows in the status strip.                                                                                                                                                                                    |
| `hook`       | An answer to a Pi hook that waits for one, such as `context` or `tool_call`. Pi goes on without it if the module is off or fails. Only a module that can make changes uses it.                                                                                                                                                                    |
| `onCommand`  | Something Quirky asks for. Quirky stores it before it sends it. Until it is answered, a row in the chat says so, after a restart too.                                                                                                                                                                                                             |
| `offerTool`  | A tool for the model, there from the next run while its module is on. A tool that already has the name keeps it, and `onNameTaken` runs instead. `isUseful` leaves it out of a run, and `isOptional` lets `tool-selection` hold it back. `description` and `isOptional` may be functions, asked again whenever Quirky says how the module is set. |

`request` is answered afresh each time, so never treat an answer as a permission. `tools` is Pi's own
way to register tools and commands and to choose which ones are on. It keeps working while the
module is off, so undo your changes in `onTurnedOff`. `setActiveTools` is saved in Pi's session and
outlasts the extension; to hide a tool only while the module runs, return it from a tool's
`prepareLoadout`. Pi waits up to three seconds for a promise that `on` or `onConnected` returns,
and holds a message no longer than that for all modules together.

Quirky adds an offered tool as a run starts, so a tool other extensions add before that keeps its
name. Pi runs the tool of the extension it loaded first, which is Quirky's, and reports no clash. A
tool added under the same name later stays hidden until Pi starts without Quirky's.

After a reconnect, Quirky sends an unanswered command again if its contract says `repeat: 'safe'`.
Otherwise it only asks what became of it.

`bridge.on` also passes Pi's read-only session tree and abort signal. `keep` holds one object across a
reload of the extension, `runs()` is the number of the current agent run, and `toolNames()` lists the
tools Pi has registered. `offeredTools()` lists the ones from the `offerTool` of each module that is on, and `optionalTools()` those of them that a task may do without. `settings()` says how the person set the module, and is
undefined until Quirky has said so. Put rules that depend on it in a tool's `description`: Pi-Bolt before 1.7 leaves
`promptGuidelines` out of the run that a tool is added in.

`pinned-context` is the module that adds text to requests. Quirky keeps the pins, picks what fits and hands
over one block of text for each request; the module adds it through `context` and reports what it
finds in `before_provider_request`: entry ids, counts, a SHA-256 of the block and estimated sizes, never
the request itself. `src/shared/chat-context/chat-context.ts` holds its types. A host can give it
[resources](../../src/shared/chat-context/chat-context.ts) through `contextResources`; Quirky doesn't
yet, and a `human-only` one is shown to people and never reaches an agent. Text and entries travel in
one bridge message, so a required resource that doesn't fit in it is left out and the inspector says so.

`project-knowledge` sends nothing by itself: the entries Quirky picks go out in the `pinned-context` block, below
every pin. The extension proposes entries, says which words, files and names the chat works on, and asks
for a `review` once a run has settled. When a person decides about an entry, Quirky sends `show-waiting` with
how many still wait. Quirky takes the project from the chat, never from the
extension. An entry can name a resource by a stable `locator` with its revision and digest. A host can
report what became of one through `knowledgeSources`; Quirky doesn't yet, so no source is watched
until a host does. `src/shared/project-knowledge/project-knowledge.ts` holds the types.

#### What a chat may read

`tool-selection` offers a chat the tools of other plugins. A tool is offered when its plugin is on and
granted to the chat's project or folder, and the plugin's manifest lists it in both `avatarActions`
and `avatarReadActions`. Quirky takes the project from the chat, never from the extension, and
checks all of it again on every call. The extension asks what is granted before each message, so a
change counts from the next one. A tool that isn't a declared read is named but never offered.

#### Questions about code

`language-tools` asks Quirky about TypeScript and JavaScript. It can send four fixed questions, never a
language server's own messages, and the workspace comes from the chat. Chats use the same servers as
plugins with [`languageNavigation`](#language-navigation), through leases of their own.

- **`useful`** says whether the workspace has such code. The tools are offered only then.
- **`before-edit`** keeps, in memory, what a file holds right before the agent's first edit of it, for up to 16 files.
- **`ask`** answers for a name on a line: `symbol`, `definition`, `references` or `implementations`. The answer has
  the file's SHA-256 as its `version`, the positions, how many were `omitted` and why it is `partial`.
- **`check`** lists the compiler errors of up to 8 files, `introduced` apart from `existing`. `compared` says whether
  the two could be told apart `fully`, `partly` or not at all. An `automatic` one checks nothing in a workspace
  that is too much for a server.

An answer has at most 100 locations and 24 KiB, which the files of a check share.

An answer is about the text that is in the file when it arrives; an older one is asked again. `unavailable` comes
with a `reason` and never means that there is nothing to find. Turning the module off, a cancel or the end
of the process drops the questions under way and gives the servers back.

#### Versions around an edit

`edit-versions` lets Quirky save what a file held right before and after a call of Pi's `edit` or `write`.

- **`before`** and **`after`** name the call and hold Pi while Quirky reads the file. They carry no
  contents, and an edit runs whether or not they are answered.
- Quirky takes the requested change from Pi's own output. It keeps the versions only if that change, applied
  to the earlier text, gives exactly the later text and nothing else was seen in the file meanwhile.
- A call whose id the chat used before has no version either, because the messages of the two can't be told apart.
- Any other change can only be reviewed, and a row in the chat says `Not captured` with the file and the reason.
- `src/main/pi/harness-bridge/edit-versions.ts` holds the limits: 50 turns and 32 MB for a chat, 256 MB for
  a host, 5 MB for a file. The oldest turns go first, and deleting the chat deletes its versions.

#### What a change affects

`change-impact` asks a plugin that provides `change_impact` and `trace_flow` in version 1, and that lists them with
`index_status` and `read_module` in `avatarReadActions` and `refresh_index` in `avatarActions`. Quirky takes the
chat, workspace and grant from the connection and checks the grant on every call. It asks the plugin for an
index of the source as it is then, and reads the answer defensively. The index stays with the plugin.

- **`available`** says whether such a plugin is on and granted, without starting it, or the `reason` why not.
- **`ask`** starts from a path and symbol, from a contract, or from the chat's edits when `start` is null. `building`
  means that the same question goes on where the index stopped. An `ok` answer has at most 16 `steps` with the plugin's own
  ids, the changed `contracts`, `tests`, `checks`, `owners`, and in `gaps` what it doesn't cover. Only a step with the status
  `resolved` is what the source says; the rest are inferred.
- **`more`** and **`expand`** read on in one of the chat's last four answers. They answer `cursor-expired` once the source, the
  index, the plugin or its grant is another.
- **`problems`** and **`navigate`** are the `check` and `ask` of `language-tools`, for the files and calls of an answer.

A plugin's other `provides` that chats may read, such as `compare_behavior`, are named in `offers`. Code Intelligence
lists only what this module needs for chats, so it offers no other. A tool
that already asks a plugin's tool lists its name in `covers` of `offerTool`, so `tool-selection` doesn't add that one
too; `coveringTool(name)` says which tool that is.

#### Work for other sessions

`delegation` passes on what its tool is asked. Quirky checks each task, runs it in a session of its own with a grant
that the session can't change, and keeps the parent and its children in the
[child task record](../../src/packages/plugin-sdk/child-tasks.d.ts).

- **`start`** takes one to four tasks and `leadTools`, the tools the agent may use at that moment. No task gets a tool those
  don't cover. The same `callId` starts once.
- **`results`** waits up to 20 seconds and answers `running` until every task is over. Results count as delivered when
  Pi reports that the tool call with this `callId` ended well; otherwise they come with the next message.
- **`stop`** ends one task or all of them.

An engine that runs children by other means shows that it behaves the same with the
[lifecycle stories](../../src/shared/delegation/delegation-lifecycle-stories.ts): a required reviewer, a detached monitor, a
wait for permission and a cancelled parent. Give `playLifecycleStory` a mapping that acts the steps out and reads the record back.

#### Owners of a change

`ownership` carries words between the agent and the `quirky.ownership` plugin. No other plugin can answer, because an answer
can hold a chat's work. Quirky takes the workspace from the chat and reads its files itself, so nothing the
extension sends counts as a decision, and leaving a message out hides nothing.

- **`available`** says whether the plugin is on, granted and at least 1.1.0, or the `reason` why not.
- **`plan`**, **`status`**, **`ask`** and **`exclusive`** answer the tool with a `text` for the agent. `refused` did nothing.
- **`target`** names a file before the agent edits it. **`news`** asks what changed. Both answer the lines the agent hasn't
  read yet with a `revision`, which the next question sends back as `told` once the agent has them.

`src/packages/plugin-sdk/change-ownership.d.ts` holds the types.

#### Output a request leaves out

`shorter-output` shortens tool output in `before_provider_request`, after it asked Quirky to `keep` the
original. It puts new text only into the tool results it chose, checks that every other part of the
conversation is the same and that each result still answers its call, and otherwise answers nothing,
so Pi sends the request it built. It knows the formats of `request-parts.ts`.

- **`keep`** takes an original in pieces and answers `kept: true` once Quirky has it whole and its SHA-256
  matches. The chat and workspace come from the connection, never from the message.
- **`recall`** answers `kept`, `expired`, `unknown` or a `list`. A `kept` answer names the lines it
  holds, the revision, and the revision that superseded it.
- **`terms`** says which compacted conversations the running build has been shown to handle. Without
  `extension-signed-compaction` in its report, a request with a provider's own compaction is left alone.

Its place in `harnessExtension([...])` is before `pinned-context`, whose report describes the
request as it is sent. A module that changes requests goes before it too.

To add a module, write its contract, its handlers in
`src/main/pi/harness-bridge/host-modules.ts`, its message types in the SDK's `harness-bridge.d.ts`,
and its code in the plugin's `src/extension/`.

#### Reports from a tool

The `present` module lets the model show one short report in its own chat. Its tool asks Quirky to
`publish` a title, a plain summary and typed sections: `metrics`, `table`, `comparison`, `code`,
`status` or `files`. Quirky checks every field, writes the summary as an ordinary reply and draws
the sections with the same nodes as `quirky view`, in the built-in view and plugin views. A phone
shows the summary and says to open the view on desktop, unless the report asks for a choice: that one
it shows as a card. A report can't hold HTML, links, task boxes, fields, buttons of its own or
anything that runs, and nothing is written to the workspace.

- **When.** The person chooses `cards`: `text`, `on-request` (the default) or `automatic`. Quirky keeps it
  with the extension's approval and sends it as `settings` when the extension connects and whenever it
  changes. An extension that doesn't say `settings: true` in its `hello`, as those from before
  the choice, has the whole module turned off by `text`, so answers to its open cards then lose
  Quirky's record. An older Quirky says nothing, which means `on-request`, and drops the choice if it
  writes the approval again.
- **One for a request.** In `automatic`, `publish` shows the first report of a request. A later one with
  the same title replaces it, unless the first asks something or either is kept current. Any other
  gets `unavailable` with `already`, the title of the report that is there. `quirky view` isn't counted.
- **Asked twice, shown once.** The view's id comes from the chat, the tool call and the report, in
  the model's own form or as Pi changed it to fit the tool's schema. A report that is kept current is
  named after the request instead of the call. A `publish` that got no answer
  can be sent again, and `receipt` says whether it arrived.
- **A receipt** names the chat, the view, its revision and its template. It holds in that chat only.
- **Templates** such as `report.v1` keep their meaning. A new look gets a new id.
- **Coding templates** take plain `data` instead of a summary and sections: `decision.v1`,
  `review.v1`, `behavior-review.v1`, `plan.v1` and `benchmark.v1`. Quirky writes the summary from
  the same rows, so both say the same: a word that Markdown would draw as something else, such as
  `__init__.py` or `[x]`, goes in backticks. Each row keeps the id the model gave it. Unknown values,
  partial or stale evidence and rows left out are said in words, and a comparison with a zero
  baseline or different units gets no percentage.
- **Kept current.** `progress.v1` takes only a title. Quirky fills it in from its own records of the
  request: the checks, the work handed to other agents and how the agent's run stands. `benchmark.v1`
  keeps the agent's numbers, and Quirky keeps the checks it names current. Each request has one card
  of progress and one for each benchmark title, so showing it again changes it in place. Quirky
  redraws a card at most twice a second, without a message to the agent, and goes on after a restart.
  Your next message ends it, and so does turning the module off. `/compact` doesn't, nor does a
  command that an extension answers without starting the agent, such as `/quirky-tools`, nor
  Quirky's own request to continue after a restart. An ended card stays as it is, also after a
  restart. A card you closed stays closed, and only the text above it says how the work ended. A fork
  of the chat gets a copy that says it ended. Only Quirky writes in a card: `quirky view update` and
  `patch` refuse one, and `close` works.
- **Checks** in a report read as passed only when Quirky recorded that pass for the files as they
  are now, and the agent isn't still correcting that check. Anything else is shown as what the agent
  says, which includes a `status` section. Agent text that says "recorded by Quirky" is refused
  anywhere but in quoted code.
- **Choices.** For rows a person could choose from, `publish` also returns a `decision`: the
  question and the ids of the rows shown. With `ask: true` beside the report, Quirky adds one form
  under it: a single choice, or as many rows as wanted, with a box for changes or another answer.
  Nothing is chosen at first, and choosing nothing is an answer too. The result then says
  `asks: true`, and the agent ends its turn.
- **The answer** is the person's next message, sent once by the same path as any other view's, also
  after a restart or from two devices. When it reaches the model, the extension asks Quirky for its
  record of it (`answer`) and puts that behind the message. Quirky reads the chosen ids from the
  question it stored, and names the rows that weren't chosen. It has the agent ask first, in ordinary
  text, when a chosen row needs one that wasn't chosen, when another agent asked, or when files or the
  report changed since it was shown. Only a new order of the rows doesn't count as a change. Quirky
  keeps what it said and repeats it for later requests, also after a restart. A tool's output or the agent's own words are never an answer.
  A choice marks no check as passed and answers no permission request. Pi-Bolt's tools run with full
  access and Quirky doesn't hold them to the choice, which the record says as well.
- **Without a form**, the report stays as it is without `ask`, and the tool tells the model to ask
  once in ordinary text. This is so in an older Quirky, in a chat that doesn't take answers from
  cards, and for more rows than one form can hold.
- **Where it can't be shown**, the tool tells the model to answer in text: the module is off, the
  person wants text only, the chat's host is older or doesn't answer, or another tool is already named `present`. Pi-Bolt's own
  view shows the name clash in its status strip.

### Chat views

A chat view is a React component that draws an agent's chat tabs, built from Quirky's view
kit. Declare `"chatView": 1` in `requires`, the `chatView:appCode` capability and one entry
in `contributes.chatViews`. It needs no worker.
[Build a chat view](plugin-development.md#build-a-chat-view) starts from a working one.

| Field        | Value                                                                                   |
| ------------ | --------------------------------------------------------------------------------------- |
| `id`         | Same pattern as an agent id. The source is `src/chat-view/<id>.tsx`.                    |
| `title`      | The view's name, 1 to 40 characters on one line.                                        |
| `entry`      | The `.mjs` file the build writes.                                                       |
| `style`      | The `.css` file the build writes. Declare it only if the source imports CSS.            |
| `defaultFor` | Agents of the same plugin that use this view unless the person chooses another, if any. |

The source exports `chatViewKit = 1` and a `ChatView` component, which receives
`sessionId`, `agent` and `isVisible`.

#### A view has full access

**A view runs as part of the Quirky app. It isn't sandboxed, so it can read every open chat
and workspace and do anything Quirky can do.** The owner allows it separately from the
agent, on the desktop that shows it. A server or a paired client can't allow it. Declining
leaves the agent working in the built-in view.

Quirky asks again as follows:

- **Installed plugin:** whenever the built view or its stylesheet changes.
- **Linked folder:** once. Anyone who can write to the folder can then change what runs.

#### What the kit has

The [type declarations](../../src/packages/plugin-sdk/chat-view.d.ts) describe each one.

- **Hooks** read the chat and act on it: `useChatItems`, `useChatTurn`, `useChatSend`,
  `useChatRequests`, `useChatOptions`, `useChatSubagents` and `useAgentData`.
- **Pieces** draw what the built-in view draws: `ChatHeader`, `ChatTimeline`,
  `ChatTimelineItem`, `ChatComposer`, `ChatRequestCard` and `ChatSubagentList`.

The timeline answers approvals and decision cards where they happened but only records a question,
so draw a `ChatRequestCard` for each pending question, as the starter does.

The kit doesn't say whether a chat is still loading its history, so an empty `items` list
doesn't mean the chat is new. Don't draw an empty-chat message from it.

A plugin's own tests can import `@quirky/plugin-sdk/chat-view`, but they get only the
version number from it. Quirky supplies the kit to a built view.

The kit doesn't have find, fork, rewind, plan and visual panels, workflow controls or
background tasks. They stay in the built-in view, which the View menu switches to.

`useAgentData` returns what a `pi-rpc` agent published. An `acp` agent publishes nothing.

| Key                           | Value                                                     |
| ----------------------------- | --------------------------------------------------------- |
| `status:<key>`                | Text from `setStatus`. It can carry terminal color codes. |
| `widget:<key>`                | Lines from `setWidget`.                                   |
| `notice:latest`               | The last notification, as `{ message, type }`.            |
| `tool:<tool call id>`         | A tool call's `details`.                                  |
| `message:<customType>:latest` | A custom message's `{ content, details }`.                |

A value over 16 KiB is cut and marked `truncated`. A chat keeps up to 256 keys and 1 MiB,
dropping the oldest `tool:` value first.

#### What a view bundles and styles

Quirky supplies `react`, `react-dom`, `react/jsx-runtime` and
`@quirky/plugin-sdk/chat-view`, and nothing else. Other packages are bundled into the view.
Packing fails if a copy of React gets in.

Import the kit's parts by name, so Quirky knows which ones the view needs.
`import * as kit` works when every use names its part, as in `kit.ChatHeader`. Packing fails if
the view passes `kit` around, takes it apart, indexes it with a variable, re-exports the whole
kit or imports its default. React's modules have no such limit.

A view can have one stylesheet, and it applies to the whole window, so start every class
name with the view's name. Take colors from Quirky's theme variables, such as
`--chat-canvas`, `--chat-foreground`, `--muted-foreground`, `--card` and `--border`, so
the view follows light and dark. Quirky's utility classes aren't part of the kit.

#### What replacing a piece loses

`ChatTimeline` keeps the reader's place and `ChatComposer` keeps the unsent message, both
shared with the built-in view. A view that draws its own loses them when the chat switches
views, including after a crash.

- **Your own timeline** also loses turn folding, turn footers, and the approval and decision cards.
- **Your own composer** has only `useChatSend`, which sends text. Attachments, commands and
  the model picker are part of `ChatComposer`.

#### How a view is chosen

A view draws desktop chat tabs, including chats on remote hosts, when its plugin is
installed on this computer. The first of these that applies decides:

1. Chat turned off in Plugins draws no view at all.
2. Plugin recovery mode (`QUIRKY_PLUGIN_RECOVERY=1`) uses the built-in view, as does a
   local-modules Chat override.
3. The chat's View menu choice, which covers that chat only.
4. Settings → Plugins → Chat views, for the chat's current agent.
5. A view whose `defaultFor` names the agent.
6. The built-in view.

Phones, the paired browser client and Avatar don't use plugin views.

A view that isn't allowed, needs another kit version, asks for a part this Quirky lacks,
bundles its own React or is missing files never runs. The chat uses the built-in view and
says why.

#### When a view crashes or freezes

- **It throws while drawing.** That chat moves to the built-in view with a notice and
  **Try again**, keeping the unsent message, scroll position and running turn. After a
  second crash it stays there until you try again.
- **It keeps the chat waiting for 10 seconds.** The same happens when its module, its stylesheet
  or its drawing doesn't finish in time. Only time with the window visible counts. Waiting
  inside your own `Suspense` is fine.
- **The window stops responding for 10 seconds, or is lost.** Quirky turns off every plugin
  view that was open, because it can't tell which one did it, and restarts the window. The
  notice says why. Turn the view on again from the notice or from Settings.

#### Kit versions

Version 1 only gains things. A breaking change ships as `chat-view@2`, and version 1 keeps
working beside it for at least 90 days. Quirky promises nothing about code a view reaches
outside the kit.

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
to check ancestry against the locally available base. Use `kind: 'default-base'`
for the full `baseRef` that new worktrees start from: the project's configured base,
or else the repository's default branch. Older hosts reject this kind, so treat an
error as unknown. The worker cannot fetch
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

The host copies staged and unstaged edits byte for byte, ignoring external diff, colour and prefix
settings, and reads the source without taking `.git/index.lock`. The command's whole process group
is killed when it ends, or if the host process dies; only a process that starts its own session
escapes. A command can't leave a server or daemon running.

Ignored `node_modules`, `.venv` and `venv` folders are linked into the snapshot. Each is a real
folder with one link per entry (per package inside a `node_modules` scope and `.bin`), so new
top-level files and tool caches stay in the snapshot. Links to the repository's own packages resolve
to the snapshot's copy; a package the snapshot doesn't have is missing rather than read from the
live checkout. This is not a sandbox: a command that installs, or writes inside an existing
dependency or virtualenv folder such as `.venv/lib`, changes the live copy. Other ignored files,
such as a workspace package's built output, are not in the snapshot.

A snapshot is a linked worktree, so it shares refs with the user's repository. A `git stash`,
`git tag` or `git branch` run by the command stays in the user's repository after the snapshot is
removed.

Time spent in `ctx.executionSnapshots` calls doesn't count against the 30-second limit on a
plugin command. `timeoutSeconds` bounds the check itself.

### Source snapshots

`sourceSnapshots@1` lets an API 2 worker read source without a file handle, a path or a shell.
Declare it with `projects@1`, `invocation@1`, `sourceSnapshots:read` and `projects:read`. The
owner approves the permission and grants each project. Every call needs a running command whose
caller has access to the project. The host checks the approval, the project grant and the
workspace's membership again on every call. A paired phone or desktop runs your command on the
host that owns the workspace, so source stays there unless your command returns it.

- `open({ operationId, projectKey, workspaceId, hostId?, tree?, base?, select?, overlays?, ttlSeconds? })`
  pins a set of files and returns a `handle`, its `expiresAt`, the `source` identity and `coverage`.
- `list({ projectKey, handle, cursor?, limit? })` pages the manifest: path, content digest, bytes,
  lines and origin.
- `read({ projectKey, handle, relativePath, startLine?, endLine? })` returns up to 64 KiB of text
  with a `citation`. Pass the returned `cursor` in place of the lines to read on.
- `close({ projectKey, handle })` ends access, cancels reads in progress and returns `usage` counts.
  Close with `{ projectKey, operationId }` to cancel an open or to give back a handle you never
  received.

`tree` is `working` (default), `head` or `base`. `base` needs a full commit ID and reads the point
where HEAD left it, so a commit outside this checkout's history is never read. Plain folders have
no commits and answer `no_revisions`. `select` is a whole `tree`, optionally `within` one folder, or
up to 500 named `files`. An overlay is an editor buffer you already hold: `{ relativePath, version,
content }`. It never touches the disk, and its version is part of the manifest digest, so an unsaved
buffer never passes for the saved file.

A handle is bound to your plugin's current version, the project and the workspace. It lasts 30 to
900 seconds (300 by default), and a plugin can hold 8. Closing, expiry, a withdrawn grant, a removed
workspace, and disabling, updating or reloading the plugin all end it. A closed, expired, foreign or
made-up handle gets the same `handle_unavailable`.

The host stores digests, not copies. A read returns text only if the file still has the recorded
digest, and otherwise `stale`. It never substitutes the newer contents. Committed trees are read
from Git objects. Capturing and reading never start a hook, filter or file monitor, never fetch and
never write the index.

`coverage.omitted` has counts only, never names. `secret` (such as `.env`, keys and credential
files), `generated` (dependencies, lockfiles, minified files and source maps), `binary` (or not
UTF-8), `oversized` (over 1 MiB), `link` and `unsupported` files are left out by design. Ignored
files aren't counted. In a folder without Git, build output is recognized by name, and a repository
inside it keeps its own ignore rules. Secrets are recognized by name too, so one inside an ordinary
source file is still readable.

`state` is `incomplete` when anything that should be there isn't: `changed` during the capture,
`unreadable`, `limit` (20,000 files or 256 MiB) or `unavailable`. A named file that is missing,
ignored or behind a link is `unavailable` in each case, and naming a file that is left out by
design also makes the snapshot incomplete. Treat an incomplete snapshot as partial
proof.

#### Pinned trees

`sourceSnapshots.pinned@1` lets a provider read a tree that the host chose, such as a workspace's
files as a turn started or left them. The host passes a `pin` in a request to a provider that lists
`quirky.host` as a consumer. Open it with `{ tree: 'pinned', pin }`. A pin works only for the project and
workspace it was made for, and no plugin can make one. The same tree always has the same pin, so an
index of it can be reused. `headCommit` and `baseCommit` are null, because HEAD doesn't identify a
pinned tree. A plain folder inside a repository can have one too. So can a
repository inside the workspace; its paths start at the workspace's root.

A pin that is foreign, invented or whose tree Git has removed answers `pin_unavailable`. So does
every pin after the host restarts, until the host makes it again.

#### Hosts that can't serve it

A host without the contract refuses the manifest with `unsupported_contract: sourceSnapshots@1`
before your worker starts. To support such hosts, ship a release that doesn't require it. Clients
can read `contracts` from `plugins.protocol` first. On a current host, `wrong_host` means that
`hostId` names another host, and `peer_unsupported` that the workspace lives over SSH or a remote
runtime. Install the plugin on the host that owns the files.

#### Citing a passage

Any approved plugin can keep a citation, not only an analyzer. For example, a library can point to
a passage in a design note:

```ts
const read = await ctx.sourceSnapshots.read({
  projectKey,
  handle,
  relativePath,
  startLine,
  endLine
})
if (read.status === 'ok') {
  await save(read.citation) // where and which bytes, never the handle
}
```

| Field      | Meaning                                                                               |
| ---------- | ------------------------------------------------------------------------------------- |
| `source`   | Host, project, workspace, tree, commits and `manifestDigest` of the snapshot          |
| `anchor`   | Relative path, first and last line, and the SHA-256 `contentDigest` of the whole file |
| `coverage` | Whether the snapshot was `complete`                                                   |

`expiresAt` is returned next to the citation because it belongs to the handle. A saved citation
gives no access. To resolve it, open a new snapshot under today's grants with
`select: { kind: 'files', files: [{ relativePath, contentDigest }] }` and read the lines. For a
`head` or `base` citation, compare the new `source` commits with the saved ones. A replacement file
is left out, counts as `changed`, and reads as `stale`.

`source.hostId` is `local` on every host, because it names the host that answered. If a citation leaves
that host, save which host it came from next to it.

A picker or catalog entry follows the same rule: a listed project, workspace or path grants no
bytes. The host keeps no evidence. If you store cited text, your plugin owns that copy and must
decide how long to keep it and delete it. Tell the owner that it outlives the handle and the
project grant.

[`source-probe`](../../examples/plugins/source-probe/src/worker.ts) surveys a workspace, saves a
citation and resolves it later.

### Language navigation

`languageNavigation@1` lets an API 2 worker ask a language server about source in an approved
project. Declare it with `projects@1`, `invocation@1`, `languageNavigation:read` and
`projects:read`. Access works as it does for source snapshots: every call needs a running command
whose caller has access to the project, and the host checks the approval, the grant and the
workspace again on every call.

- `open({ operationId, projectKey, workspaceId, hostId?, language, configuration?, overlays?, ttlSeconds? })`
  returns a `lease`, its `revision` and `expiresAt`. It starts nothing yet.
- `query({ operationId, projectKey, lease, kind, document, position, limit? })` answers a
  `definition`, `references` or `implementations` question. `kind: 'diagnostics'` takes no
  `position`.
- `update({ projectKey, lease, overlays })` replaces every unsaved buffer. Queries still running
  answer `stale`.
- `cancel({ projectKey, lease, operationId })` gives up one query.
- `close({ projectKey, lease })` ends the lease and returns `usage` counts. Close with
  `{ projectKey, operationId }` to cancel an open or to give back a lease you never received.

The host keeps one server for each workspace, language and project file, and every plugin with a
lease shares it. Your buffers stay yours: plugins with different buffers get different answers from
the same server. A server starts with its first question, stops after five quiet minutes and starts
again when asked. Your lease outlives it.

`typescript` and `javascript` are supported and share a server. It uses the TypeScript that ships
with Quirky, not the project's own, and never loads language service plugins or runs code from the
workspace. `configuration` names a project file such as `packages/app/tsconfig.json`. Without it, the
host uses `tsconfig.json` or `jsconfig.json` at the workspace root. If that file leaves the document
out, the first project it lists in `references` that has it is used, and the answer's
`configuration` names that one.

`document` is `{ relativePath, contentDigest, overlayVersion? }`: the SHA-256 of the bytes you read
and, for an unsaved buffer, its version. If the file or buffer no longer matches, the answer is
`stale`. Lines and columns count from 1, and a column counts UTF-16 units.

An answer carries a `generation` that changes whenever a file, buffer or setting behind it does.
Each location is one of these:

| `origin`           | What it has                                                                      |
| ------------------ | -------------------------------------------------------------------------------- |
| `source`           | Path, `contentDigest`, `overlayVersion`, `range`, and a name and kind when known |
| `dependency`       | The package name. Dependencies are left out of source snapshots, so no file      |
| `standard_library` | The symbol name                                                                  |

`partial` says why an answer may miss something, and an empty list means that nothing is known to be
missing:

- `unresolved_imports`: an import leads nowhere, often because dependencies aren't installed or are
  linked from outside the workspace.
- `configuration_errors`: the project file has mistakes.
- `outside_configuration`: neither the project file nor one it refers to includes the document.
- `overlay_omitted`: a buffer belongs to a file that is left out by design.
- `unreadable_source` or `file_limit`: some source couldn't be read, or there are over 20,000 script and
  JSON files. The document and the project files are read even then.
- `result_limit`: `omitted` results didn't fit. An answer holds up to 200 results or 48 KiB.

A lease lasts 30 to 900 seconds (300 by default), and each query and update extends it by that time.
A plugin can hold 8, with 8 queries running in each. Closing, expiry, a withdrawn grant, and
disabling, updating or reloading the plugin end it, and an answer that arrives later is dropped. A
closed, expired, foreign or made-up lease gets the same `lease_unavailable`. A missing document and
one that is left out both answer `document_unavailable`.

#### When it can't answer

Keep a text search for these cases. `open` answers `unavailable` with `unsupported_language`,
`server_missing` when this install has no compiler, `peer_unsupported` when the workspace lives over
SSH or a remote runtime, or `historical_unsupported` for a `tree` other than `working`: a server
reads the files on disk, which can't stand in for a commit. `query` can answer `timed_out` after 25
seconds, `busy` or `server_failed`. A host without the contract refuses the manifest with
`unsupported_contract: languageNavigation@1`, so put the plugin that needs it in a release of its
own.

[`language-probe`](../../examples/plugins/language-probe/src/worker.ts) locates a symbol and says
when to search the text instead.

### Live resources

`liveResources@1` lets one API 2 plugin show data that another plugin owns, and keep the view
consistent as it changes. The host checks access and passes frames on. The provider keeps the data,
its history and every action. It is opt-in for both sides, so existing `requests`, `provides` and
read commands work as before.

Both sides need `liveResources@1`, `projects@1`, `invocation@1` and `projects:read`. A provider also
needs `commands@1` and `liveResources:provide`, and a reader needs `liveResources:read`:

```json
"liveResources": [
  {
    "type": "build",
    "keyspace": 1,
    "handler": "live.build",
    "versions": [
      { "schema": 1, "fields": ["title", "status"] },
      { "schema": 2, "fields": ["title", "status", "cost.micros"] }
    ],
    "consumers": ["lab.board"]
  }
]
```

```json
"liveResourceReads": [{ "pluginKey": "lab.builds", "type": "build", "schemas": [1, 2] }]
```

Register the handler with `registry.command`, but don't list it in `commands` or `provides`. It can
only be called for a read, and it gets the host access of a read-only command.

#### Opening a resource

`ctx.liveResources.open({ projectKey, resource, since? })` asks the provider once and returns
`{ status: 'open', frame }` or `{ status: 'unavailable', reason }`. `resource` is
`{ provider, type, key }` or a saved address. Pass a held view's `cursor` as `since` to get only what
changed. Apply each frame with `applyResourceFrame(held, frame, expected)` from
`@quirky/plugin-sdk/live-resources`. It validates the frame, so pass wire data as received.

| Result    | What to do                                                                |
| --------- | ------------------------------------------------------------------------- |
| `updated` | Show the new `view`.                                                      |
| `refused` | Keep the held view as it is and open again without `since`.               |
|           | If the reason is `replaced`, drop the view: the key names something else. |
| `closed`  | Drop the held view. The reason says whether it expired, was revoked, etc. |

Every call checks both plugins' approval, declarations and project grants, before and after the
provider runs. Without access, it throws `scope_denied` and you must drop the held view. A view also
ends at `expiresAt`, five minutes after the read. Reading never allows an action. To act, declare a
`requests` route and send the domain object's own expected revision, not the cursor's.

`not_enabled` and `not_provided` mean that there is no live provider, so fall back to `requests` if
you support older ones. `provider_failed` is logged on the host with a reason but no content.

#### Following a resource

`subscribe` takes the same input as `open` and returns `{ status: 'subscribed', subscription }`. Every
frame then comes from `next`, the first one included. A panel shows a live view by calling one worker
command again after each answer:

```ts
const { subscription } = opened
const answer = await ctx.liveResources.next({ projectKey, subscription })
```

| Answer    | What to do                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `frame`   | Apply it as above. A `closed` frame also ends the subscription.                                                                |
| `waiting` | Nothing changed in 20 seconds. Keep the view and call again. `waitMs` allows 0 to 25,000.                                      |
| `ended`   | It was released, or you didn't call `next` for a minute. Subscribe again with `since` before you show the held view once more. |

`next` returns everything since your last frame as one frame, so a slow reader falls behind but never
builds up a queue. If it missed more than the host keeps, it gets a snapshot with
`reset: 'cursor_compacted'`. If `applyResourceFrame` refuses a frame, release the subscription and
subscribe again. If `next` throws, drop the view and subscribe again without `since`.

Call `release({ projectKey, subscription })` once the view is hidden (`onPanelHidden`) or shows something
else. A closed tab or a lost connection can't call it, and then the host ends the subscription a minute
after the last `next`. A subscription belongs
to the plugin generation, project and caller that opened it, so keep one for each caller. A plugin can
hold 32 at once. After that, `subscribe` returns `too_many_subscriptions`.

Two subscriptions share one read of the provider only if they have the same reader, caller, project,
resource, version and fields. The host checks access again before each frame:

| What happens                                | What the reader sees                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Provider reloads with a version you know    | The view continues, or starts over with a `reset`                                                         |
| Provider fails or crashes                   | The last view with `health.state: 'unreachable'`, then `expired` if it doesn't recover before `expiresAt` |
| Provider drops your versions                | `closed` with `unsupported_version`                                                                       |
| Provider raises `keyspace`                  | `closed` with `replaced`                                                                                  |
| A grant, approval or declaration is removed | `closed` with `revoked`                                                                                   |
| The resource is deleted                     | `closed` with `missing`                                                                                   |
| Your own plugin reloads                     | `next` answers `ended`                                                                                    |

#### Reporting a change

After committing a change, a provider calls
`ctx.liveResources.changed({ projectKey, type, key })` from the command, job or event that made it. The
call carries no data. It asks the host to read the resource again, if anyone is watching it. A burst of
calls becomes one read, and a change that lands during a read causes another one, so no write is missed.
A read-only command can't call it.

If the data can change while no command of yours is running, set `freshness.staleAt`. The host reads
again at that time, but never sooner than five seconds after the last read. It also reads a watched
resource every two and a half minutes to renew the reader's access.

#### Frames

- A `snapshot` holds every record. `reset` is `null` on a first read. Otherwise it says why the
  cursor couldn't continue: `epoch_changed`, `cursor_ahead`, `cursor_compacted` or `schema_changed`.
- A `change` holds whole changed records and removed IDs since `base`. The revision may skip numbers,
  because several changes to one record can be sent as one. With nothing changed, it only
  refreshes the condition below.
- `closed` ends a view. It comes from `next`, or to a paired device, which also gets `released` when
  the host lets go of its stream. It can then subscribe again.

Send state this way, not events that must each be seen. Keep ordered history and command receipts in
the provider's own requests.

Each snapshot and change also carries `freshness` (when the source was last read and when that goes
stale), `coverage` (`complete`, or `partial` with the missing fields) and `health`. Reasons are short
codes without spaces, never messages. A frame can have 1,000 records and 512 KiB.

`cursor` is `{ schema, epoch, revision }`. Raise the revision on every visible change, including one
that doesn't touch the object's own revision. Use a new epoch when you can't vouch for continuity,
such as after a restart that lost the change positions. `resolveResourceResume` decides whether a
cursor can continue.

#### Versions and private fields

The host picks the version: the one in a saved address if both sides still support it, or the
highest that both know. To support an older reader, keep its version in `versions` and answer it from
the same handler. Dropping a version refuses those readers with `unsupported_version`.

`fields` lists every field path a version may carry. Arrays have no path of their own, so
`steps.name` covers each step. The host refuses the whole frame if a record has any other field, so a
new field can't reach a reader of an older version. A new field needs a new schema version.

#### Deriving from other resources

A resource can combine up to four others instead of reading its own data, such as one summary from a
run's progress, cost and checks. Declare what it reads in `sources`:

```json
{
  "type": "run-summary",
  "keyspace": 1,
  "handler": "live.run-summary",
  "versions": [{ "schema": 1, "fields": ["status", "cost.currency", "cost.micros"] }],
  "sources": [
    { "id": "run", "pluginKey": "lab.runs", "type": "run", "schemas": [1], "fields": ["status"] },
    { "id": "cost", "pluginKey": "lab.runs", "type": "cost", "schemas": [1], "fields": ["cost"] }
  ],
  "consumers": ["lab.board"]
}
```

A source has the same key and project as the derived resource. It is another type of your own, or one
of another plugin that you name in `liveResourceReads`. `fields` lists the derived paths that take data
from it. A source can't be derived itself, so there are no cycles.

The host reads the sources for one reader at a time, with **that reader's own rights**. The reader needs
its own `liveResourceReads` entry, a place in each source's `consumers` and the project. For another
plugin's source, you need all three as well. Your handler gets a `ResourceDerivationRequest`, which
`readDerivationRequest` checks, with one state per source:

| State         | What it means                                                                    |
| ------------- | -------------------------------------------------------------------------------- |
| `current`     | Has `records`, `revision`, `coverage` and `freshness`                            |
| `stale`       | The same, but its provider can't vouch for the data now                          |
| `withheld`    | The reader or your plugin may not read it. It doesn't say if there is anything   |
| `missing`     | Its provider has no such resource                                                |
| `unavailable` | Its plugin is off, failed or offers no version you know. The host tries it again |

Return `{ records, missing }`, built from the request alone. Never turn a gap into a result: say
`unknown` instead of success, and add costs up only in one currency. The host does the rest:

- It refuses a field whose source is withheld, and names the fields of every unread source in
  `coverage.missing`. The view is `complete` only when every source is.
- `health` is `degraded` with `source_not_current` while a source is stale or unavailable. The view
  expires with the first of its sources.
- It counts the revisions, so a reader without a source sees no sign of its changes.
- When a right is lost, nothing from before goes out any more. The next frame is a snapshot without
  that source. If a reader loses all of them, it gets `scope_denied`.
- Your own `changed` calls for a derived type aren't needed. A change to a source is enough, and a burst
  across several sources becomes one derivation.

Readers with equal rights and the same caller share the source reads. They end with the last reader.
Each source counts as one of the reader's 32 subscriptions. A single `open` reads every source once.

#### Paired phones and desktops

A paired device can follow the same resource over its existing connection to the host. No plugin
code, asset or worker access goes with it. Mark each version that may leave the host:

```json
"versions": [
  { "schema": 1, "fields": ["title", "status"], "paired": true },
  { "schema": 2, "fields": ["title", "status", "cost.micros"] }
]
```

The device also says which schema versions it can show, and gets the newest one that it, the reader
and the provider share. Without a `paired` version it gets `no_paired_version` and no data, and with
none it can show, `unsupported_version`. Put no local paths or
secrets in one. The host replaces those it recognizes with `[redacted-path]` or `[redacted-secret]`,
and lines over 4,096 characters with `[redacted-long-line]`, but it can't recognize all of them.

A command that a paired device runs reads only `paired` versions too, and `open` and `subscribe` answer
`unsupported_version` without one. The host makes the same replacements in the frames it gives the worker.
Pass the rest of the answer through `forPairedDevice`.

The device names the reader plugin whose `liveResourceReads` it uses. Before each frame the host
checks both plugins' access, that the device is still paired with the same credential, and that the
owner gave it the project for that reader in `QUIRKY_PLUGIN_DEVICE_SCOPES`. A client can name a
worktree or folder workspace instead of the project, and the host finds its project.

Hosts that support this advertise `plugins.live-resources.v1`:

| Method                              | Purpose                                                          |
| ----------------------------------- | ---------------------------------------------------------------- |
| `plugins.liveResources.subscribe`   | Opens or resumes a stream, and replaces one with the same handle |
| `plugins.liveResources.acknowledge` | Asks for the next frame and renews the 45-second lease           |
| `plugins.liveResources.release`     | Ends a stream                                                    |

The host sends one frame at a time, so a slow link gets fewer frames and never a queue. A device can
hold eight streams and a host 24, and a frame can have 768 KiB. After a disconnect the host keeps the
view until the lease ends. A device then continues from its cursor only if its last frame's `grant`
still matches, which covers the device, its credential, both plugins and their grants, the resource,
version and fields. Otherwise it drops its view and gets a new snapshot. A cursor or `grant` never
gives access.

`PairedResourceFollower` in `src/shared/plugins/paired-resource-follower.ts` is the client side. It
reports `unsupported_host` for an older host and the reason when there is no stream, so the client can
use the read path it had before. It keeps asking at a slower pace, so the view returns by itself once
access or an approved version does, except after `replaced`, `too_large` and `unsupported_client`.
Call `pause` when nobody can see the view and `resume` when they can again: a paused follower has no
stream, and the host decides whether the held view may continue. A view is `live` only while the host
answers.

#### Saving a reference

Save `frame.address`, never the view or its cursor. It holds the host, provider, project, type,
keyspace, key and schema version. It grants nothing, and opening it checks today's access.

| Change in the provider                        | Opening the saved address                             |
| --------------------------------------------- | ----------------------------------------------------- |
| Reload, update, restart, new title            | The same resource. Held cursors may get a reset.      |
| Saved version dropped, but both know another  | The same resource in the other version.               |
| No shared version                             | `unsupported_version`. Keep the reference.            |
| Resource deleted                              | `missing`, even if another one now has the same title |
| Keys now mean other things, `keyspace` raised | `replaced`. It never opens what has the key now.      |

Keys must be opaque IDs that you never reuse within a keyspace, and never titles or paths. Two
addresses name the same resource when `resourceIdentity` is equal, which ignores the schema version.
Collections, labels and notes belong to the plugin that saved the reference. To show a resource as a
card in chat, and what to show when it can't be read, see
[cards about a resource](chat-views.md#cards-about-a-resource-and-what-may-be-saved).

A host without the contract refuses the manifest with `unsupported_contract: liveResources@1` before
your worker starts. `@quirky/plugin-sdk/live-resources-fixtures` exports a saved address and data-only
cases for addresses, provider answers and frame sequences. Run them in each provider and reader.
[`live-resource-probe`](../../examples/plugins/live-resource-probe/src/worker.ts) has both sides.

#### Agent catalogs

`resourceCatalog@1` lets the agents that use your plugin's tools find and read live resources, without
a list of all of them in every prompt. It works on top of `liveResourceReads` and gives an agent nothing
that your plugin can't read. Add these to a reader that has a [tool catalog](plugin-development.md):

```json
"requires": { "liveResources": 1, "resourceCatalog": 1, "tools": 1, "toolSource": 1 },
"capabilities": [{ "kind": "liveResources:read" }, { "kind": "toolSource:read" }]
```

A provider opts each type in. Without `catalog`, no agent is told that the type exists:

```json
"catalog": {
  "description": "One build and how far it came",
  "key": { "description": "The build's ID, from recent-builds" }
}
```

Both texts are one line of up to 200 characters. Everyone who may read any part of the type sees them,
so name no optional field or source. If a type has a fixed set of keys, name them in `key.only`.

`@quirky/plugin-sdk/resource-catalog` has the tools to add to your own:

```ts
import {
  RESOURCE_TOOLS,
  RESOURCE_TOOL_INSTRUCTIONS,
  runResourceTool
} from '@quirky/plugin-sdk/resource-catalog'

const answer = await runResourceTool(ctx, request, { projectKey })
if (answer) return answer
```

It answers `resources_list`, `resources_describe` and `resources_read`, and returns `null` for your own
tools. It calls these, which you can also use yourself:

| Call                           | Answer                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `ctx.resourceCatalog.list`     | One page of entries that match `query`, with `total` and `next`. Up to 50 entries and `maxBytes` (4 KiB, at most 16 KiB) |
| `ctx.resourceCatalog.describe` | One entry with a JSON schema for its key, its permitted fields and how long an answer is valid, in 8 KiB                 |
| `ctx.resourceCatalog.read`     | One resource with its `revision`, `state`, coverage and records, up to `maxBytes` (8 KiB, at most 32 KiB)                |

`maxBytes` counts UTF-8 bytes of JSON. A token is at least one byte, so an answer never has more tokens
than that. If records are left over, pass `next` as `from`. A record too large for an answer of its own
is named in `oversized` with its size, so ask for fewer `fields`.

A handle isn't access. The host works out what the caller may read again on each call, and answers
`stale_handle` unless the handle still stands for exactly the same thing. That happens after either plugin
reloads or loses a grant, when the fields change, for another agent session and after a restart. A
handle that never existed gets the same answer, and a forbidden field gets the same `unknown_field` as a
misspelled one, so an agent can't find out what it isn't shown.

Other `unavailable` reasons are those of `open`, `stale_cursor`, `invalid_key`, `unknown_record`,
`revision_changed` and `rate_limited`. Each caller gets 60 calls a minute, and 10 that were refused.
`retryAfterMs` says when to try again. The host's audit log notes the plugin, kind of caller, session
digest, resource type, reason and size of each call, but no key, query, project or content.

Only a command that runs for the owner, a paired device or one of their agents has a catalog. A job or
another plugin's request gets `scope_denied` or `stale_generation`. Records can hold text that anyone wrote, so
`RESOURCE_TOOL_INSTRUCTIONS` tells the agent to treat them as data. Keep it in your instructions.

##### Limiting a task to some resources

If your plugin has a policy for what a task may use, pass `eligible` with every call:

```ts
const eligible = [
  { resource: { provider: 'lab.builds', type: 'build', key: 'bld_7f3a' } },
  { resource: savedAddress, fields: ['status'], at: { schema: 1, epoch: 'e1', revision: 3 } }
]
```

- The catalog then has only these, each with its key. The host leaves out what your plugin may not read
  before it ranks, counts or describes anything. So the list can only narrow, never add.
- `fields` narrows an entry further. `at` allows one revision, and a read says `revision_changed` once the
  resource moved on. The host keeps no old revisions. A derived type can't have `at`, because the host
  numbers each derived view for itself, so such an entry is left out.
- Get the list from your own policy for the active task, never from the agent. `runResourceTool` refuses
  `eligible` and `projectKey` in the agent's input.
- Taking an entry off the list, or changing it, ends its handle. An empty list gives an empty catalog.
  Without `eligible`, the catalog has every type that your plugin may read.

`@quirky/plugin-sdk/resource-catalog-fixtures` has a task with a resource read on demand, one held to a
revision, and one kept out with a marker that no answer may contain.

#### Agent-authored views

`resourceViews@1` lets the agents that use your plugin's tools compose a read-only view from live
resources, such as a cost and progress dashboard for one run. The agent proposes it, and **only the owner
can save, change or remove it**. No worker call does any of these.

```json
"requires": { "liveResources": 1, "resourceCatalog": 1, "resourceViews": 1, "tools": 1, "toolSource": 1 },
"capabilities": [{ "kind": "liveResources:read" }, { "kind": "toolSource:read" }, { "kind": "resourceViews:propose" }],
"contributes": { "resourceViews": { "consumers": ["quirky.project-resources"] } }
```

Add `RESOURCE_VIEW_TOOLS`, `RESOURCE_VIEW_TOOL_INSTRUCTIONS` and `runResourceViewTool` from
`@quirky/plugin-sdk/resource-views` to your tools, after those of the [agent catalog](#agent-catalogs).

A definition is data in fixed templates: `note`, `metric`, `progress`, `facts`, `table`, `columns` and
`section`. Each value names a source, a record and a declared field. `RUN_COST_VIEW` in
`@quirky/plugin-sdk/resource-views-fixtures` is a whole one. The host refuses:

- unknown keys and templates, markup, links, local paths and text that looks like a secret
- more than 16 KiB, 4 sources, 12 levels or 12 blocks in a row, and an object that contains itself
- a missing title, description or label, since these are what a screen reader and an older app get
- a resource without a `catalog`, or a field, that your plugin may not read. It never says which others exist

| Call                        | Answer                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `ctx.resourceViews.preview` | `previewed` with an opaque `viewId`, or `refused` with the problems. Nothing is saved |
| `ctx.resourceViews.list`    | The views of your plugin that the owner saved in the project                          |
| `ctx.resourceViews.open`    | A saved view with today's data, with what each source gives and what it withholds     |

The preview opens in the chat of the agent that asked, and under Saved views in the workspace's `+` menu
and on a paired phone. It lists every source and field. With `sample: true` it reads nothing and says that
its values are placeholders. It is gone after a day, a restart or a newer proposal for the same view.
Pass `revises` to propose the next version of a saved view.

A review fits one definition, the rights that both plugins have at that moment and one reviewer. If any
of these changed, saving answers `stale_review` and the owner looks again. The host keeps the definition,
the address of each source and up to 10 versions. It keeps no data, secret or right, so every opening asks
for today's data under today's rights. A withdrawn field disappears from open views within about 15 seconds.

Hosts that support this advertise `plugins.resource-views.v1`. An app without it shows a description of the
view in the chat, with no data and no way to approve it.

##### Pinning a view

A view that was saved can be kept by another plugin as `{ pluginKey, viewId }`. The reference holds no
definition and gives no access.

1. The plugin that proposed the view names yours in `contributes.resourceViews.consumers`.
2. You declare `"resourceViews": 1` and your own `liveResourceReads` for what the view reads.
3. `ctx.resourceViews.open({ projectKey, view })` then gives only what **both** plugins may read.

A view that was removed, never saved or isn't shared with you gives the same `unavailable`, `missing`.
Dropping your reference changes nothing about the view. `PINNED_VIEW` in the fixtures has a pin and the
answers before a field is revoked, after it, and once the view is gone. Run your consumer against it.

Provide [`captures.resolve`](#captures) for the record type `view` as well, and **Saved views** offers to
save each view you proposed to a plugin that requests that route. A proposal is never offered.
[`saved-view-references.ts`](../../examples/plugins/run-history/src/saved-view-references.ts) answers it.

#### Moving an existing panel

The [Run History example](../../examples/plugins/run-history/README.md) follows the run on screen once
someone turns its live updates on, and keeps its older reads.
`@quirky/plugin-sdk/resource-follower` has both halves of this:

- **Worker.** `followResource(ctx, input)` answers one turn for each call and keeps nothing between calls, so
  any number of panels can use it. It waits 12 seconds, because a paired desktop gives up on a panel command
  after 15. Validate `input` in your command first, as
  [`run-following.ts`](../../examples/plugins/run-history/src/run-following.ts) does. A second command calls
  `ctx.liveResources.release`.
- **Panel.** `new ResourceFollower({ projectKey, resource, schemas }, { follow, unfollow }, onState)` calls those
  two commands. It holds the view of one resource, resumes from its cursor and reports one phase to show:
  loading, live, stale, reconnecting, fallback or unavailable. Call `start()` when the view is on screen,
  `pause()` when it isn't and `close()` when it is gone. Start it again in `onPanelResync`, because the host
  drops the answer to a running call when it gives the panel a new session.
- **Agents.** [`run-delivery-tool.ts`](../../examples/plugins/run-history/src/run-delivery-tool.ts)
  opens the resource that the panel follows, so both show the same facts, coverage and revisions.
  [`agent-tools.ts`](../../examples/plugins/run-history/src/agent-tools.ts) adds the
  [agent catalog](#agent-catalogs) for everything else that the plugin may read.
- **Fallback.** Read with `requests` as before when the provider answers `not_provided`,
  `not_enabled` or `unsupported_version`. Tell the user that the view no longer updates by itself.
- **Expiry.** Compare `expiresAt` with a time from the host, not with the device's clock. The worker
  adds its own time to each answer for this.

To upgrade users, raise the plugin's version and add `liveResources: 1`, `liveResources:read` and the
`liveResourceReads` entry. The new capability needs their approval again. A host without the contract
refuses that version, so keep the previous release available for older hosts. The provider can
be updated before or after the reader.

### File references

`fileReferences@1` lets an API 2 worker keep a reference to a file, some lines or a folder, and open
it later. Your plugin never gets a listing, any contents or the path of an item outside the project.
To read source, use
[source snapshots](#source-snapshots). Declare it with `projects@1`, `invocation@1`,
`fileReferences:use` and `projects:read`. Every call needs a running command whose caller has access
to the project, and the host checks the grant, the workspace's membership and the real path again
each time.

- `pick({ projectKey, operationId, item })` shows the owner a native chooser for a `file` or a
  `folder`. While it is open, the answer is `choosing`: call again with the same `operationId`.
  Something inside a workspace of the project comes back as `{ kind: "workspace", workspaceId,
  path }`. Anything else comes back as an opaque `{ kind: "external", handle }`.
- `inspect({ projectKey, references })` checks up to 50 references and returns a state for each.
- `open({ projectKey, reference })` checks the reference again, then opens a file in the editor at
  its first line, selects a folder in the explorer, or shows an external item in Finder. It never
  runs anything, and never opens something that `replaced` the item.

A reference is `{ place, item?, lines?, known? }`. The place `{ kind: "project", path }` means the same path
in whichever checkout of the project has it. Lines are `{ start, end, digest? }`. Leave the digest
out to learn the one they have now, then store it to find out later whether they changed.

An inspection of something that is there also returns `seen`, an opaque note of which item it was,
and a `revision` digest for a file of up to 1 MiB. A file whose name
[source snapshots](#source-snapshots) leave out as a secret has no `revision` and no digest of its
lines. Pass `seen` back as `known` and the host compares the two. When the item was renamed within its workspace, the answer names the new place in `moved`.
The host recognizes the item itself, never a similar name or the same contents, and looks through a
limited number of paths. It answers without `moved` when it isn't certain.

| State         | Meaning                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `available`   | It is there, any lines read as they did, and it matches any `known`.                                                                                |
| `changed`     | See the reasons below.                                                                                                                              |
| `missing`     | It isn't there. The reason `workspace` means the checkout itself is gone, and `branch` that another branch or commit is checked out.                |
| `ambiguous`   | More than one checkout has it. Pick one of `workspaces` and use its `workspace` place.                                                              |
| `offline`     | Its disk isn't connected, or didn't answer.                                                                                                         |
| `unsupported` | It is on another computer, can't be opened here, or can't have its `lines` compared: it is over 1 MiB (`too_large`) or may hold secrets (`secret`). |

| Reason for `changed` | Meaning                                                                        |
| -------------------- | ------------------------------------------------------------------------------ |
| `lines`              | The lines differ or are gone.                                                  |
| `edited`             | The same item has other contents.                                              |
| `branch`             | It differs, and another branch or commit is checked out.                       |
| `rewritten`          | Another item has the path: the same one saved again, or an unrelated new one.  |
| `replaced`           | Something else took its place. `moved` says where the original went, if known. |
| `outside`            | The path now leads out of the workspace.                                       |

A handle only works for the plugin and project it was made for, on the host that made it. A folder
is one reference and grants nothing inside it. `pick` and `open` need the desktop app: a host
without a window answers `unsupported`, and a paired device can only `inspect`.

#### Cited source lines

`fileReferences.source@1` extends the contract for a plugin that shows where it read something, such
as an index. Read-only commands can cite, and only the desktop app can open.

- `cite({ projectKey, citations })` checks up to 20 citations. Each is `{ workspaceId, path,
  contentDigest, lines: { start, end }, revision, diff? }`. Take the digest and the commit from the
  [source snapshot](#source-snapshots) you read. An `available` citation comes back with a
  `reference`, a sealed string that names nothing.
- `openCited({ projectKey, reference })` checks the grant, the workspace, the revision, the file and
  what the lines say again. Then it opens the editor at the first line.

A `revision` is `{ tree: "working" }` or `{ tree: "commit", commit }`. With `diff: { side, other }`,
the lines open on the `original` or `modified` side of a diff with the `other` revision. Lines of a
commit without a `diff` open in that commit's own diff.

The states are `available`, `changed`, `missing`, `offline` and `unsupported`. On top of the reasons
above, `revision` means that the commit is gone or has no such file, and `diff` that the editor has
no diff of the two revisions. A changed or deleted range never opens somewhere else.

### Review notes

`reviewNotes@1` lets an API 2 worker put a suggestion among the review notes of a worktree or a
folder. The user finds it in Source Control on the desktop and decides whether to send it to an agent
or remove it. A Git worktree also shows it at its line in the diff, and in the review on a phone.
The phone has no review for a folder, so there the note waits for the desktop. Declare
`reviewNotes@1`, `projects@1` and `invocation@1` with `reviewNotes:add` and `projects:read`.

- `ctx.reviewNotes.add({ projectKey, workspaceId, key, path, lines, body })` adds one note. Choose a
  `key` that stays the same for the same suggestion: a note that is still there answers
  `already_added` and keeps what the user changed. The host puts the name of your plugin above the
  text. Only a command that the user started in the desktop app or on a paired device can add one. A
  job, an agent, another plugin or a read-only command can't.
- `ctx.reviewNotes.status({ projectKey, workspaceId, keys })` says which of your own notes are still
  `open` or already `sent`. It never tells you about the notes of the user or of other plugins.

One plugin can keep up to 100 notes in a workspace. Adding a note starts no agent, check or command.

### Approved requirements

`approvedRequirements@1` lets an API 2 worker read the requirements the owner approved for Heimdall
objectives. Declare `approvedRequirements@1`, `projects@1` and `invocation@1` with
`approvedRequirements:read` and `projects:read`. The calls only read, so a read-only command can make
them. Nothing here approves, changes or starts anything.

- `ctx.approvedRequirements.list({ projectKey, cursor })` returns up to 100 objectives, newest first, each
  with its `workspaceId`, `status`, approved `revision` and `sourceDigest`. `workspaceId` is null when the
  worktree was removed. `status` is `approved`, `awaiting-approval`, `not-tracked`, `unsupported` or
  `unreadable`; only `approved` has requirements to read.
- `ctx.approvedRequirements.read({ projectKey, objectiveId, revision, cursor })` returns the requirements of
  the approved revision, or of an earlier one. An answer is at most 48 KiB. A longer text goes on in the next
  page: `offset` says where a part starts, and `more` that another follows.

A `cursor` belongs to one revision. If the owner approves a newer one between pages, the rest of the old one
still arrives, with `current: false`. Start again without the cursor. A requirement ID that is no longer in
the list is retired.

`changePending` says that a newer proposal waits for the owner, never what it says. `sourceChanged` says that
the brief or plan the objective was enrolled with differs from the approved one. A `sourceId` that is free
text or a path arrives as null.

`{ state: 'unavailable' }` means that Heimdall isn't running on this host, not that there are no objectives.
An unknown objective and one outside the grant fail alike, with `scope_denied`. In a repository that several
projects use, only objectives that haven't ended and whose workspace still exists are listed. Each host
answers for its own objectives.

#### Verdicts

`approvedRequirements.verdicts@1` extends `approvedRequirements@1`. It tells what Heimdall's independent
reviews show about the workspace as it is now. A host without it refuses the manifest with
`unsupported_contract`, and a call from a plugin that doesn't declare it fails the same way.

`ctx.approvedRequirements.verdicts({ projectKey, objectiveId, requirementId })` returns one entry for each
requirement of the approved revision, never paged. Leave out `requirementId` for all of them. With it, you
get that one and `history`: up to 10 other reviews of it, newest first, and how many more there are.

- `verdict` is `met`, `partial`, `missing` or `unverified`. Only `met` with `applicability: 'applies'` is a
  current pass. Everything else is unproven, and `reasons` holds the verifier's codes for why.
- `recorded` is what the review behind `evidenceId` said. Don't show it as a current result. When `late` is
  true, files changed while that review ran, so it covers no version of them.
- `planned` says whether a task covers the requirement. A task, a link or an unrelated green check never
  shows that it is met.
- `asOfMs` is when Heimdall began to read the files. Show it with every claim. `workspaceRead` is
  `not_needed` when no review was ever recorded. After `timed_out` (12 seconds) or `failed`, nobody knows
  whether a review still applies.

Compare no digests yourself: `applicability` already covers the files, the approved text, the planned check,
the reviewer's setup and the machine. The answer never holds the reviewer's words or evidence. The user can
open those in Heimdall with the `evidenceId`. The call changes nothing, starts no review and asks for no
correction.

### Work evidence

`workEvidence@1` lets an API 2 worker import what the host recorded of the work in a project's chats: which
checks each claim of being done passed, how attempts ended, what they cost and which pull requests they
opened. Declare `workEvidence@1`, `projects@1` and `invocation@1` with `workEvidence:read` and
`projects:read`. Both calls only read. A record holds no message, prompt, command, file name or title.

- `ctx.workEvidence.list({ projectKey, holding, cursor })` returns up to 200 heads, each an `id` and a
  `revision` that changes with the record. `holding` names every trace `collection` the plugin still has.
  Delete what `drop` names at once. An erase in Observe counts as done for your plugin only when a later
  `list` no longer names the collection, so always send all of them. `withheld` counts the holdouts.
- `ctx.workEvidence.read({ projectKey, ids })` returns up to 10 records. Ask again for those in `rest`. An
  ID in `gone` was deleted, never started an agent, or isn't this project's any more.

A chat can go on with another agent, so each attempt names its own `agent`. The `attempts` are in the order
they took over. They are empty when a chat's program failed before it had a conversation: count that chat as
work whose cost and outcome aren't known. A rewind can take an attempt out of a later record. It was still made.

Compare the revisions with those you stored, read what changed, and delete a chat that a whole pass over the
pages didn't name. `{ state: 'unavailable' }` means that this host can't say, so change nothing.

`run` names the other chats that a chat's work belongs with. `askedBy` is the chat that asked it for an
opinion. `delegatedBy` is the chat that handed it a part of its own work: count what it cost there, and not
its work a second time. `startedFreshFrom` is the chat whose request a person started over in this one, so
this is another attempt. If that chat was deleted, this names the newest one before it that is left, or
still the deleted one. A `delegatedBy` chat has no events in Observe: `events` is
0, and `spend` is what its agent reported, only while the trace of the chat that delegated is shared and whole.

A `Known<T>` is a value or `{ unknown: reason }`. Never read a missing value as zero or as a pass. A claim's
`updates` come after it: one counts for the claim only when its `input` is the claim's own. An attempt's
`trace` is there only when a person shares it with `quirky observe enable --export-to plugin:<plugin key>`,
which this host accepts once your plugin has listed. Delete a trace at its `retainUntil`. Delivery is never
in a record. Join it through a session ID or a pull request's address, never by time or title.

The grant is checked at each call, and again before the answer leaves. The host answers for its own chats
only, those in folder workspaces included. `@quirky/plugin-sdk/work-evidence-fixtures` has records to test
against, which the host's own tests read too.

### Workspace tabs

`workspaceTabs@1` lets an API 2 worker find and open files and web pages, and start an empty terminal, in a
worktree or a folder of an approved project. Declare `workspaceTabs@1`, `projects@1` and `invocation@1` with
`workspaceTabs:open` and `projects:read`. Nothing here closes a tab, runs a command, brings Quirky to the
front, or changes which tab or workspace is shown.

- `ctx.workspaceTabs.find({ projectKey, workspaceId, items })` looks for up to 20 items and opens nothing. A
  read-only command and a paired device can call it, but not an agent or another plugin. An item is `{ kind: 'file', reference }` with a
  [file reference](#file-references), `{ kind: 'page', url }`, or `{ kind: 'terminal' }`.
- `ctx.workspaceTabs.open({ projectKey, workspaceId, operationId, item })` opens a file or a page unless the
  workspace already shows it, in any split and any browser profile. A match answers `reused`.
- `ctx.workspaceTabs.startTerminal({ projectKey, workspaceId, operationId, title })` starts a shell in the
  workspace, without a command. It never takes over a terminal the user opened.

Only the desktop app can call `open` and `startTerminal`. An `operationId` is your own name for one tab, 8 to
100 letters, digits, `_`, `:` or `-`. Store it before you call. If you lose the answer, ask again with the same
one: it always means the same tab, also after a restart, so you never get a second one. Give it to `find` to
look for that tab too. `elsewhere` says that the tab shows something else now. `find` adds the reason
`no_window` to an item that isn't open on a host without a window to open it in.

| `find` state | Meaning                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------- |
| `open`       | The workspace has the item, or the tab of the operation.                                     |
| `closed`     | Only for a terminal. It was closed, or the host has too many recent closes to rule that out. |
| `absent`     | Neither. A file or a page that was closed is also `absent`.                                  |
| `unknown`    | The same operation still runs, the host has no window, or its window didn't answer.          |

| `unavailable` reason | Meaning                                                                            |
| -------------------- | ---------------------------------------------------------------------------------- |
| `remote`             | The workspace is on another computer over SSH.                                     |
| `offline`            | Its disk isn't connected, or didn't answer.                                        |
| `missing`            | The file isn't in this workspace.                                                  |
| `ambiguous`          | More than one place matches the reference.                                         |
| `replaced`           | Something else took the file's place.                                              |
| `outside`            | The reference leads out of the workspace.                                          |
| `no_window`          | Quirky has no window on this host.                                                 |
| `no_answer`          | The window didn't answer in time. The page may still open: ask again.              |
| `never_opened`       | The user never opened this workspace. A first tab would make it skip its own tabs. |
| `not_owned`          | Another Quirky keeps the tabs of this workspace.                                   |

You never get a tab's ID, an absolute path or the address a page shows now. If your access ends while a tab
opens, the call fails with `scope_denied` and the tab stays.

### Captures

`captures@1` lets an API 2 plugin review and save what the owner picked somewhere else in Quirky: a
web page, an issue or pull request, part of a chat, a selection in a terminal, an artifact or
another plugin's record. Declare it with `projects@1`, `invocation@1`, `captures:review` and
`projects:read`, and name a main panel:

```json
"captureReview": { "panel": "library", "title": "Save to Library" }
```

The title becomes the button. Pressing it opens your panel in a dialog, and `onCaptureReview` in
`@quirky/plugin-sdk/panel` passes it a `captureId`. The host holds one capture at a time, in memory
only. It ends when the dialog closes, after an hour, or when your plugin loses its approval.

- `read({ projectKey, captureId })` returns the draft: `version`, `title`, `source`, the only
  `projectKey` it can be saved to if there is one, and up to 2,000 characters of the text the owner
  selected. The host has removed terminal control sequences, hidden characters and sign-in details in
  addresses. `excerpt` is null when the text looks like it holds a password or key. Refuse a
  `version` your plugin doesn't know.
- `confirm({ projectKey, captureId })` checks the project and the source again when the owner
  saves. Store nothing unless it answers `ready`. It answers `source_changed`, `source_missing`,
  `other_project` or `gone` instead of returning a different selection. Its `handle` leads back to a
  chat or an artifact, and works only for your plugin and that project.
- `open({ projectKey, source })` shows what a stored handle or record came from.

These calls need the desktop app on the Mac that owns the plugin. Ask before you keep the selected
text: the default should be the reference alone. Treat the text as text, and never run it.

A plugin offers its own records with two calls in its panel. `captureDestination()` returns the
title for a button, or null when nothing can take the record. `offerCapture({ projectKey, title,
record: { type, id } })` opens the review, and works only after a click or a key press. Both plugins
must declare the route below. The host asks it for the record before it opens the review.

| Side     | Declaration                                                                                              |
| -------- | -------------------------------------------------------------------------------------------------------- |
| Provider | `"provides": [{ "name": "captures.resolve", "version": 1, "handler": …, "consumers": ["lab.library"] }]` |
| Reviewer | `"requests": [{ "pluginKey": "lab.index", "name": "captures.resolve", "version": 1 }]`                   |

The route takes `{ type, id }` and answers `{ state: "found", title, revision }`, where `revision`
can be null, or `{ state: "missing" }`. Answer `missing` for a record of another project too. When
another record of the same type replaced this one, add `supersededBy: { id, title }`. A plugin that
saved the record asks again to find out whether it changed, so keep `revision` the same until the
record does. Opening
a saved record shows the panel of the provider's first workspace slot, with `<type>:<id>` as its
`resourceId`. A provider without that slot has a record of type `view` opened under **Saved views**.

### Project activity

`projectActivity@1` tells an API 2 plugin what is going on in one approved project or folder. Declare it
with `projects@1`, `invocation@1`, `projectActivity:read` and `projects:read`. The host reads the sessions
and the Needs you list it already keeps. Your plugin can't answer, stop or change anything with it.

- `sessions({ projectKey })` lists the open agent sessions in the project's workspaces. Each has an `id`,
  a `title`, the `agent`, a `workspaceName` and a `state`: `active`, `idle`, `waiting`, or `unknown` when the
  computer that runs it can't be reached.
- `decisions({ projectKey })` lists what waits for the owner, oldest first, with a one-line `title`, who it
  is `from` and `since` when. The host has removed paths and credentials from these lines.
- `open({ projectKey, item: { kind, id } })` shows a `session` or a `decision` on the surface that owns it.
  It answers `opened`, `missing` or `unavailable`, and never answers the decision.

Each list has up to 50 rows and the `total`. IDs only work for the same project, so read them again
instead of storing them. Nothing reports a change, so say when you asked. A host without the desktop app
answers `unsupported_contract`, which doesn't mean that nothing is going on.

### Durable session usage

Declare `agentUsage@1`, `projects@1` and `invocation@1` with `agentUsage:read` and
`projects:read`. `ctx.agentUsage.changes({ projectKey, cursor?, limit? })` pages
durable turn-level usage samples captured on the host even while the plugin was
stopped, keyed by stable `sampleId` and `revision` for idempotent deduplication.
`ctx.agentUsage.session({ projectKey, sessionId })` reads all samples for a single
session with explicit `complete`, `partial` or `unavailable` coverage.

A sample's `micros` is the session's running total, not what the turn added. A total below the one
before it means that the agent started counting again, so neither the newest nor the highest total is
what a session cost. `addedCosts(samples)` from `@quirky/plugin-sdk/agent-usage` says what each sample
added. See the [types](../../src/packages/plugin-sdk/agent-usage.d.ts). `quality` is `estimated` when the agent calls
its amount an estimate or works it out from its own prices, as Claude and Pi do. A chat whose agent
gives no cost has no samples, and neither does a Claude chat that continues a conversation from before it, because its total counts that too.

Usage calls name a session by a digest, not by the `sessionId` that `sessions@1` returns. In samples
and in `session()`, `sessionId` is the lowercase hex SHA-256 of
`JSON.stringify([projectKey, sessionId])`, where the inner `sessionId` is the one `sessions@1`
returned. The derivation is part of `agentUsage@1`, and `usageSessionId(projectKey, sessionId)` from
`@quirky/plugin-sdk/agent-usage` makes it.

### Loop history (experimental)

Version 1 can still change or go. Declare `loopHistory@1`, `projects@1` and `invocation@1` with
`loopHistory:read` and `projects:read`. The host reads its own loops when you ask; it keeps no feed,
and no loop waits for your plugin.

- `ctx.loopHistory.list({ projectKey, cursor?, limit? })` names the project's loops in the order they
  were created, up to 50 a page, each with a `revision`. Pass the returned `cursor` until it is null.
- `ctx.loopHistory.read({ projectKey, id })` returns one [`LoopRecord`](../../src/packages/plugin-sdk/loop-history.d.ts):
  how the loop ended, its attempts, decisions, checkpoints, restores and questions to its owner, with
  cost, time and policy. It holds codes, numbers, hashed IDs, the agent and a plain model name. It
  never holds prompts, output, commands or paths.

The total cost includes agents that the loop's agents started through Quirky. `roles.otherWorkers` is
true when one of them used another agent or model.

An `id` is hashed for its project, so it isn't the `loopId` that `ctx.sessions.loopStart` returns.
Keep one record per `id` and replace it when its `revision` differs. Late usage, a withdrawn
checkpoint and a restored backup all show up that way, and reading twice counts nothing twice.

- Run one sync at a time per project.
- Delete a stored loop only when it is missing from a list you read from start to end. It can come
  back with the same `id`, for example once its repository is in one project again, so keep what a
  person added to it.
- Never treat a failed call as an empty list. `cursor_expired` means start the list again.
- Keep the old record on `loop_unreadable`: the loop is there, but this host can't read it.
- `catalog_unavailable`, `project_unavailable`, `loop_history_unavailable` and `unsupported_contract`
  say nothing about which loops exist.

Null means unknown, never zero. `verified` means the loop's own checks passed, not that its work was
delivered, and `stopped` is neither a success nor a failure. A loop isn't listed when it runs over SSH
or its repository is in several projects, or while its worktree is assigned to another project. After
a worktree is removed, its loops count for its repository's project.

When an Improve loop's results trade one number for another, someone can choose between them.
`interventions.resultChosen` names the current choice, even if that checkpoint was withdrawn since. It is
null for a choice that was taken back.

Several agents can work on one loop. `roles.worker` is the one it was started with. When another agent
or model worked on it, or its settings let one, `roles.otherWorkers` is true and the model is null.
Compare loops only if `policy.agents`, `policy.race` and `policy.asksBeforeReset` match as well. A host
that is too old for these settings leaves the fields out. `policy.limits` has a code for each of them,
and a later host can add more, so keep codes you don't know.

A race lets several agents work on the goal at once. Its cost and working time, added up over its
workers, are in `total` and in `races`, but in no attempt. `total` also holds checks from before the
first attempt or a race, so the parts can add up to less. `appliedBy` says whether the race's own rule or a
person applied its result. That isn't a restore, and a race's files aren't among `checkpoints`.

With a handoff policy, `policy.sessionPolicy` decides nothing. Each attempt's `sessionPolicy` says
whether it got a new session, and is null when the host no longer knows. `policy.advice` says whether
progress advice was followed, not what it said. `limits` names every limit that was set and never its
size, and all spending counts in the one `total`, whatever limit it counts against.

### Generic workspaces, sessions, execution leases and owner approvals

An API 2 worker can also declare the following project-scoped contracts alongside
`projects@1` and `invocation@1`:

- `workspaces@1` (`workspaces:manage`): create/remove managed worktrees, create/delete
  plugin-owned folders with seed files, inspect workspace Git/session status, and
  read/write/copy relative files confined within approved workspaces.
- `workspaces.discard@1` (`workspaces:manage`, needs `workspaces@1`): make a worktree with only
  Git's files, and remove a worktree this plugin made, changed or not.
- `sessions@1` (`sessions:manage`): idempotently launch, inspect, title, and stop agent
  sessions in approved workspaces, optionally bound to an active execution lease.
- `sessions.directory@1` (`sessions:manage`, needs `sessions@1`): list the agents a
  project can start and its open agent sessions, and send a prompt to one.
- `sessions.catalog@1` (`sessions:manage`, needs `sessions@1`): richer `agents` answers with
  `details: true` — each agent's default model, structured-chat support and loadable skills,
  plus the workspace's skill names. Needs no entry in `requires`: check
  `context.contracts['sessions.catalog'] === 1` before passing `details`, and let that call's
  errors propagate. See [Agent sessions](#agent-sessions).
- `sessions.turnControl@1` (`sessions:manage`, needs `sessions@1`): `cancelTurn` and the extra
  `inspect` fields (last activity, completed-turn flag, current turn, minimal tool calls).
  Needs no entry in `requires`: check `context.contracts['sessions.turnControl'] === 1` and
  that `sessions.cancelTurn` exists before calling. See [Agent sessions](#agent-sessions).
- `sessions.chats@1` (`sessions:manage`, needs `sessions@1`): start an agent as a chat without
  a tab, and read its state, cost and last reply. This one and the next four need no entry in
  `requires`. See [Agent sessions](#agent-sessions).
- `sessions.limits@1` (`sessions:manage`, needs `sessions.chats@1`): start such a chat with a
  time limit, a cost limit or both. See [Agent sessions](#agent-sessions).
- `sessions.isolated@1` (`sessions:manage`, needs `sessions.chats@1`): start such a chat without
  the person's own settings and keys. Not proven on a signed-in Mac yet. See
  [Agent sessions](#agent-sessions).
- `sessions.readOnly@1` (`sessions:manage`, needs `sessions.chats@1`): start such a chat with
  tools that only read, in its own folder. Not proven on a signed-in Mac yet. See
  [Agent sessions](#agent-sessions).
- `sessions.continue@1` (`sessions:manage`, needs `sessions.chats@1`): send one more message in
  such a chat, within the limits it has. See [Agent sessions](#agent-sessions).
- `sessions.reviewedStart@1` (`sessions:manage`, needs `sessions@1`): see how each agent would
  start, find out what became of a launch, and fill in New loop for a person to start.
- `sessions.children@1` (`sessions:manage`, needs `sessions@1`): save which sessions a run
  is waiting for, stop them in order, and share one budget between them. See
  [Child work](#child-work).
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
  notice that nobody answers. When the host offers `ownerApprovals.occurredAt@1`, pass
  `occurredAt` (epoch ms) so the row shows when the reported event happened. The host keeps
  unanswered approvals in memory, so resubmit every open `correlationId` when your worker
  activates: an item still shown is re-attached without a second alert, and it can't be
  answered until you do. A cursor from before a restart reads from the start. An accepted
  answer is stored until you have it, including across a restart. When the host offers
  `ownerApprovals.acknowledge@1` (check `context.contracts`; no `requires` entry is needed),
  call `changes` with `acknowledges: true`, commit each answer to your own storage, then
  `acknowledge` its `deliveryId`. Delivery is at least once: the same `deliveryId` comes back
  until you acknowledge it, so applying it twice must change nothing. `reset: true` means
  your cursor no longer applied and the page starts from the oldest answer. Without
  `acknowledges`, reading past an answer confirms it. At 500 unconfirmed answers, a new
  question fails with `owner_approvals_backlog`. Resubmitting an answered question with
  different options or a different floor discards the answer and asks again. Disabling or
  uninstalling your plugin, or removing the project, discards it too. Other resolutions are
  kept in memory, newest 500 per plugin.
  When the owner goes to an item's source from Needs you on the same desktop, the host
  opens your plugin's first `main` panel and calls `onPanelSlot` with
  `slotId: 'quirky:approval'`, the approval's `projectKey` and its `correlationId` as
  `resourceId`. Show what asked, or ignore the call to stay on the default view. No
  manifest slot can use this ID. Older hosts never send it.

## Shared attempt history

`@quirky/plugin-sdk/attempt-history` is a compact, portable record of what was tried and what came
of it, so a repetition matcher can read any producer's history. Like check results, it's bundled
into your plugin and needs no contract, grant or minimum host. It stores and matches nothing. See
the [types](../../src/packages/plugin-sdk/attempt-history.d.ts).

An `AttemptHistory` has events in order, oldest first, up to 500 with unique IDs, and says what it
can't show:

| Field      | Meaning                                                                                |
| ---------- | -------------------------------------------------------------------------------------- |
| `coverage` | `all-actions`, or `checks-only` when the producer can't see the commands a worker ran  |
| `ending`   | `running`, `complete`, or `incomplete` when recording stopped before the work did      |
| `events`   | `action` events, and a `gap` event wherever some are missing, with the count or `null` |

An action has its attempt, an opaque `scope`, `actor`, `input`, `command`, `outcome`,
`errorSignature`, `change`, `checkDelta` and `otherActivity`. `null` and `unknown` mean unknown,
never zero or unchanged.

- `scope` is equal only for the same objective revision and queue item.
- `input` is what the command ran against, such as a dataset. Leave out the worker's own edits.
  Otherwise no command ever repeats.
- `command` is the SHA-256 of `normalizeAttemptCommand(command)`, and `errorSignature` covers
  `normalizeFailureOutput(output)`. Never put the text in the value. Extra fields make the whole
  history unreadable.

`readAttemptHistory(value)` validates wire data and returns `{ history, problem }`.
`attemptActionKey(event)` is equal for one command on one input in one scope, and `null` when the
input is unknown. Equal keys show a repeat, not a failure: also compare `outcome`,
`errorSignature`, `change` and `otherActivity`. Don't claim a repeat across a gap.

`@quirky/plugin-sdk/attempt-history-fixtures` exports `ATTEMPT_HISTORY_FIXTURES`, data-only cases
with the events that share a key. Run them in each producer and matcher.

`toAttemptHistory` in `src/shared/fork-loops/loop-attempt.ts` maps loop attempts to a
`checks-only` history. An adaptive loop stores its attempts on the host
([recovery guarantees](../reference/recovery-guarantees.md)). Loops sends no attempt history to plugins
yet.

## Shared check results

`@quirky/plugin-sdk/check-results` is a portable value for "this check had this result on
exactly these inputs", and a pure function that says whether it still counts. It calls no
host API and is bundled into your plugin, so it needs no contract, grant or minimum host.
It stores, selects and runs nothing. Each engine keeps its own records and decides delivery.
See the [types](../../src/packages/plugin-sdk/check-results.d.ts).

A `CheckResult` binds a check ID and a member (`key`, `host`) to:

| Field                 | Meaning                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `input`               | `git-worktree`, `folder-manifest`, `unsaved-buffer` or `unavailable` with a reason                         |
| `testDigest`          | SHA-256 of the test definition. `null` is unknown.                                                         |
| `configDigest`        | SHA-256 of the check configuration. `null` is unknown.                                                     |
| `environment`         | Identity of the environment the check ran in. `null` is unknown.                                           |
| `requirementRevision` | Revision of the requirement being proved, or `null`                                                        |
| `grant`               | ID and revision of the grant the check relied on, or `null`                                                |
| `attempt`             | Attempt number, from 1                                                                                     |
| `status`              | `passed`, `failed`, `pending`, `canceled`, `skipped`, `unavailable` or `stale`, with a `reason` code       |
| `observedAt`          | ISO time the result was recorded. It never makes a result current.                                         |
| `evidence`            | Up to 16 `{ id, digest }` references. IDs, reasons and environments are at most 128 characters, no spaces. |

A `git-worktree` input has `base` (or `null`), `head`, and `changes`: `'clean'` or a digest of
the relevant uncommitted files. A `folder-manifest` digest covers the paths and contents of a
declared file set. Only compare manifest digests made the same way. An unsaved buffer never
matches the saved file. Never make up a commit for a folder. When you can't identify an input,
record `unavailable` with the reason.

Put digests in the value, never commands, logs or answer text. Extra fields make the whole
value unreadable.

### Applicability

`assessCheckResult(recorded, current)` takes the result and the same bindings as they are now,
and returns `{ applicability, reasons }`. Both arguments are validated, so pass wire data as
received. It never throws on a bad value.

| Applicability    | When                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| `applies`        | `status` is `passed` and every binding is known and equal                                                    |
| `stale`          | The input, test, configuration, environment, requirement, grant or attempt changed                           |
| `unavailable`    | A value is unreadable, an input, test, configuration or environment is unknown, or the check was unavailable |
| `not-certifying` | It's another check or member, or the check failed, is pending, was canceled or was skipped                   |

A result recorded as `stale` reads `stale`. Its reason is `marked_stale` when it's about the
current bindings, and otherwise names what differs. A consumer picking among records lets a newest
`marked_stale` one withdraw an older pass. When two records have the same `observedAt`, the one
that doesn't certify wins. A record for the same check, member and inputs whose time can't be read
blocks a pass as `unavailable`.

Only `applies` certifies. An owner who approves an unavailable or waived check makes a decision
in that engine. The result stays `unavailable` or `skipped` and never becomes `passed`.
Independent review belongs to the input it read and doesn't carry to another revision.

A new session on the same member and host doesn't change any binding, so a result survives a
remote reconnect. For revoked access, pass the current input as
`{ kind: 'unavailable', reason: 'scope_denied' }`.

### Versions and absent consumers

The value carries `version: 1`. A reader returns `unavailable` with `unsupported_version` for
any other number, and `malformed_result` or `malformed_expectation` for a version 1 value with
missing, extra or invalid fields. Adding a field therefore needs a new version. Plugins, hosts
and clients update independently, so treat both answers as no proof. An older host that can't
report a member's state gives the current input `peer_unsupported`.

Nothing requires a consumer. Without one, no result is recorded and gates, engine stores and the
execution snapshot contract behave as before. A required check with no result is not verified.

`@quirky/plugin-sdk/check-results-fixtures` exports `CHECK_RESULT_FIXTURES`, data-only cases with
their expected answers. Run them in each consumer.

### A chat's checklist

Quirky plans and judges the checks of a chat whose repository lists some under
[`checks:` in quirky.yaml](../site/content/docs/model/quirky-yaml.mdx#checks). It never starts one: it
recognizes the permitted commands the agent runs and reads CI for the chat's pull request. It writes
the outcome as one `status` row with `presentation: 'verification-checks'`, a text that names every
open item, and a `checklist` field (`VerificationChecklist`). A chat view gets the same value as
`ChatViewItem.checklist`. A host that writes these rows has the `agent-session.checklist.v1`
capability. Without it, a missing checklist says nothing about the chat's checks.

- Only a `passed` item is closed. `openCount` counts every other one, and a behavior no check covers
  is an item of its own, so a chat whose checks all passed can still have open items.
- Item IDs (`check:<id>`, `requirement:<id>`, `policy:<name>`, `suggested:<hash>`) stay the same
  across restarts and on every client. `revision` changes when anything the list says does.
- `requirements.coverage` is `none` when nothing gave Quirky approved requirements, and `last-known`
  when their source can't answer. `impact` is `unknown` when Quirky can't tell what changed, and then
  every check is listed.
- `correction` says how the one automatic correction of the chat's last request went, once its turn
  has ended. `passed` means that the checks it was for pass on the final files and no other fails. It
  is missing when Quirky didn't decide about one, and on an older host.
- It says nothing about whether to deliver. Whatever owns delivery reads the results and decides.

- `claim` stands beside the items once the agent finished a request's work. It keeps three things
  apart: `reported` (what the agent said about single checks in a structured report), `observed` and
  `trace` (test commands that are a run of no listed check, and what Observe recorded), and the
  items, which alone hold what was verified. Prose is never read as a claim. A check missing from
  `reported` has no known claim.
- `claim.warnings` names each item without a current independent pass as `contradicted`, `stale`,
  `missing`, `pending` or `unsupported`, with the evidence IDs per kind of statement. A zero exit, an
  unrelated passing command, a trace or the agent's own words never clear one. Only a pass that
  applies does. The warnings are advice: they start nothing and block nothing. A check that had passed
  when the claim was made and fails on other files since, such as those an undo brought back, is
  `stale` and not `contradicted`.
- `claim.id` and `claim.reported` are the statement, and stay as they were made. `claim.warnings`
  isn't a record of that moment: until a later turn's list replaces this one, it follows the items,
  so a late pass removes its warning under the same `id`. A replaced list keeps the warnings it last
  had. `claim.later` links each change since, such as an edit after a pass, a required rerun or a late
  CI result, oldest first and at most the newest ten. The `from` of an item's first change is how it
  stood when the claim was made, unless older changes were left out. When the files are back as the chat
  found them, after an undo for example, the check leaves the list and its result, a pass or a failure,
  becomes `stale` here.
- A turn that adds nothing gets no list of its own, so the list before it stays current and goes on
  gathering changes. When the next request calls a tool before Quirky has read the files a turn left,
  the items of that turn are `unavailable` with `files_moved_on`, because nothing can show any more
  whether its results still held.
- A build that can't read a claim drops only the claim.

A chat in a folder without `checks:` gets no list and no claim, and so do turns from before the host
judged checks. The client then only says that the changes weren't judged.

An extension reads the list and its evidence through the `check-plan` module. `request('checklist', {})` returns the list,
and `request('check-evidence', { checkId })` returns one check's `expected` bindings and recorded
`results` for `assessCheckResult`. Its `tests-linked` report names test files the agent wrote. That
can add a check the repository permits, never a command, a status or a permission.

The `check-correction` module asks `request('decide', { calls })` as a run is about to end. `calls`
holds when each of the chat's model calls ended and what it cost, and Quirky adds up those of the
request. The answer is `correct`, with the `message` to continue on and an `operationId`, or `finish`
with a `reason`. A `correct` answer uses up the request's allowance before it is sent, so asking again
gives `finish` with that `operationId`. Never send a `message` twice. Pi saves what a run would go on
with even when the person stops it or writes first, and an extension that is off can't take that back.
So save only a neutral note, send the `message` in its place, and save the `message` over the note
with a `context_edit` once the model has answered it.

`budget` in a `correct` answer is the working time and cost the request has left. Once it is used up,
end the run before its next model call. Report each `progress` of the operation: `started` once the
model gets the message, `overtaken` if a message came first, `not-continued` if the run ended without
it for any other reason, and `time-limit` or `cost-limit` if you ended it for the budget.

### Current producers

Pipelines maps a gate result in `plugins/pipelines/src/gates/gate-check-result.ts`. A review
result also binds the stage's prompt, skill, cast and rounds, the review round, the latest
verdict and whether its reviewer now counts as an author, so it doesn't carry to another revision,
definition, round or verdict, or outlive the reviewer modifying files. A relayed review
pass is `unavailable` with `reviewer_pass_relayed`. A `draft-pr-open` result is `unavailable` with
`review_state_unbound`, because nothing binds the pull request's state. The attempt to expect is
the member's own latest recorded one, so another member's failure doesn't supersede it. The host
reports no digest of uncommitted files or folder contents, so only a clean Git checkout, read
before and after the check, gets a known input. A dirty worktree or a folder is `unavailable`.
The caller supplies `environment` and `grant`. The engine derives the environment from the member's
host and the grant from the run's lease, stores each accepted result beside its gate result, and
reassesses `required` earlier stages before another required stage, the last stage or a Draft PR
stage passes. It never edits the stored result, and `runs_get` reports each stage's `applicability`
separately. Only `stale` blocks: the stage waits on one owner card that says what changed.
`unavailable` is recorded and doesn't block. Nothing is re-run. The same comparison runs before an
owner's approval is applied.
`src/shared/required-check-assessment.ts` reads these values without Pi or Pipelines.

`sourceChanged` on an isolated execution snapshot also covers the contents of untracked,
non-ignored files, including when `status.showUntrackedFiles` hides them. An untracked symlink is copied into the snapshot as a link, and only its
target text is compared: a change to a target outside the snapshot, including one reached by an
absolute path back into the worktree, goes unnoticed, and a check that writes through such a link
writes to that target. A relative link to an ignored file dangles in the snapshot, as ignored files
aren't copied. The host can compare up to 10,000 such files and 256 MiB. Above that, or when
one can't be read, a check doesn't start (`git_unreadable`), and one that grew past the limit
while running reports `sourceChanged: true`.

## Handoffs

`@quirky/plugin-sdk/handoff` decides what a replacement agent session may be given, and pins it in a
manifest. It calls no host API and is bundled into your plugin, so it needs no contract, grant or
minimum host. It starts, stores and reads nothing. The engine that owns the work gathers the
material, launches the session and keeps the manifest. See the
[types](../../src/packages/plugin-sdk/handoff.d.ts).

### Policies

`resolveHandoffPolicy({ requested, session, host, allowed, rule, recommendation })` turns the policy
someone asked for into the one that can be honored, with a reason. It can end up passing less than
was asked for, never more.

| Policy          | Passes, besides the goal, instructions, constraints, scope and the user's steering             |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `continue`      | The same session. One that is lost or can't be reused becomes a `handoff`                      |
| `handoff`       | Verified failures, test references, artifacts, resources and one bounded summary               |
| `evidence-only` | Verified failures and test references                                                          |
| `clean`         | Artifacts and resources                                                                        |
| `adaptive`      | One of the above: `recommendation` if `allowed` includes it, otherwise the engine's own `rule` |

`host` says what you can really provide. Report `workspace: 'shared'` and `memory: 'unverified'`
unless something enforces more. The answer lists what is missing in `isolation.gaps`: show it.

### Manifest

`createHandoff(request)` returns `{ status: 'ready', manifest, text }` or
`{ status: 'paused', reason, subject }`. When it is paused, start nothing. `text` is the only thing to
give the new session, so every engine passes the same material the same way.

- An item passes only if its `audience` is `worker`, its `kind` is known, its grant is active, and the
  content held now has the digest that was approved. A transcript has no kind, so it never passes.
- A required item that can't pass pauses the start, as do a rejected checkpoint, a missing goal, and a
  limit that is spent or whose spend is unknown.
- A `verified-failure` needs someone other than its author in `verifiedBy`, and must be about the
  current `input`. When you can't identify the files, pass `input: null`: such evidence is left out.
- Use `handoffTextItem({ id, kind, label, text, digest })` for text you hold yourself, and redact what
  an agent wrote first.
- Use `handoffResourceItem(id, ref, found)` for a frozen input. Ask its provider again for each new
  worker, and pass `null` when it doesn't answer. A collection is never expanded, and a revision other
  than the approved one is `content_changed`.
- `frozenInputFound(ref, answer, digestOf)` reads the answer of a provider of frozen inputs. It takes the
  text only when the revision and the digest, computed again, are the approved ones. An answer it can't
  read is no grant, and never means that the input was withdrawn.
- `handoffItemProblem(item, input)` is the rule `createHandoff` applies to each item. Before you repeat a
  start whose text you saved, ask it again with a new answer of the provider. Null means that the item may
  be passed on.
- Give exact copies the IDs `resource-0`, `resource-1` and so on. `frozenInputNumber(itemId)` gives the
  place of one in the list, counted from one, and `frozenInputProblem(reason, copy)` says why it holds a
  start back. It returns null for a reason that isn't about a copy.
- The text of a resource is named as an unverified copy, and `asSavedData(text)` puts `| ` before each of
  its lines, so a copied heading never reads as one of the host's. Text without those marks is unchanged.
  The line that names it also says when `completeness` is `partial` or `unknown`, and when the text has
  CRLF or CR line endings, which a terminal can change.
- The manifest holds digests, IDs and reasons, never the material. `inputs` is everything the worker
  was given. `audit` names what was left out, for people, and is not in `text`.

### New attempts, resumes and outside effects

`start: 'new-attempt'` is new reasoning. `'resume'` picks up a suspended task and only works in the same
session. Either way `allowance` carries what is already spent, and neither grants a permission.
List each write outside the workspace in `effects`. `assessHandoffOperation(manifest, operation)`
refuses one that was `applied`, and one that is `unresolved`, because it may have happened. `id` names
one start: reuse it when you try that start again, so your engine can recognize it.

### Versions and fixtures

The manifest carries `version: 1`, and `policy.revision` rises when the rules change. A request with a
missing, extra or invalid field is paused as `malformed_request`.

`@quirky/plugin-sdk/handoff-fixtures` exports data-only cases: `HANDOFF_POLICY_FIXTURES`,
`HANDOFF_FIXTURES`, `HANDOFF_INTERRUPTED_WRITE`, and `HANDOFF_SCENARIO`, whose markers you plant in your
own stores to check what reaches a worker.

### Current consumers

Loops ([recovery](../reference/recovery-guarantees.md#loop-handoffs)) and Pipelines
([README](../../plugins/pipelines/README.md#what-a-new-session-inherits)). Both share the workspace
between sessions, and ask Project Resources for their
[exact copies](../../plugins/project-resources/README.md#exact-copies). Neither has a provider for
unresolved effects. Advice comes from the [progress referee](#progress-referee).

## Progress referee

`@quirky/plugin-sdk/referee` says whether an approach still pays off, and records what your engine did
about it. It never says whether the goal is met. It calls no host API and is bundled into your plugin,
so it needs no contract, grant or minimum host. It starts, stops and stores nothing. See the
[types](../../src/packages/plugin-sdk/referee.d.ts).

### Asking

1. Build a `ProgressInput` from what your own checks observed. Every key is fixed, and output, files and
   failures travel as digests, so a transcript, a hidden answer or an evaluator's label can't get in.
   Say `unknown` or `null` for anything you didn't measure. Digest `comparableFailure(output)` for
   `failure`, so times and line numbers don't make the same failure look new.
2. `assessProgress(input)` returns the shared rules' recommendation. It is pure.
   `consultReferee({ input, provider, bounds })` does the same, or asks `provider` within a time and cost
   limit. A provider that fails, is late, costs too much or answers something else gives a `problem` and
   no recommendation.
3. `decideReferee({ consultation, input, policy, host })` returns the record to save **before** you act.
   `effective` is null unless your engine may act on it, and then `veto` says why.
   `refereeHandoffChoice(record)` turns it into the `recommendation` of an adaptive handoff.
4. After the next attempt, `settleRefereeOutcome(record, input)` adds how it went.

A stall needs both: exploration has finished (three measured attempts, or an earlier gain), and at least
two attempts in a row repeat a failed approach without a real gain. A rewrite whose failures keep
changing, an outside wait and missing measurements are each named as such and never count as a stall.

| Action                       | Means                                                                |
| ---------------------------- | -------------------------------------------------------------------- |
| `continue`                   | Same worker, same approach                                           |
| `reset`                      | A new session for the same work, through your engine's handoff       |
| `pivot`, `rotate`, `explore` | Another approach, another worker, or several approaches side by side |
| `backtrack`                  | Go back to `checkpoint`                                              |
| `wait`                       | Until `wake`, for at most an hour                                    |
| `escalate`, `terminate`      | Ask the owner, or stop. Neither says that the goal was met           |

### Rules for an engine

- List only actions you really perform in `host.supported`. The rest become `unsupported_action`.
- Report a stop, a protected path, an open question, a required check or a hard cap in `host.holds`. Any
  of them outranks advice. Check them again after a provider answers.
- `mode: 'advise'` records and changes nothing. `experiment` allows only `continue` and `reset`.
- Without a recommendation, or with a veto, go on by your own rules and limits.
- Nothing here completes work or gives back a limit. An unknown spend against a limit blocks a change of
  course.

`@quirky/plugin-sdk/referee-fixtures` exports data-only cases: `REFEREE_FIXTURES`,
`REFEREE_REFUSED_INPUTS`, `REFEREE_DECISION_FIXTURES`, and `REFEREE_SCENARIOS`, which you replay through
your own engine to check that it gives the same explanation as the others.

### Who uses it

Loops ([recovery](../reference/recovery-guarantees.md#progress-advice)) and Pipelines
([README](../../plugins/pipelines/README.md#progress-advice)), both off unless someone turns them on.
Neither has a provider: no host contract offers a bounded model call, so both use the shared rules.

## Effect receipts

`@quirky/plugin-sdk/effect-receipts` is one rule for repeating a side effect: an agent
launch, a sent prompt, an alert. Like the check results it calls no host API, needs no
contract or grant, and stores nothing. Each engine keeps its own receipts. See the
[types](../../src/packages/plugin-sdk/effect-receipts.d.ts).

Save an `EffectIdentity` before you act. It names the effect (`kind`, `operationId`,
`hostId`, `workspaceId`, `taskId`), digests its input, and records who authorized it and
under which `policy`. Put IDs and digests in it, never tokens, prompts, commands or logs.
Hash `canonicalEffectInput(value)` for the input digest. It is
[canonical JSON](#canonical-json) that leaves out keys set to `undefined`. A folder workspace
has `observedRevision: null`.

`decideEffect({ stored, current, observed })` answers what to do:

| Stored receipt                                        | Decision                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| None                                                  | `execute`                                                            |
| Another kind, operation ID, target or input           | `conflict`                                                           |
| `succeeded` or `canceled`                             | `replay`                                                             |
| `failed`, meaning proven not to have started          | `execute`, or `replay` under `never`                                 |
| `prepared`, `executing` or `unknown`, not yet checked | `reconcile`: ask the owner of the effect, then call again            |
| the same, `observed: 'started'`                       | `replay`: record the success first                                   |
| the same, `observed: 'not-started'`                   | `execute`, or `hold` under `never`                                   |
| the same, `observed: 'unknown'` or `'unsupported'`    | `execute` only under `same-operation`, with the same ID, else `hold` |

When the stored and current policies differ, the stricter one wins, and an unknown policy is
`never`. A later attempt or a new lease doesn't make it a different effect.

`@quirky/plugin-sdk/effect-receipts-fixtures` exports `EFFECT_DECISION_FIXTURES`, data-only
cases with their expected decisions. Run them in each consumer. The host applies the rule to
job effects. It can't look an effect up, so an unresolved one stays `outcome_unknown`.

## Recovery state

`@quirky/plugin-sdk/recovery-state` is one answer to "why is this run waiting, and what is safe to
do?". The engine that owns the run builds it, and every surface shows the same one. See the
[types](../../src/packages/plugin-sdk/recovery-state.d.ts).

- `describeRecoveryState(draft)` adds the English text and keeps the result within
  `RECOVERY_LIMITS`. `omitted` counts the items it left out.
- `judgeRecoveryAction(state, { itemId, version, action })` refuses an action read from an item that
  has since changed or gone. Judge again right before the effect, with nothing awaited between.
- `recoveryItemsFromChildren(view)` turns a [child tree](#child-work) into items.
- `cause` is an open set. An engine with causes of its own sends their English as `text`. Pipelines
  and Adaptive loops both answer with this state.

Task progress, files and the conversation are separate answers, because each can be lost alone. A
value nobody could read is `unknown`, and one the engine doesn't keep is `not-tracked`. Neither is
zero. Items carry references only: never put a prompt, an answer, a command or a diagnostic in one.

`@quirky/plugin-sdk/recovery-state-fixtures` exports states and `RECOVERY_JUDGEMENT_FIXTURES`.

## Child work

`@quirky/plugin-sdk/child-tasks` is one rule for a run that starts other work: when the run is
finished, what a cancel reaches, who may spend, and when a workspace is free again. It is a pure
fold over a plain JSON tree, calls no host API and needs no contract. See the
[types](../../src/packages/plugin-sdk/child-tasks.d.ts). An engine with its own store applies
`foldChildTasks(tree, event)` in its own transaction.

With `sessions.children@1` the host keeps the tree for you and reports on the sessions itself:

- `ctx.sessionChildren.record({ projectKey, rootId, event })` saves one step and returns
  `{ outcome, children }`. A repeated event answers `replayed: true` and changes nothing.
- `ctx.sessionChildren.read({ projectKey, rootId })` looks at the sessions again and returns the
  current view.

The host takes these calls only from a plugin that lists the contract in `requires`, and an older
host refuses that plugin version. Without it, nothing about your sessions or leases changes.

### Order of calls

1. `open` the run with a `policy` and, if children share money or slots, an `allowance`. Its limits
   and deadline can't change later.
2. `attach` each child with the operation ID its launch will use. This reserves its budget, its
   worker slot and, for a writer, its workspace.
3. `dispatch` it, then call `sessions.launch` with that operation ID, workspace and lease. The host
   refuses the launch of an attempt that was not dispatched, was cancelled, or names other work.
4. Send `end` with the result you accepted and `usage` with the session's running total.
5. `cancel` what is left. The host stops sessions, children before their parents. Send it again
   until `pendingStops` is empty.
6. `close` once `completion.status` is `complete` and every child but an observer has stopped.

After a restart, send `resume` with a higher `generation`. Older generations can no longer act.
To retry a child, attach `attempt + 1` with a new operation ID once the last attempt has a `proof`.

### Three independent choices

| `relation`         | When true                                                          |
| ------------------ | ------------------------------------------------------------------ |
| `blocksCompletion` | The run isn't complete until this child has a known result         |
| `cancelWithParent` | A cancel of the parent reaches it                                  |
| `sharesBudget`     | It needs a reservation from the run's allowance, as its parents do |

They can't change after `attach`. A child with neither of the first two is a detached observer. It
can't spend from the allowance, write, start children or cancel anything, and no cancel reaches it.
Any other child can cancel only work beneath itself.

`providerChildRelation(kind)` maps the work a provider starts inside a session. A `monitor` doesn't
hold the session open; everything else does, including a kind this version doesn't know. Its cost is
already in the session's total, so don't reserve it again.

### When a run is complete

| `policy`        | The result is known when                                      |
| --------------- | ------------------------------------------------------------- |
| `all-settled`   | Every required child has ended. The worst outcome wins.       |
| `fail-fast`     | A required child fails or is cancelled, or all have succeeded |
| `first-settled` | One required child has ended, whatever its outcome            |

After a first result the run is `settling`: it accepts no new children and still owns the others. It
has to stop those it may cancel and wait for the rest.

`blockers` says what is missing. A child that waits for permission, whose own build still runs,
whose host can't be reached, or that exited without a result keeps the run open. So does one that is
seen working or waiting after you sent its `end`: cancel it if you don't need the rest. `unverifiable`
is never read as finished. `result: 'none'` means that nothing was required, which isn't a success.

`proof` says that an attempt can't write any more: `exited` or `not-sent`. A result is not proof, so
`heldWorkspaces` can still list a finished child. Only the host can say that a session exited.
While a plugin with this contract is on, the host also refuses to release or hand over an
[execution lease](#generic-workspaces-sessions-execution-leases-and-owner-approvals) on a workspace
where a child of any plugin may still write. While any lease holds a workspace, a writer that names no
lease can't `attach` there and gets `workspace-busy`.

### Budget

Money and slots follow the [shared budget reservations](#shared-budget-reservations). The tree keeps
that state in `tree.budget`, with one operation for each attempt that shares the budget, and the
fold sends the events itself. `attach` reserves, `dispatch` dispatches, and a proof releases or
finishes. Never change `tree.budget` yourself.

- **Not everything is taken yet.** An allowance has cost and concurrency limits and a deadline. It
  has no parent, hard cap, final-check reserve or limit on active time, iterations or resets. A
  reservation has `pool: 'work'`. The rest is refused, not ignored. If the run itself spends from
  another allowance, reserve it there as one `nested-run`.
- **Only a proof ends a hold.** An attempt keeps its slot until it is proven to have stopped, and its
  bound until then and until its usage is final. `resume` frees neither.
- **Seen work counts, whatever was recorded.** An attempt that was never dispatched, or that you
  reported as `not-sent`, holds its bound and slot again when its session is seen. That can go past a
  limit, so nothing new is admitted until there is room.
- **A session counts as new** until `bind` gives its `baselineMicros`. Usage that you read earlier is
  then counted from that baseline. With a `null` baseline only the rise after the first reading is
  charged, and the attempt keeps its bound.

A child is `settled` in the view once its cost is final, because children don't measure active time.
A tree or budget of another version is refused as `unsupported-version` and has no view.

`@quirky/plugin-sdk/child-tasks-fixtures` exports `CHILD_TASK_FIXTURES`: events with their expected
outcomes and view. Run them in each consumer. The view holds IDs, states, times and amounts, never
prompts, titles or commands.

## Shared objective comparison

`@quirky/plugin-sdk/objective-comparison` compares results measured the same way and says which
ones nothing beats, which are excluded and why. Like the check results, it is pure, calls no host
API and needs no contract, grant or minimum host. It stores and approves nothing. See the
[types](../../src/packages/plugin-sdk/objective-comparison.d.ts).

Fix an `ObjectiveComparison` before you score anything. It holds the `basis` every candidate must
match exactly (such as dataset, partition or environment), the mandatory constraint IDs, and up to
16 metrics. Each metric has a unit, a direction, a `tolerance` that still counts as a tie, and an
optional `limit`. `compareCandidates(comparison, candidates)` takes up to 200 candidates and returns
one row for each, in the same order. The first standing that fits applies:

| Standing         | When                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `unreadable`     | The candidate is malformed, has another version or shares its ID                             |
| `withdrawn`      | It was revoked or superseded                                                                 |
| `not-comparable` | A basis value differs or is unrecorded (`null`)                                              |
| `infeasible`     | A mandatory constraint or a limit failed                                                     |
| `inconclusive`   | A constraint, limit or metric is unknown. `selectable` says whether a user may still pick it |
| `dominated`      | Another candidate is no worse on every metric and better on at least one                     |
| `frontier`       | Nothing beats it                                                                             |

- IDs, units, basis values and reasons are tokens: letters, digits, `:`, `.`, `_` and `-`, up to 128
  characters. A unit such as `%` or `ms/op` makes the comparison unreadable.
- Each row's `reasons` are `{ code, subject }`, such as `constraint_failed` and the constraint's ID.
  The types list every code. `subject` is `null` when the reason is about the whole candidate.
- A `value` of `null` is unknown, never zero. Record a partial cost as
  `{ low: cost, high: null }`: it can lose on cost and can't win on it.
- Without `uncertainty`, a value is compared as an exact point. If you repeated a measurement and
  don't know its spread, record `{ low: null, high: null }`. Otherwise noise can exclude a candidate.
- A difference counts only when it holds at both ends of the recorded ranges and is larger than the
  tolerance. A tolerance never softens a limit.
- `samples` is recorded, not judged. If you need a minimum, add a constraint for it.
- With three or more metrics, tolerances can make candidates beat each other in a circle. The whole
  circle stays on the frontier with the reason `tolerance_cycle`.
- When the list or the comparison is unreadable, `status` is `unreadable` and there are no rows. If
  you have more than 200 candidates, choose which to send and show how many you left out.

`selectCandidate(comparison, candidates, policy)` picks one only when something authorizes it: the
user's own choice that is still valid, a sole or equivalent survivor, or, with `mode: 'order'`, the
metric order. The next metric counts only when the remaining candidates tie on this one. Everything
else returns `ask` with the open options. That includes a choice that would rest on an unmeasured
value, and a user's choice that no longer qualifies. It doesn't wait for a candidate whose constraint
or limit is still unknown. If yours may still finish its checks, hold the selection. Being on the frontier or selected is not an
approval.

`comparisonBasisKey(basis)` groups candidates that may be compared. It is `null` when a basis value is
unrecorded. `@quirky/plugin-sdk/objective-comparison-fixtures` exports data-only comparison and
selection cases. Run them in each consumer. The Evaluations plugin
checks its experiment plans and verdicts with this comparison, but nothing in the app starts one yet.

### Attempts that ran side by side

`@quirky/plugin-sdk/parallel-attempt-fixtures` holds the rules for several workers on one goal as data.
Each engine keeps its own code and runs these cases against it.

- `PARALLEL_ATTEMPT_FIXTURES`: what the attempts came to. Equal files count once, and the lowest lane is
  the original. Files that arrive after their wave closed, or from work nobody saw end, never join, but
  what they cost still counts. No check changes a frozen set. A later wave builds only on a verified
  result. At most one eligible result is ever applied.
- `MATCHED_RUN_FIXTURES`: whether parallel or one-at-a-time work did better. The answer is
  `inconclusive` unless both had the same start, objective, machine, workers and shares, and known costs
  within a tenth of each other. One pair is one observation, so don't derive a default from it.

The loop rules that run them are `src/shared/fork-loops/loop-race-results.ts` and
`loop-race-comparison.ts`.

## Shared budget reservations

`@quirky/plugin-sdk/budget-reservations` holds the rules for spending against a cap: reserve first,
send, then charge what was measured. Like the check results, it is pure, calls no host API and needs
no contract, grant or minimum host. Each owner stores its own state. See the
[types](../../src/packages/plugin-sdk/budget-reservations.d.ts).

`foldBudget(state, event)` returns `{ state, outcome }`. Start from `emptyBudget()`, which is plain
JSON. Load the state, fold one event and store the result in one write transaction, such as
`BEGIN IMMEDIATE`. Only that keeps two requests from both winning the last allowance.

| Step                                            | Event                                                         |
| ----------------------------------------------- | ------------------------------------------------------------- |
| Create an allowance, optionally inside another  | `open`. Opening it again never resets it.                     |
| Ask before starting work                        | `reserve`, with a stable `opId` and an upper bound            |
| Just before sending                             | `dispatch`. Send only when the answer is `ok`.                |
| As soon as the usage source is known            | `bind`, with the source's total before this work, or `null`   |
| Usage was read                                  | `observe`, with the source's running total                    |
| Work ended, was stopped or was lost             | `finish`, with `null` active time when nobody measured it     |
| Work never started                              | `release`. After `dispatch`, it needs `proof: 'not-sent'`.    |
| The owner restarted                             | `recover`, then `observe` and `finish` what was still running |
| A limit changed, or a user accepted a lost cost | `grant`, with who did it in `via`                             |
| No more work                                    | `close`. Late usage is still charged.                         |

Amounts are whole millionths of a dollar and milliseconds. Every event can be delivered twice, but a
repeated `dispatch` answers `not-reserved`, so nothing is sent twice.

- **Unknown is never zero.** Sent work counts for its bound until its cost and time are both known.
  Without a bound, nothing else is admitted under that cap (`usage-unmeasured`). An estimate of 0
  counts as no bound. `spentMicros` is `null` when nothing was measured or entered, and
  `remainingIsUpperBound` is true while any cost is unknown or partial.
- **A release isn't final.** If a session turns up afterwards, `bind` it: the work holds its bound again
  until its cost is known.
- **Only the rise is charged.** Usage is a running total for each source, so repeats and reordered
  readings add nothing. Pass `opId` to `observe` when a source serves several operations. Without
  it, a reading can't show that work was free or end work that is still running. `bind` also takes
  a source found after the work ended.
- **Final checks have a reserve.** Only `pool: 'final'` can use `finalReserve`. `round` names the
  sent work it checks. If work overshoots a soft cap, its final checks still run, and together they
  go past the cap by at most the reserve. Parallel workers share that one reserve, so size it for
  all of them.
- **A dimension in `strict` is a hard cap.** Each request needs an `enforced` bound, and nothing may
  go past it. A `final` reading of complete quality frees the rest of the bound, so send one only
  when the source can't grow. A cap that isn't `strict` is soft: it stops new work, but running work
  can overshoot.
- **`dispatch` checks everything again.** The deadline, the caps and known spending may have changed
  since the hold. When it's refused, release the hold.
- **Every level must agree.** An operation is counted once in its allowance and once in each
  ancestor. Don't also reserve one for the nested allowance itself.
- **Limits change only by grant,** up or down. `from` must be the current value, otherwise the
  answer is `grant-conflict`. `null` is no limit.
- **Accepted usage** (`accept-unmeasured`) stands in for a missing measurement until a complete one
  replaces it. A hard cap needs an amount at least as large as the bound.

`summarizeBudget(state, allowanceId)` returns what was spent, held and left. The state carries
`version: 1`; any other version is refused as `unsupported-version` and has no summary.
`isCompleteQuality(quality)` says whether a cost is all of it: `reported` and `estimated` are.
`@quirky/plugin-sdk/budget-reservations-fixtures` exports `BUDGET_FIXTURES`, data-only event
sequences with their expected outcomes. Run them in each owner, through its own storage. An
adaptive loop stores its budget in a ledger on the host and enforces it before each attempt
([recovery guarantees](../reference/recovery-guarantees.md)). The rules that say whether an attempt is
worth funding are in `src/shared/fork-loops/loop-budget-allocation.ts`. A Standard loop has no ledger.

Mercury keeps its own reservations and ledger, in `src/main/mercury/mercury-spend-reservation.ts` and
`mercury-spend-ledger.ts`. They stay the only record of spend on Mercury profiles. An owner that uses
this contract must not record that spend a second time.

## Canonical JSON

`@quirky/plugin-sdk/canonical-json` exports `canonicalJson(value)`. It writes JSON with sorted keys, so
equal values give the same text and the same digest. It throws `canonical_json_unsupported_value` on
anything JSON would drop or change, such as `undefined`, `NaN` or a `Date`. Like the check results, it
is bundled into your plugin and needs no contract, grant or minimum host.

## Agent trajectories

`@quirky/plugin-sdk/trajectory` is a portable event contract for what an agent run did: launches,
model usage, tool calls, child work, edits, checks, compactions, interventions and settlements. It
calls no host API and is bundled into your plugin, so it needs no contract, grant or minimum host.
It collects and stores nothing itself. Quirky's host can make these events from
[Pi-Bolt chats](#capture-from-pi-bolt). It stores them, and events from its other agent sessions, only
once a person turns on [Observe](../reference/trace-observation.md) for the project and agent. See the [types](../../src/packages/plugin-sdk/trajectory.d.ts).

### Events

Every event is flat, with a `type` (and a `phase` for `tool`, `child` and `task`) and these fields:

| Field                | Meaning                                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | Names one fact. The same on every delivery, and unique within a project and host.                                                   |
| `revision`           | Rises when the producer refines that fact, as streaming does. A retry is a new call or inference that sets `retryOf`.               |
| `source`             | Who sent it, and its `sequence` within an `epoch`. Count from 1 with no holes, or report it as unknown.                             |
| `observedAt`         | UTC time on the execution host. It never orders events.                                                                             |
| `scope`              | Project, host, objective revision, session, run, attempt, conversation branch and turn                                              |
| `span`, `parentSpan` | The work and what caused it, unique within the attempt. Parallel calls share a parent. A call's start and end share a span.         |
| `provenance`         | The producer, its version, and whether it `observed`, `imported` or `inferred` the event                                            |
| `snapshot`           | Reference to the workspace snapshot, or `null` when there is none. It can name a Git snapshot or a folder manifest.                 |
| `coverage`           | `complete`, `partial` or `unknown`, with reason codes for what is missing                                                           |
| `context`            | Optional, on `usage` and an ended `tool`. What stood in the request, or what a read gave. See [context](#context).                  |
| `recovery`           | Optional. Operation identity, task owner, checkpoint, signal, interruption, reconciliation and replay, with a `version` of its own. |

A value nobody reported is `{ unknown: '<reason>' }`. `null` means there is none. Never write zero
for a count you don't have. An inferred event can't claim a known outcome or interrupted effect, so don't report a call as
finished because it left a live view. Report `unavailable` or an unknown outcome instead.

A resume keeps its attempt and may have a new session. A fork, reset, retry or child is a new attempt
whose `launch` names its parent in `origin`.

Identifiers are at most 128 characters with no spaces or slashes. When yours is a path or longer,
send a project-local fingerprint. Extra fields make the event unreadable, so prompts, commands and
output have no place to go. The validator can't tell whether an identifier is itself secret. Redact
before you create the event. `isTrajectoryIdentifier(value)` applies the same rule elsewhere.

What an application did in a test run isn't an agent trajectory. The
[Code Intelligence plugin](../../plugins/code-intelligence/README.md#recorded-spans) imports application
spans under an approval, a retention and a store of their own. It shares the identifier rule, the explicit
unknowns, the coverage shape and the receipt names of this contract, and no data.

### Reading and versions

`readTrajectoryEvent(value)` validates wire data as received and never throws:

- `read` has the event. A `recovery` block of a newer version is replaced with
  `{ unknown: 'unsupported_recovery_version' }` and the rest is kept.
  A `context` block is treated the same, as `unsupported_context_version`.
- `skipped` is an event of another version. Skip it, count it and go on. `id`, `source`, `scope.project`
  and `scope.host` keep their place in every version, so `position` can still name it.
- `rejected` is a malformed event.

A new field, type or enum value needs a new event version, except in the two optional blocks, which have
versions of their own. Readers from before `context` refuse an event that has one, so send it only to a
peer that agrees to a `contextVersion`. Each event carries its own version, so a
producer can keep sending version 1 for everything version 1 can say.

`negotiateTrajectory(offer, need)` returns the highest shared versions and the event types both sides
know. `unreported` lists the types you wanted that the other side never sends: their absence is
unknown. A peer that sends no capabilities agrees to nothing.

### Context

`context` has a `version` and no text. On a `usage` event, `request` says what was sent:

| Field      | Meaning                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `segments` | `tools`, `system`, `pins`, `compaction` and `conversation`, each at most once, with a `fingerprint` and its `characters`     |
| `loose`    | On `tools` and `system`: a fingerprint that stays the same when only the order of the tools, or only a date or time, changed |
| `messages` | How many messages the conversation has                                                                                       |
| `shared`   | How many messages and characters from its start are the same as in the request whose conversation is `with`                  |
| `evicted`  | Outputs that this request is the first to shorten or leave out                                                               |

On an ended `tool` event, `result` says what a `read` or `recall` put into the context: its `output`,
the `source` (file and lines), the `revision` of the content and its `characters`. `output` is the same
name that `evicted` uses.

### Consumers and history

A `TrajectoryConsumer` takes up to 256 values per `accept` and returns one receipt for each:

| Receipt      | When                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------- |
| `accepted`   | A new event                                                                                                         |
| `revised`    | A higher revision replaced the one held                                                                             |
| `duplicate`  | The same ID, revision and content. A different source position, time or provenance doesn't matter.                  |
| `superseded` | A lower revision than the one held                                                                                  |
| `skipped`    | Another event version                                                                                               |
| `rejected`   | `malformed_event`, or `revision_conflict` when one revision arrives with two contents. The first is kept.           |
| `dropped`    | `batch_limit`: send it again in another batch. `capacity`: the consumer is full and still takes revisions it holds. |

`trajectoryFact(event)` returns the content that `duplicate` compares, as text.

`coverage()` counts what was not kept and lists missing sequences. A lost tail doesn't show there.

A `TrajectoryHistoryReader` is optional. Without one, everything before you subscribed is unknown.
`read` returns events in the order they were last revised, so a late correction is read again after
your cursor. The cursor is always usable to continue, also at the end. On `reset`, read again from
`null`.

A `TrajectoryStore` has both and `purge({ project, host, run })`. A `null` run forgets everything held
for that project on that host. Cursors stay usable after a purge.

`createMemoryTrajectory()` is a store in memory, for tests and short-lived views. A Quirky host can also
connect a [local TrajectDB](../reference/trajectory-store.md) that keeps the same contract. Plugins
can't reach it.

### The causal graph

`projectTrajectory(events)` groups events into attempts and nodes. It is sorted by identity, so the
same events give the same graph in any delivery order.

- Each call, inference and child has one node, and each call and child has one outcome. A call
  without an ending is `{ unknown: 'missing_close' }`, also after its turn settled. Two different endings are
  `conflicting_outcomes`, unless just one names the other in `recovery.reconciliation.supersedes`.
- `gaps` lists what the events leave open. An empty list doesn't prove that the trace is whole.
- `replays` are recorded results that were handed back. They never replace the original's parent,
  outcome or charge. A usage event whose `charge` is `replayed` is one even without readable recovery
  fields. A replay whose original isn't held leaves the gap `missing_original`. Count an inference as billed only when its `charge` is `new`.
  A usage event is one request. Never send a session's running total as one, or its cost is counted
  again each time it grows. Report that cost as unknown.
- `operations` has one entry per `recovery.operation`, with the calls that executed it and its
  replays. Count one effect per entry.
- `signals` lists distinct signal IDs, so a repeated wake counts once.

Recovery fields are evidence. They don't say whether an interrupted operation may run again. Its
owner decides that.

`@quirky/plugin-sdk/trajectory-fingerprint` makes the project-local fingerprints: `trajectoryFingerprint`
for an identifier, `trajectoryCallDigest` for a provider's call ID, `trajectoryInputFingerprint` for a
tool's input, `trajectoryFileFingerprint` for a file and `trajectoryKeyDigest` to say which key was
used. Each takes the project's secret key and needs Node. `textDigest` has no key: put its result
through `trajectoryFingerprint` before you send it.

`@quirky/plugin-sdk/trajectory-fixtures` exports `TRAJECTORY_SCENARIOS` and `TRAJECTORY_READ_CASES`,
synthetic data-only cases with their expected receipts, graphs and reads. Run them in each adapter.

### Capture from Pi-Bolt

The `trajectory` module of the [Pi-Bolt extension](#agent-extensions) observes tool calls, model
requests, children, edits, compactions, retries and settlements. It sends Quirky identifiers, counts,
fixed error classes and keyed fingerprints. Prompts, arguments, output, paths and error text stay in Pi.

**Quirky collects nothing until a person turns on [Observe](../reference/trace-observation.md)** with
`quirky observe enable --project <project>`. Until then the module reads no event and sends only the
question whether it may, and the chat's status strip says that Quirky isn't collecting. Observe answers
through the gate in `src/main/trajectory-capture/trace-collection-gate.ts`, with a grant for a host,
workspace, chat and agent:

- `scope`, the opaque handles for the project, host and chat
- `fingerprintKey`, a secret for this collection, replaced when it closes
- `accept`, which takes events and returns their receipts, or `null` once collection has ended
- `recordToolDetails`, for a consumer that wants each call's error class and input fingerprint. Version 1
  events have no field for them, and Observe doesn't keep them.

A person can also let Observe [copy the events to TrajectDB](../reference/trace-observation.md#export-to-trajectdb),
with a trace for each attempt and a span for each call. That runs after a delivery is kept, so a hook never
waits for it.

The host asks for the grant again for every delivery. Without one it drops the delivery, and the module
forgets everything unsent. It keeps only the identities of calls and children that are still open, so
their endings count once if collection starts again under the same key. A running chat learns of a new
grant when it next starts a run without one, or connects again.

Each delivery says which key its facts were made with. The host refuses any but the current one, so a
running chat learns of a replaced key from its next delivery. It then drops what it holds, asks for the
new key and starts a trace of its own under it.

| Case                         | What the trace shows                                                                                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delivery                     | Batches of up to 32, sent again unchanged until the host answers. IDs stay the same.                                                                        |
| A slow or missing consumer   | Pi never waits. The module holds up to 512 facts, then drops the oldest. Each leaves a hole in `sequence`, and the status strip shows how many.             |
| A call whose ending got lost | The chat's stored result, from the source `quirky-host`. The harness's own ending replaces it.                                                              |
| Pi's process ends            | Open calls and children end as `interruption`, unless the chat stored a result. An open turn is settled as the chat stored it.                              |
| Collection paused in a turn  | The turn's settlement is partial, with `capture_started_late`. Calls and children open at the pause keep their identity.                                    |
| An `Agent` call              | A child starts once the call reports progress or has run. A refused call has none.                                                                          |
| An edit                      | One for each finished call of Pi's own `edit` or `write`. `write` doesn't say whether the file was new. What commands or other tools change isn't reported. |
| A repeated call              | `retryOf` names a failed call with the same tool and input in the same turn, if no other call ran beside or after it. Else unknown until one succeeds.      |
| A resumed or forked chat     | A resume keeps its attempt, which is the Pi session. A fork is a new attempt that names its parent.                                                         |
| What stood in a request      | The [context](#context) block, on the finished usage only and only if Quirky's host says it can take it. An older host gets the events without it.          |
| What Pi doesn't report       | An unknown, listed for each tested build in `config/scripts/pi-bolt-probe/trajectory-gaps`                                                                  |

`src/main/trajectory-capture/` knows no agent. An adapter for another one sends it the same facts.

## Ownership lookup

`@quirky/plugin-sdk/ownership` answers which existing implementation owns a behavior that a plan or
diff would change. It's a pure function over a static map, so it needs no contract, grant kind or
minimum host. It reads no files, stores nothing and approves nothing. See the
[types](../../src/packages/plugin-sdk/ownership.d.ts) and the
[pilot](../reference/ownership-lookup.md), which covers the map, the review command and the results.

`lookupOwnership(query, { map, grant, snapshot })` takes:

| Argument   | Who supplies it | Meaning                                                                                                    |
| ---------- | --------------- | ---------------------------------------------------------------------------------------------------------- |
| `query`    | Any caller      | Project, member, baseline `input`, and changes with a behavior name, exact paths, contracts or a new claim |
| `map`      | Owning host     | The map bound to that project and member, or `null` to turn the lookup off                                 |
| `grant`    | Owning host     | The caller's access now, or `null`                                                                         |
| `snapshot` | Owning host     | SHA-256 of each `ownershipEvidencePaths(map)` file, read at the same `input`                               |

Never take the last three from the caller. `input` is the same value
[check results](#shared-check-results) use, so a folder uses a manifest digest. Expand globs before
you ask, and list both sides of a rename.

| Answer        | When                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `denied`      | The grant is missing or doesn't cover the project and member. It says nothing else.                         |
| `unavailable` | No map for this member, an unreadable or changed baseline, or a query this version can't read               |
| `answered`    | One entry per change, the matched mechanisms with their freshness, and the `basis` a recorded review covers |

Each change is `mapped`, `stale`, `ambiguous`, `unmapped` or `new`. Each match has a relation:

| Relation     | Meaning                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------- |
| `writer`     | It edits the existing implementation                                                               |
| `consumer`   | It names the published operation, or stays in files already listed as readers                      |
| `competing`  | It names the behavior but does neither, so it would be a second writer                             |
| `sanctioned` | A recorded exception covers its files at this mechanism revision                                   |
| `unverified` | The mapping is stale, the name is ambiguous, the contract version differs or the plan has no files |

A `writer` or `consumer` match with the reason `unlisted_paths` names the behavior and also has files
that neither the map nor an exception lists. Read those files for a second implementation.

Only `answered` with no `stale` or `ambiguous` change and no `unverified` match can support a
review. `unmapped` is unknown, not clear. Relations repeat what the plan declares: naming the
operation doesn't prove that the code calls it, so check the diff. Ownership says nothing about who
does the task or who may merge.

To keep a review, store `basis` with it, and ask again before relying on it. Any difference in the
map revision, input or grant means it no longer applies. Mechanism IDs don't change on a reconnect.

`@quirky/plugin-sdk/ownership-fixtures` exports `OWNERSHIP_FIXTURES`, data-only cases with their
expected answers. Run them in each consumer. Without a consumer, planning and delivery work as before.
