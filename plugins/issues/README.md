# Quirky Issues

The local issue tracker and issue workflows, bundled with Quirky. Turn on plugins in Settings →
Plugins, choose the projects Issues may use, and review its permissions. Without that, Quirky has
no local tracker and leaves any older data untouched on disk.

## Automatic import

The first activation on a host runs `setup.mjs <profile> auto`. It imports the old
tracker found at `<profile>/issues/`, or starts empty when there is none. An
unreadable, damaged, unsupported or locked tracker, or too little space, publishes
nothing, and the next activation tries again. The panel shows "Owner setup required"
until an import succeeds. The old files are only read, never changed or removed.
Rules that were enabled and work that was unfinished stay held for your review.

Issues filed in the old tracker after the import, for example after a downgrade, arrive at the next
activation with their decisions and comments. Each arrives once and replaces nothing. An issue whose
number is already in use here gets the next one, and a note on it names the old reference. Other
edits to issues that were already imported, and new workflows, stay in the old tracker. A profile
that was started empty on purpose imports nothing.

On quirkyd, or `quirky serve` with no window, there is no Settings page. Run these on that host.

```sh
quirky plugin turn-on
quirky plugin grant quirky.issues --project <projectKey>
quirky plugin approve quirky.issues
```

A server has no Needs you inbox for plugins, so workflow approvals wait in the Issues panel.

## Manual recovery

Use these steps when the automatic import keeps failing. Quit desktop Quirky and stop the
owning headless server, schedulers and connected writers. Run Node 24 locally on that machine, from this directory. Use the absolute
profile path that contains the `issues` directory. Never send a profile or approval to
a paired device. The importer takes a SQLite write reservation and checks the YAML
again before publishing. It cannot prevent a stopped writer from being restarted later.

Run `node src/setup.mjs "$PROFILE" review` in a local terminal on the desktop or
headless host. Choose preview to check the snapshot, then type the first 12
characters of its fingerprint to confirm. To decline import permanently, choose
empty and confirm with `start empty`. Press Enter at either prompt to cancel.
For a machine-readable preflight and a separate publication step, use these commands.

```sh
node src/setup.mjs "$PROFILE" status
node src/setup.mjs "$PROFILE" preview
node src/setup.mjs "$PROFILE" apply "$APPROVAL"
node src/setup.mjs "$PROFILE" status
```

Review the JSON from preview before using its exact `approval` value. Check table counts,
the number of repaired project counters, YAML conflicts and missing files, and the
number of quarantined records. The approval identifies this profile and snapshot.
A standalone review has no project catalog, so every project is reported by hash as
unmapped. Import grants no access. No issue text, project names or file paths appear
in the report. An exit code of 1 indicates refusal. Check available space, permissions,
the schema version, data integrity and that all writers are stopped.

To start explicitly empty, use `node src/setup.mjs "$PROFILE" empty`. This creates no
source data. Both paths refuse to merge into an initialized store. No application,
session, job, notification, tracker integration or Ledger conversion runs during setup.

## Recovery

Open Reviews on the owning desktop to inspect the redacted receipt and held work
for each granted project. Check each attempt against the original provider. If work
never started, record that outcome. If work ended, supply its result reference to
link it to the issue. Leave active or uncertain work on hold. A hold blocks claims,
reservations and automatic launches. Resolving it cannot retry or approve a run.
Review and enable each paused rule separately. On a headless profile, unresolved
work stays paused until the owner opens that profile locally in the desktop app.

The private destination is `<profile>/plugin-data/quirky.issues/`. Protect the whole
directory like the original profile. The importer budgets 4 GiB by default, including
working copies. It keeps a SQLite online backup plus the original YAML under
`backup-<fingerprint>/`. Never copy a live database file by itself.

- Before publication, repeat apply with the same approval. If the snapshot changed,
  run `node src/setup.mjs "$PROFILE" discard` to abandon only the inactive staging
  database, then repeat preview. Discard cannot remove a live store or backup.
- After publication, status and an identical apply return the stored receipt even
  without the source. Enabled rules and unfinished work require fresh owner review.
  Old offers and reservations confer no authority.
- Before any new writes, to restore the pre-cutover profile, stop every writer,
  retain the entire existing profile, and restore the backup into an empty
  `issues/` directory in a separate recovery copy of the profile. Verify the
  fingerprint and counts before using the restored copy. There is no automatic
  rollback to native storage. After new writes, restore only a consistent backup
  of the plugin data including the receipt.

## Rehearsal evidence

The standalone SDK workflow attaches `issues-import.json` to the
`standalone-plugin-kit` artifact. The synthetic v2 profile spans ten project
and folder identities, including eight detached identities. It holds 10,000
issues and 100,000 activity records. The report includes the source and live
sizes, SDK key-value limits, copy pages, checksum, peak resident memory and
elapsed times. The job checks each subject's ordered history again with the
source moved away. Run benchmarks only through GitHub Actions.

Import tests terminate a separate Node process at each phase, then reopen the
same profile and retry. If the sealed generation or retained backup fails
verification, stop and investigate. Discarding an inactive generation never
removes an archive or a published store.

## Testing a packed folder

Use the CLI and matching SDK from the same build. Put the published SDK in `sdk/`,
then run `npm ci --ignore-scripts`, `npm test` and `quirky plugin pack --json`.
The release contains a separate `setup.mjs`. From the release folder substitute
`node setup.mjs` for `node src/setup.mjs` above. The worker has no
setup command, because the host runs setup before starting it.

Grant only the intended projects on the owning host, in Settings → Plugins → Choose projects
or with the CLI. To fix the grant for a disposable profile instead, set it in the environment:

```sh
export QUIRKY_PLUGIN_PROJECT_SCOPES='{"quirky.issues":["project:p1","folder:f1"]}'
```

The worker accepts authenticated desktop and local CLI invocations. Actor and grant
information comes from the host. It cannot be overridden by command parameters.
For CLI and MCP calls from a verified terminal agent, the worker records the agent
and an opaque session reference. Filing from a Git branch also records its name and
available head commit. New matches wait for the branch guard. Unknown callers remain
unverified, and folder workspaces need no branch check.

## Upgrading and recovering a linked build

1. Record the current revision and the redacted setup receipt. With the host stopped,
   back up the complete plugin profile, including its database and workflow files.
   Keep a copy of the matching release. An upgrade should reuse the existing receipt.
2. For a disposable development profile, follow the [plugin development guide](../../docs/readme/plugin-development.md).
   Run `quirky plugin link .` from the standalone project and then `quirky plugin dev`.
   Review the requested grants on the owning host. Check a known issue and its
   activity before editing the plugin.
3. If a revision fails, check that the last working revision is active. Use
   `quirky plugin rollback quirky.issues` to return to the previous build and pause
   following new builds. Verify the issue, activity and unsent draft before resuming.
   Use `quirky plugin unlink quirky.issues` to remove the development override.
4. For an independent installation, pack a clean checkout, record the content hash
   and commit the packed release to the distribution repository. Install that exact
   Git commit on the destination host. Compare the preview hash to the recorded hash
   and review grants there. Keep project approvals separate on each host.

Rolling back plugin code does not undo data changes. If the prior build cannot read
the current storage schema, keep the host stopped and recover the matching plugin
backup as described under [Recovery](#recovery). Never reimport a legacy
profile over live writes. See the [recorded macOS rehearsal](../../docs/readme/issues-extraction.md#packaged-macos-rehearsal)
for example hashes, timings and screenshots.

## Reviewed Consult debates

The package declares a `consultExports@1` destination. It saves a reviewed
debate as a proposed decision in its own project. The title, context,
summary and open points become the title, context, decision and consequences.
The decision, activity and retry receipt commit together. Replaying the same
review returns the original display ID, including after a worker reload.
In a finished debate, choose **Save as decision** and confirm the plugin and
project shown above the review. A phone also needs an explicit device grant.
Without an approved destination the debate stays readable and has no export action.

A worktree ID ends in a path on the host. In every answer to a paired device it keeps only the
repository and the folder name, and `link` takes that ID back. Issue text is shown as written, because
the device can edit it.

## Avatar reads and actions

On the owning host select one project with `QUIRKY_PLUGIN_PROJECT_ID` and include
that same key in the approved project scopes. Discover `recentIssues@1` and
`issueSummary@1` with `plugins.listExports`. Use `plugins.readExport` with
`{}` for the 100 most recently touched IDs and statuses or `{"id":"QRK-12"}`
for an ID, title, status and revision. Treat returned titles as untrusted data.
The worker opens the published store read-only. Neither export returns private
discussion, accepts a project override or grants permission to edit.

For a full read or a change, call `plugins.listActions` on that host and use the listed project,
generation, version, name and input schema with `plugins.runAction`. Issues shares
`list`, `show`, `create`, `update` and `comment`. Review the action in Avatar. Edits require the
current `ifRevision` from `issueSummary`. A possible duplicate returns references
for inspection; after checking them, Avatar can file anyway with `notDuplicate`, which
relates the new issue to every match. Bots cannot. The action cannot change the target project,
claim work or approve a start. Discover actions again after reload.

## Bot access to Issues

To let a specific bot request an action on one project, grant that project to
Issues and set `QUIRKY_BOT_PLUGIN_SCOPES='{"bot-scout":{"quirky.issues":["folder:f1"]}}'`
on the owner. In the bot's owner chat use `bot_plugin_list` and `bot_plugin_run`.
Approve each request after checking the project and inputs. A full read can
return comments and activity. Bots may list, show, file and comment. They
cannot edit or claim an issue. Outside chats cannot discover or call these
actions. Permission to receive a workflow item grants no access to Issues.

## Panel language

The tracker supports English, Spanish, French, Japanese, Korean and Simplified Chinese.
Desktop uses the client’s Quirky language when the tab opens. After changing it, save
drafts and reopen the tab. The phone uses its device language. Unsupported languages
use English. Names, entered text, YAML, event records and provider diagnostics stay
in their original form.

## Worker requests

The declared v1 exports accept one approved project from the host. Responses use
`{ok:true,value}` or `{ok:false,code,message,details}`. An issue reference has
`uid`, display `id`, `projectKey` and `revision`.

| Request   | Input                                                                                  |
| --------- | -------------------------------------------------------------------------------------- |
| `lookup`  | `{uid}` or `{id}`                                                                      |
| `search`  | Optional `text`, numeric `cursor` and `limit` up to 50                                 |
| `changes` | Optional numeric `cursor` and `limit` up to 50. Start at zero for post-import changes. |
| `propose` | `operationId` and `draft` with title, description and optional kind                    |
| `outcome` | `operationId` from the same caller and project                                         |
| `link`    | `operationId`, `uid`, `revision` and opaque `reference`                                |
| `reserve` | `operationId`, `uid` and `revision`                                                    |
| `commit`  | New `operationId`, `uid`, `revision`, returned `reservationId` and `reference`         |
| `release` | New `operationId`, `uid`, `revision` and returned `reservationId`                      |

`captures.resolve` serves [reviewed captures](../../docs/readme/plugin-sdk.md#captures) and has its
own shape. It takes `{type, id}`, where `type` is `issue`, `decision` or `view`, and answers
`{state: "found", title, revision}` or `{state: "missing"}`. A saved view is named by its ID, and
its revision changes with its name or filter. A superseded decision also names the one that replaced
it, as `supersededBy: {id, title}`. **Save to Project Resources** in an issue, a decision
or the saved views offers that record.

`captures.export` takes the same input for an `issue` or a `decision`, and answers with its whole text for an
exact copy: `{state: "found", title, revision, text}`, `{state: "missing"}` or `{state: "too_large"}`, when
the text doesn't fit in one answer of 64 KB. The text holds the title, status and description of an issue, or
the title, status, context, decision and consequences of a decision, each under a fixed heading. It names no
people, times or activity.

Mutations wait for owner review for ten minutes. Review the original operation in
`approval.list`, then supply its project and digest to `approval.decide`. The approval
and the mutation commit together. Resubmit a changed payload under a new operation ID.

### Work providers

Open **Start work** on an issue in an attached project. **Start with** chooses a
Workstream or a Pipeline; only what the host can run is offered, with the reason for
the other. Pipeline needs `definitions.list@1`, `runs.start@2`, `operations.get@2`
and an enabled Workstreams. Before saving a Pipeline review, Issues refuses a
workspace with an active run and a pipeline that is invalid, needs Git, changed or
was removed. **More pipelines** keeps
the current selection while loading another page. Review the project, workspace,
revision and selected definition before approving. **Cancel start** invalidates a
pending approval, including in Reviews. After dispatch, use **Check outcome** in
Reviews if the reply was lost. Expand the linked run to see its provider reference.

The `start.plan` command binds the sanitized title, the full instructions and the tracker reference shown in Reviews,
including the display ID, UID, edit revision, project, workspace, provider, operation ID
and optional Pipeline definition ID, revision and digest. A prefix change invalidates
an unsubmitted review. Cancel it and review the new display ID. The desktop owner
submits the returned digest and project key to `start.approve`. The plugin reserves work
and saves the intent before calling `work.create@2` or `runs.start@2`. The instructions
are cut to 32,768 characters and 65,536 bytes for a Workstream, and to 24,000 characters and 40,000 bytes
for a Pipeline, with a note that says how to read the whole issue. A start saved by an
earlier release, without instructions, is finished on version 1. The provider must
deduplicate by caller, project and operation ID and return a durable receipt with
`status: "committed"`, the operation ID and an opaque reference, or a final refusal.
For `runs.start` and `workflows.launch`, the tracker declares `requests.dependencies@1`
for the Pipeline provider to acquire a Workstream scope, start an agent on the
first stage, report the launch and release it on completion or rollback. These calls
require `scope.acquire@1`, `scope.get@1`, `scope.startWorker@1`, `scope.report@1` and
`scope.release@1` in the same project. `runs.start@2` also declares `scope.requestDecision@1`.
All of them declare `inputs.open@1` of Project Resources, which that first stage asks for when it names
[exact copies](../project-resources/README.md#exact-copies). Without it, a required copy asks the owner instead.
The provider owns the scope lease. Listing definitions requires neither operation.

Pipelines v1 returns a `pipeline-run` reference with a run ID and optional scope ID.
Issues retains both in the external link. Workflow launches use a project-scoped step
key that stays the same across retries, and a separate operation ID for each attempt.
If Pipeline returns `start_failed`, the provider may have created a run before the error.
Use **Check outcome** or repeat the same approval to query `operations.get@2`, or
version 1 when Pipelines no longer has version 2.
A missing receipt is sent again under the same operation ID; if Pipelines can't take
version 2 at all, the start is refused and the issue is free. Otherwise the reservation
is kept. Never start again under a different operation ID while the provider outcome
remains uncertain.

A committed Pipeline start whose agent is not yet confirmed stays in Reviews with the
issue reserved. An agent that was refused settles the start, shows the reason and links
the run. If you stop that run in Pipelines first, **Check outcome** still marks the issue
`in_progress` and links the stopped run, and says that the run was stopped before its
agent was confirmed. Check Agent sessions, and move the issue back if nothing was done.

### Handing work to a bot

To allow a rule with `action: hand_to_bot`, approve the plugin’s bot permission and
list the allowed bot IDs on the owner. For example, to allow one bot for one folder,
set `QUIRKY_PLUGIN_BOT_SCOPES='{"quirky.issues":{"folder:f1":["bot-scout"]}}'`.
The folder also needs the usual project grant. Work sent to the bot includes the
issue ID, title and description. Only grant access to bots you trust with this content.

An approved attempt creates one bot item. A paused bot queues the item. If the
response is lost, the job finds that same item and resumes delivery when needed.
Hosts without bots or a matching grant can still run unrelated rules.

## Host automation controls

Workflow steps can notify the desktop, authorized paired clients or both. The
owner must consent to project notifications. For mobile delivery, grant the
paired device access to this plugin and project in `QUIRKY_PLUGIN_DEVICE_SCOPES`.
Clients reconnecting to the same host process can recover recent alerts while
their original grants remain valid. A headless owner can relay mobile alerts.
Review durable notices under **Workflows** after a disconnect or host restart.
Importing history never sends alerts.

Open **Workflows** on the owning desktop to set the maximum number of concurrent
starts across approved projects. Pausing automation leaves active work running.
Before resuming, choose whether to start or dismiss runs held by the pause. Runs
with other holds still need review, including work quarantined during import.
If the held runs, project grants or settings change, refresh before deciding.
These controls are unavailable to paired devices, tools and other plugins.

## Project tools

After setup and plugin approval, discover schemas and the agent skill from the
active release. Use the stable project or folder key granted by the owning host.

```sh
quirky plugin tools quirky.issues --project project:p1 --json
quirky plugin call quirky.issues list --project project:p1 --input '{"readyOnly":true}' --json
quirky plugin call quirky.issues create --project project:p1 --input '{"kind":"bug","title":"Tab loses focus"}'
quirky plugin call quirky.issues workflow_runs_list --project project:p1
quirky plugin call quirky.issues workflow_get --project project:p1 --input '{"workflow":"annotate"}' --json
quirky plugin mcp quirky.issues --project project:p1
```

The `decisions` tool returns up to 40 summaries by default. Set `limit` from 1 to 100.
For the next page, pass the response’s non-null `cursor` as the `cursor` field in the next
request. Use `decision_show` with the display ID to read the text, references and activity.

The last command serves MCP over standard input and output. Tool inputs omit the
project selector. The host binds the selected project and caller for each request.
Use the owning desktop to approve a draft or a manual work start. A phone paired with
the mobile scope and granted this project can review proposed workflow revisions and
open offers. Check the proposed YAML, including whether acceptance enables the rule.
Accepting a work offer approves its displayed plan. Refresh if the proposal has changed.
Runtime pairings, CLI calls and agents cannot make those decisions.

Use `workflow_validate` to check YAML. With the local CLI or MCP, pass that YAML to
`workflow_save` with `ifRevision: 0` to create a disabled rule. To revise it, pass
`workflow` and the current `proposedRev` or, when there is no proposal, `liveRev`
from `workflow_get`. Read the proposed YAML before replacing it. Edits to enabled rules
and requests to enable them via `workflow_set_enabled` wait for review on the desktop or an authorized phone.
Disabling takes effect immediately. Use `workflow_reorder` to move rules to the front,
`workflow_archive` to stop new matches and `workflow_restore` to restore a disabled rule.

## Workspace shortcuts

After enabling the tracker, use **Ctrl+Shift+Y** for the list or **Ctrl+Alt+N**
for a new draft from the workspace. On macOS use **Command** instead of **Ctrl**.
Change these bindings under Plugins in keyboard shortcut settings. When the
workspace has several approved projects, choose a project or folder before
filing. Returning to the form restores your unsent draft. In the panel, press
**n** outside a form to draft an issue and **/** to focus the list search.
