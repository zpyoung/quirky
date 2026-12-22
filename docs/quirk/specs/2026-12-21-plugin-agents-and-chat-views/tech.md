# Tech spec: plugin agents and chat views

Status: Reviewed 2026-12-21, ready to build.
Logic spec: [logic.md](logic.md). It wins on behavior. This file says where to work and what must hold.

Paths are relative to the repo root. `RC/` is `src/renderer/src/components/`. Line numbers were read on 2026-12-21 and drift, so find the symbol, not the line.

## Architecture

| Part                            | Where                                                                        | Justified by                                            |
| ------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| Declaration and approvals       | `src/shared/plugins/`, `src/main/plugins/`                                   | [Key decisions](logic.md#key-decisions-and-rationale)   |
| Runtime roster                  | `src/main/runtime/structured-agent-runtime-*.ts`                             | [Data flow](logic.md#data-flow)                         |
| Drivers                         | `src/main/pi/`, `src/main/acp/`                                              | [The agent declaration](logic.md#the-agent-declaration) |
| Agent data                      | `src/shared/agent-session-journal-*.ts`, `src/main/native-chat/`             | [Data flow](logic.md#data-flow)                         |
| Clients                         | `RC/`, `src/renderer/src/lib/`, `mobile/src/session/`, `src/cli/`            | [Behavior](logic.md#behavior-and-scenarios)             |
| View kit and loading            | `RC/chat-view-kit/` (new), `RC/chat-plugin/`, `src/main/plugin-views/` (new) | [The view kit](logic.md#the-view-kit)                   |
| SDK, starter and Pi-Bolt plugin | `src/packages/plugin-sdk/`, `plugins/pi-bolt/` (new)                         | [Scope](logic.md#scope-and-non-goals)                   |

`QuirkyRuntimeService` and `PluginService` run in the desktop main process and in headless `quirkyd` (`src/main/quirkyd/quirkyd-entry.ts`, `quirkyd-plugins.ts`). Everything on the host side must work in both, without importing `electron`.

## Shared shapes

These files are written first and don't change shape during the build. Units on both sides build against them.

### Agent ids

Justified by [SC-14](logic.md#behavior-and-scenarios). Ids must pass `isStructuredAgentId` (`src/shared/agent-session-provider-handle-encoding.ts:108`), which allows no dots, and stay within `AGENT_TYPE_MAX_LENGTH` (40, `src/shared/agent-status-field-normalization.ts:14`).

`CONTRACT:` `src/shared/plugins/plugin-agent-id.ts`

```ts
export function pluginAgentId(pluginKey: string, harnessId: string): string
export function isPluginAgentId(value: unknown): value is string
```

- Result: `<harnessId>-p<first 10 hex digits of sha256("<pluginKey>/<harnessId>")>`. It is deterministic on every host and at most 39 characters.
- `isPluginAgentId` tests the pattern below. No `TuiAgent` matches it, and a unit test proves that over the whole union.
- Two installed agents that hash to the same id: the second is refused with an error on its plugin row.
- The hash must run in the renderer, main, quirkyd and tests without `node:crypto`. Only main and quirkyd compute it; clients receive ids.

`REGEX:` harness id `^[a-z][a-z0-9-]{0,26}$`; plugin agent id `^[a-z][a-z0-9-]{0,26}-p[0-9a-f]{10}$`

### Manifest

Justified by [The agent declaration](logic.md#the-agent-declaration). `contributes.agents` is taken by instruction packs, so the new families are `agentHarnesses` and `chatViews`.

`SCHEMA:` `src/shared/plugins/plugin-agent-manifest.ts` (new), API 2 only

```
requires:      { agentHarness: 1 } and/or { chatView: 1 }
capabilities:  { kind: "agentHarness:run" }, { kind: "chatView:appCode" }
contributes.agentHarnesses[] (max 4)
  id       harness id pattern above
  title    string, 1..40, no control characters
  icon?    plugin-relative .svg or .png, at most 32 KiB
  driver   "pi-rpc" | "acp"
  command  bare name, or "./"-prefixed plugin-relative path
  args     string[] (max 32, each at most 1024 characters)
  version  { args: string[] (default ["--version"]), label: string (1..40), supported: string }
  install? string, at most 512, one line
contributes.chatViews[] (max 1)
  id       harness id pattern
  title    string, 1..40
  entry    plugin-relative .mjs
  style?   plugin-relative .css
  defaultFor  harness ids declared by the same plugin
```

- **`version.label`** is literal text. The version is the first semver after it in the first 4 KiB of output, so `Pi-Bolt` selects `1.5.0` in `Pi-Bolt 1.5.0, Pi 1.10.0, darwin-arm64, JIT off`. There is no plugin-supplied regular expression, because one could hang the host.
- A pre-release version counts only where a comparator names a pre-release of the same release, so `>=1.5.0 <2.0.0` refuses `2.0.0-beta.1`.
- `requires.chatView` accepts any positive whole number. A view for another kit version stays listed, so its approval can name both versions.
- **`version.supported`** is space-separated comparators on full versions, such as `>=1.5.0 <2.0.0`, all of which must hold. It has no `^`, `~`, `||` or `x`. A small closed form is deliberate, as with `engines`.
- **`command`** rejects absolute paths, `..`, and any other form with a slash.
- **`args`** for `pi-rpc` rejects every flag `buildPiRpcLaunch` rejects (`src/main/pi/rpc-launch.ts`), at parse time. The driver adds `--mode rpc`.
- A contribution without its contract and capability, or the reverse, is a manifest error naming the missing part.

Touch points: `PLUGIN_V2_CONTRACTS` (`plugin-manifest-fields.ts:161`), the API 2 allowlist (`plugin-manifest.ts:453-477`), `PLUGIN_CAPABILITY_KINDS` and descriptions (`plugin-capabilities.ts`), `validateApi2HostContracts` (`plugin-manifest-contribution-validation.ts:184`), the `requires` allowlist in `src/main/plugins/plugin-source-identity.ts:35-39`, and `declaredArtifactPaths` (`src/main/plugins/plugin-artifact-validation.ts:28`). `plugin-manifest.ts`, `plugin-discovery.ts` and `plugin-service.ts` are within a few lines of the 500-line limit, so new logic goes in new modules.

Contract majors stay one per name in this release. Version 2 of the view contract will be a second accepted major; nothing here may assume the map value is the only one the renderer can load.

### Approvals

Justified by [SC-1 and SC-7](logic.md#behavior-and-scenarios).

`SCHEMA:` `src/shared/plugins/plugin-approval.ts` (new)

```
PluginApprovalSubject = { kind: "agent" | "view", id: string }
PluginApprovalState   = "pending" | "approved" | "declined" | "changed"
PluginApprovalRow = {
  pluginKey, pluginName, pluginVersion, subject, title, state,
  fingerprint: string | null      // null when it can't be approved; see problem
  problem?: "program-missing" | "contract-unsupported" | "bundled-react" | "files-missing"
  agent?: { driver, commandLine: string[], resolvedPath: string | null,
            previousCommandLine?: string[], fullAccess: boolean, install?: string, sharedFolder?: string }
  view?:  { linked: boolean, defaultFor: string[],
            requiresKit?: number }   // set when this Quirky lacks the kit version the view needs
}
PluginApprovalDecision = { pluginKey, subject, reviewedFingerprint, decision: "approve" | "decline" }
settings.pluginApprovals: Record<grantKey, Record<"agent:<id>" | "view:<id>",
  { decision: "approved" | "declined", fingerprint, commandLine?: string[] }>>
settings.chatViewByAgent: Record<agentId, "builtin" | "<grantKey>/<viewId>">
settings.pluginViewsOff: Record<"<grantKey>/<viewId>", { fingerprint, reason: "froze" | "crashed-window" }>
```

### Agent rows on the wire

Justified by [SC-13](logic.md#behavior-and-scenarios). `src/shared/agent-session-registered-agents.ts` gains optional fields on `AgentSessionRegisteredAgent`. Each uses `.optional().catch(undefined)`, because one bad value otherwise drops the row.

`SCHEMA:`

```
displayName?: string (max 40)
icon?: data URL, image/svg+xml or image/png, at most 48 KiB encoded
plugin?: { key: string, name: string }
driver?: "pi-rpc" | "acp"
fullAccessOnly?: true
```

Availability rows (`src/shared/agent-session-agent-availability.ts`) gain optional `detail`:

`SCHEMA:`

```
detail?: { kind: "program-missing" | "version-unsupported" | "approval-needed" | "plugin-off",
           found?: string, supported?: string, install?: string }
```

`reason` keeps its values and its 64-character limit, so older clients read the row as they do now.

### Agent data

Justified by [SC-6](logic.md#behavior-and-scenarios). It is a new journal **body** kind. Older readers keep an unknown body kind and draw nothing, but can't read an unknown row or mutation kind.

`SCHEMA:` `src/shared/agent-session-agent-data.ts` (new)

```
body: { kind: "agent-data", key: string (1..128), format: "text" | "lines" | "json",
        payload: AgentJournalBoundedPayload, removed?: true }
AgentDataValue = { key, format, payload, itemId?, updatedAt }
page field, and first subscription frame:  agentData: AgentDataValue[]
later subscription frames:                 agentDataChange: { set: AgentDataValue[], removed: string[] }
client capability: agent-session.structured.agent-data.v1
```

Keys the Pi driver writes:

| Source         | Key                           | Format                                     |
| -------------- | ----------------------------- | ------------------------------------------ |
| `setStatus`    | `status:<statusKey>`          | text; an empty or missing value removes it |
| `setWidget`    | `widget:<widgetKey>`          | lines; missing lines remove it             |
| `notify`       | `notice:latest`               | json `{ message, type }`                   |
| Tool `details` | `tool:<tool call id>`         | json                                       |
| Custom message | `message:<customType>:latest` | json `{ content, details }`                |

Limits: 16 KiB a value, 256 keys and 1 MiB a session. Past a value limit, cut and mark it with the bounded payload's existing truncation field. Past a session limit, drop the oldest `tool:` key first.

### Host capability

`CONFIG:` new host capability `plugins.agents.v1` and client capability `plugins.agents.client.v1`. Register both in `src/shared/agent-session-runtime-capabilities.ts` or its surface sibling, the three client lists (`src/main/ipc/desktop-renderer-runtime-capabilities.ts`, `src/shared/electron-remote-runtime-client-capabilities.ts`, `mobile/src/transport/mobile-runtime-client-capabilities.ts`) and `src/shared/protocol-version-published-capabilities.test.ts`. A host discards a client list above 64 entries.

- **Host capability:** new clients show approval states, install help and the plugin-off footer only when the host has it.
- **Client capability:** the host sends `icon` and `detail` only to clients that have it. It is **not** required to see a plugin chat, or released apps would lose chats [SC-13](logic.md#behavior-and-scenarios) says they show.
- **Audience:** `clientReadsStructuredSessionAgent` (`src/main/runtime/rpc/methods/structured-agent-session-policy.ts:80`) lets any id through except `pi` and the known engines. A plugin agent id must go through `clientRendersStructuredAgent` instead, which needs `registered-agents.v1`, and also the Pi dialog capability when its driver is `pi-rpc`. That hides the chat from older paired desktops and shows "Update to view" on older phones.

### Shapes for approvals, transcripts and the roster signal

`CONTRACT:` in `src/shared/plugins/plugin-approval.ts`

```ts
export type ApprovedPluginAgent = {
  agent: string
  pluginKey: string
  pluginName: string
  harness: PluginAgentHarness
  rootDir: string
  fingerprint: string
  resolvedPath: string | null
  iconDataUrl?: string
  problem?: 'program-missing' | 'changed'
}
export type PluginApprovalOutcome =
  | { kind: 'decided'; row: PluginApprovalRow }
  | { kind: 'opened-in-app' }
export type ApprovedPluginView = {
  viewKey: string
  pluginKey: string
  title: string
  fingerprint: string
  contentHash: string
  entryUrl: string
  styleUrl?: string
  requires: readonly string[]
  defaultFor: readonly string[]
}
// IPC plugins:approvals and RPC plugins.approvals: no params -> PluginApprovalRow[]
// IPC plugins:decideApproval and RPC plugins.decideApproval: PluginApprovalDecision -> PluginApprovalOutcome
```

`PluginAgentHarness` is the parsed manifest entry, exported from `plugin-agent-manifest.ts`.

`SCHEMA:` `src/shared/agent-session-subagent-transcript.ts` (new), for `agentSession.subscribeSubagentTranscript`

```
params: { sessionId: string, runId: string (1..128) }
frames: { type: "entries", reset: boolean, messages: { role: string, text: string, at?: number }[] }
        { type: "streaming", text: string }
        { type: "ended", reason: "finished" | "session-closed" | "unsupported" }
```

**Roster signal.** The availability subscription (`agentSession.subscribeAvailability`) sends an optional `rosterRevision: number` in each snapshot. It rises whenever an agent is added, removed, or changes its name or icon. A client reads `agentSession.agents` again when the number changes. Older clients strip the field.

**Agent data on a subscription** is a full snapshot first, then changes, in the two fields above.

`CONTRACT:` optional methods on `StructuredAgentSessionAdapter` (`src/main/native-chat/agent-session-wire/structured-agent-session-adapter.ts`)

```ts
subscribeSubagentTranscript?(input: {
  sessionId: string; runId: string; onFrame(frame: SubagentTranscriptFrame): void
}): Promise<{ unsubscribe(): Promise<void> }>
```

The Pi driver sends `{ type: "subagent_subscribe", runId }` and `subagent_unsubscribe`. Pi answers with `subagent_entries` `{ runId, reset, messages }` and `subagent_events` `{ runId, events }` records.

## Approvals

Justified by [SC-1, SC-7, SC-11 and SC-12](logic.md#behavior-and-scenarios).

`CONTRACT:` `src/main/plugins/plugin-approvals.ts` (new)

```ts
export type PluginApprovals = {
  rows(): Promise<PluginApprovalRow[]>
  decide(decision: PluginApprovalDecision): Promise<PluginApprovalRow> // storage only; callers apply the route rules
  approvedAgents(): ApprovedPluginAgent[]
  approvedView(viewKey: string): ApprovedPluginView | null
  onChanged(listener: () => void): () => void
}
```

- **Before:** the plugin is discovered, valid and not in `disabledPlugins`.
- **`decide`** recomputes the fingerprint. A mismatch with `reviewedFingerprint` stores nothing and throws `plugin_approval_stale`. A row with a `problem` can't be approved: `plugin_approval_unavailable`.
- **Agent fingerprint:** plugin key, harness id, driver, command, args, resolved path, and the SHA-256 of the program when it is bundled. It also covers the version-check arguments, and the approval shows them unless they are one plain version flag, because Quirky runs them too. The resolved path is the entry found on PATH, **not** its real path. For a program bundled in a linked folder it is the path in that folder, not in the checked copy that every build replaces. Homebrew's link target changes on every upgrade, and SC-1 says an upgrade doesn't ask again.
- **View fingerprint:** plugin key, view id, contract major and the SHA-256 of each view file. For a linked folder, the folder path replaces the file hashes, so it asks once.
- **Invariant:** a decision on one subject never changes another subject or `disabledPlugins`.
- **Resolution** happens before approval. Extract `resolveCommandPath` from `src/main/plugins/plugin-service-runner.ts:58-83` for both users, and use the login-shell PATH.

**The base consent.** Today an installed API 2 plugin asks again on any byte change, and one fingerprint covers everything (`authorizeSource`, `plugin-source-identity.ts:15`). A plugin whose parts are all approved separately skips base consent. That means no `main`, no `profileSetup`, no `requires` or capabilities beyond the four names above, and no other contribution. `getPluginActivationState` (`src/shared/plugins/plugin-consent-state.ts:18`) returns `approved` for it unless it is disabled, so lists and Settings don't ask for a consent that grants nothing. A plugin that also has a worker, panels, services or other contributions keeps base consent unchanged, and its agents and views need both. `quirky plugin approve <key>` with no `--agent` or `--view` walks through base consent first, then each part.

**Storage.** Add the three settings keys to `src/shared/global-settings-types.ts`, `default-global-settings.ts`, the renderer-write filter in `src/main/ipc/settings.ts:54-56` (`pluginApprovals` and `pluginViewsOff`; `chatViewByAgent` stays writable), the removal cleanup in `src/main/ipc/plugins.ts:259-272`, and the refresh keys in `quirkyd-plugins.ts:22-28`.

**Callers**

| Caller                  | Route                                                                          | Rule               |
| ----------------------- | ------------------------------------------------------------------------------ | ------------------ |
| Desktop dialogs         | new IPC `plugins:approvals`, `plugins:decideApproval`                          | local desktop only |
| `quirky plugin approve` | new RPC `plugins.approvals`, `plugins.decideApproval`, permission `host-admin` | see below          |

The RPC accepts only the `local-cli` caller (`src/main/runtime/rpc/rpc-caller-identity.ts`). It refuses a paired device, the avatar, and a verified terminal agent (`verifiedTerminalAgent` over the call's orchestration evidence, as `methods/plugins.ts:389` uses it): `scope_denied`.

**The desktop app never decides over RPC, even with its window closed.** It returns `opened-in-app` and queues the approval dialog for the next window. An agent's own shell reaches the same socket as yours and looks the same to the host, so there the dialog is the only way to approve. Only `quirkyd`, or the app running as `quirky serve`, decides over RPC. A host that can't tell which it is doesn't decide.

Opening the dialog is new wiring. Add `openPluginApproval(subject)` to `RuntimeNotifier` and a `ui:openPluginApproval` message that carries the plugin key and subject, and reuse the renderer's `openSettingsTarget` to reach Plugins. Like `ui:openSettings`, keep one pending request for a renderer that isn't ready. It must not show, raise or focus the window. The command prints "Finish approving this in Quirky, Settings, Plugins."

`COMMAND:`

```sh
quirky plugin approve <plugin key> [--agent <id> | --view <id>]
```

On a host with no window it prints the row's details, needs an interactive terminal on stdin and stdout, and asks the person to type `yes`. It refuses when `readInjectedAgentSessionId()` returns an id. No flag skips the question. These are guards, not a barrier: an agent running as you on such a host could still call the socket or edit your settings. The command's help and the docs say so. Views are approved only on the desktop that shows them.

## The runtime roster

Justified by [Data flow](logic.md#data-flow) and [SC-11](logic.md#behavior-and-scenarios).

`CONTRACT:` `src/main/runtime/structured-agent-roster.ts` (new)

```ts
export type StructuredAgentRoster = {
  metadata(): readonly StructuredAgentRuntimeMetadata[]
  registrations(): readonly StructuredAgentRuntimeRegistration[]
  find(agent: string): StructuredAgentRuntimeRegistration | null
  absent(agent: string): AbsentStructuredAgent | null
  add(registration: StructuredAgentRuntimeRegistration): void
  remove(agent: string): Promise<void>
  subscribe(listener: () => void): () => void
}
```

- It replaces the immutable `StructuredAgentRegistry` as the host's lookup and keeps that class's checks.
- It starts with today's static catalog. Built-ins can't be removed or replaced: `structured_agent_builtin`.
- **`add`** works before or after the session host exists. It runs the same checks as `StructuredAgentRegistry` (duplicates, declared capabilities without methods).
- **`remove`** stops that agent's sessions, closes its adapter, then drops the registration, in that order. The router reads adapters through the registry, so dropping first hides the adapter from `closeAll`.
- **`absent`** returns the name, driver and session-history metadata for a removed or unapproved agent with stored chats. Without it, `structured-provider-session-ownership.ts` stops guarding the chat's session file against a second writer.
- `subscribe` fires after each change and refreshes availability, model catalogs and at-rest commands.

Move these from the static arrays to the roster: `structured-agent-session-runtime.ts:365-375` and its captured `registrations`, `structured-agent-model-catalog-wiring.ts:45-68`, `src/main/agent-launch/agent-launch-mode.ts:88`, `src/main/ai-vault/structured-session-ownership.ts:145`, `structured-agent-availability.ts:81`, `rpc/methods/structured-agent-session-agents.ts`, and the per-call lookups through `structuredAgentRuntimeMetadata`.

`src/main/plugins/plugin-agent-registration.ts` (new) reconciles `approvedAgents()` with the roster on every plugin or approval change. Disable and removal arrive as bare events, so it compares sets. Plugins initialize after the session host may exist, so chats restored before that must become usable when their agent arrives.

**Launch.** The approval is read again right before every start of a plugin's program, for version checks and model listings as well as chats, with nothing awaited between the match and the spawn. Every start checks in this order and starts nothing on a failure:

1. The program resolves, else `program-missing`.
2. The fingerprint still matches, else `approval-needed`.
3. The version is supported, else `version-unsupported`.

An approved agent whose program is missing or changed stays in the roster, unavailable, so the picker can show why.

**Turning a plugin off.** `applyPluginEnablement` and `removePlugin` callers first ask the roster for running turns. The desktop shows a confirmation. The RPC path returns `plugin_agent_busy`, with the chats in `data.chats`, unless the caller passes `stopRunning: true`. `quirky plugins disable` and `quirky plugin unlink` pass it for `--stop-running`.

## Drivers

Justified by [The agent declaration](logic.md#the-agent-declaration), [Permissions](logic.md#permissions) and SC-3 to SC-6.

### Pi RPC

`CONTRACT:` `src/main/pi/rpc-agent-profile.ts` (new)

```ts
export type PiRpcAgentProfile = {
  agent: string
  displayName: string
  resolveCommand(env: Readonly<Record<string, string>>): string
  extraArgs: readonly string[]
  checkVersion(output: string): { supported: boolean; found: string | null }
  supportsSkillFlag(output: string): boolean
}
```

Built-in Pi becomes one profile with today's behavior. Replace each hard-coded `pi` or `Pi` listed in `rpc-agent-definition.ts`, `rpc-runtime-metadata.ts`, `rpc-runtime-registration.ts`, `rpc-launch-resolution.ts`, `rpc-session-adapter.ts:41`, `rpc-session.ts:93`, `rpc-model-catalog-probe.ts`, `rpc-turns.ts`, `rpc-prompt-delivery.ts`, `rpc-compaction.ts`, `rpc-message-dispatch.ts`, `rpc-retry-activity.ts` and the messages in the same folder. Outside it, `rpc/methods/structured-agent-session-policy.ts:50,85` must test the driver, not the id `pi`.

- A plugin agent's resume handle names its own id. Pi's check at `rpc-launch-resolution.ts:186` compares with the profile.
- The account home is `~/.pi/agent`, or `PI_CODING_AGENT_DIR` when set.
- **Shared session files.** A plugin `pi-rpc` agent sets `sessionHistory.rowAgents` to `['pi']`, both live and through `absent()`. `HISTORY_ROW_OWNERS` (`src/main/ai-vault/structured-session-ownership.ts:145`) already allows several owners for one row. So while a Pi-Bolt chat owns a session file, a terminal `pi --session` on that file is refused, and its history row opens the chat. Resume detection takes program names from `rowAgents`, so it would miss `pi-bolt --session`. Add optional `sessionHistory.binaryNames`, filled from the declared command, and read it in `sessionHistoryBinaryNames` (`src/main/native-chat/structured-agent-cli-conversations.ts`).
- Its `transcriptImport` is null. Built-in Pi keeps importing terminal sessions, so one never appears under two agents.

**Self-started turns.** Confirmed live on 2026-12-21 with Pi-Bolt 1.5.0 and Pi 1.5.2. Recordings: `src/main/pi/__fixtures__/pi-bolt-1.5.0-session.jsonl` and `pi-bolt-1.5.0-self-start-race.jsonl` (host output only).

| Run                                     | Order of events                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A prompt                                | reply `disposition: "started"`, `agent_start`, then messages `system` (first run only), `user`, `assistant` |
| Self-started                            | `agent_start`, then messages `custom`, `assistant`, with no reply before it                                 |
| A prompt sent during a self-started run | reply `disposition: "queued"`, then the `user` message inside the **same** run                              |

- An unrequested `agent_start` opens a turn instead of throwing (`rpc-turns.ts:117`).
- **The first `user` or `custom` message decides whose turn it is.** Skip `system` and every other role. Until then the turn is undecided and carries no label.
- `custom` first: set `startedBy: 'agent'` and leave any waiting send waiting.
- `user` first with a send waiting: accept the send, as today.
- `user` first with nothing waiting: an extension sent it, so set `startedBy: 'agent'`.
- **A `user` message inside a self-started turn splits it.** When a send is waiting, end the self-started turn as completed and open a new one for the send, before `input.accepted`. Do it by applying `turn.end`, clearing the active turn and calling `open()`. **Don't call `finish()`**: it runs the idle callback, which cancels open dialogs, and it resets message state. `agent_settled` then ends the second turn as usual. Otherwise `decideOpener` (`provider-timeline-turn-decisions.ts:189`) hands the existing turn to the send. A waiting send must never be reported as accepted by a turn it didn't start.

`SCHEMA:` `AgentJournalTurnLifecycle` (`src/shared/agent-session-journal-types.ts:275`) gains `startedBy?: 'agent'`. The timeline has no way to revise an open turn, so add an event `turn.revise` with `{ turn, startedBy }` to `provider-timeline-event.ts`. It changes only that field, on an open turn, and is dropped otherwise. Only the Pi driver sends it, and only once a message decides. A turn that names itself is **not** enough: ordinary sends look like that for a moment, and other drivers open such turns too.

- Commands that need an idle agent keep refusing during such a turn.
- The idle sweep (`structured-agent-session-idle-sweep.ts`) must not stop a child with an unfinished background subagent. It reads `childWorkOpen`, which comes from child-work reports a driver publishes, not from the journal. So the driver publishes a report when an `Agent` tool result has `details.status: "background"` with an `agentId`, and clears it on a custom message with `customType: "subagent-notification"` that names that id, when `get_subagent_result` reads the result, or when the child exits. The subagent's roster row is its only row in the chat. Check that message's `details` against the real extension before relying on a field, and record it as a fixture.

**Agent data.** Write the keys in the table above from `rpc-dialog-callbacks.ts`, `rpc-messages.ts` and `rpc-turns.ts`. Coalesce to one write per key every 250 ms, always writing the last value. Flush before `turn.end` is applied and before the lane is sealed on exit, because a sealed lane ignores events. `set_editor_text` is ignored without a reply. Malformed extension data is dropped with a diagnostic and never ends the session.

**Subagent list.** Write each `Agent` tool call as the journal's existing subagent block, so today's roster shows it. That row belongs to the session agent. Producer linkage marks a row the subagent wrote itself, Pi writes none, and linkage on the roster row would hide it from the roster. The run id is the tool call id. Carry it in a new optional `runId` on the roster entry. Name, state and tokens come from the tool's `details`. The roster entry has no field for current activity, so that waits for the richer subagent views.

**Subagent transcripts.** Add the optional adapter method above, forwarded by the router, and a streaming RPC `agentSession.subscribeSubagentTranscript` modelled on `agentSession.subscribeAvailability`. Frames go to subscribers, not the journal. At most 8 run at once; the ninth gets `subagent_stream_limit`. Unsubscribe on stream close and child exit. An agent that rejects the command returns `subagent_stream_unsupported`, as regular Pi does.

### ACP

- `AcpLaunchSpec.agent` (`src/main/acp/acp-launch-specs.ts:183`) becomes `StructuredAgentId`. The static table keeps its `TuiAgent` keys.
- A declared agent gets generic defaults: no login command, no install directories, no transcript import, and an empty `sessionHistory.rowAgents`.
- Permission modes come from a per-id table (`src/shared/agent-chat-permission-mode.ts`). Add a driver default, so a declared ACP agent gets the generic ACP modes. An agent with `fullAccessOnly` reports full access, including when a chat switches to it. It must never report `ask`.
- It writes no agent data.

## Agent data in the journal and on the wire

Justified by [SC-6](logic.md#behavior-and-scenarios).

- Timeline events can't ask for thread scope today: `ProviderTimelineJoin` (`provider-timeline-event.ts:54`) joins a turn or a provider thread, and a row keeps its first scope for good. Add `scope?: 'conversation'` to `item.update`, add `agent-data` to `ProviderTimelineItemBody`, and have the context resolve it to `AGENT_JOURNAL_THREAD_SCOPE`.
- The key is `agent-data:<key>`. Pi's identity namespace is the session id, so the same key stays one row across restarts. Session limits are counted from the journal when a chat opens.
- A `json` value past its limit no longer parses. Readers must check the payload's truncation field first.
- Send current values in `agentData` beside the page, as `latestTurn` is. Position is the row's creation, so an early status would otherwise fall off the tail page.
- Leave these rows out of history page counts and out of every drawn projection.
- Send both only to clients with the client capability, following `structured-agent-session-mention-item-capability.ts`.

## Desktop and phone

Justified by SC-2, SC-3, SC-5, SC-11, SC-13 and [Screens](logic.md#screens).

**Names and icons.** One lookup, given host and agent id, returns the row's `displayName` and `icon`. For an absent agent it returns the last name this host knew, then the readable part of the id. Host-generated text resolves names on the host. Plugin titles never go through `translate`. An icon is drawn only as an `<img>` source, never as inline markup.

**Refresh.** `loadHostStructuredAgents` (`src/renderer/src/runtime/host-structured-agents.ts:104`) returns early once a host has answered. It must read again when the availability subscription reports a roster change.

**Gates to open for plugin agents**

| Gate                           | File                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat provider and engine lists | `src/renderer/src/lib/chat-provider-agents.ts:22`, `runnable-chat-engines.ts:32`, `new-tab-agent-menu-rows.ts:89`                                                     |
| Falls back to Claude           | `src/renderer/src/lib/launch-chat-in-new-tab.ts:127`, `RC/tab-bar/tab-agent-launch-options.ts:77`                                                                     |
| New tab menu                   | `RC/tab-bar/use-new-tab-agent-menu-rows.ts:168`                                                                                                                       |
| Settings                       | `RC/settings/NewChatEngineSetting.tsx`, `NativeChatProvidersSetting.tsx`, `src/shared/native-chat-providers.ts`                                                       |
| Launch RPC                     | `src/shared/rpc-contract/agent-launch-params.ts:32-52`, `src/main/agent-launch/host-chat-launch.ts:50`, `src/main/runtime/rpc/methods/agent-launch-chat-engine.ts:54` |
| Worker identity                | `src/main/runtime/structured-worker-authority.ts:224-233`                                                                                                             |
| Phone                          | `mobile/src/session/mobile-new-tab-agent-options.ts:89-156`, `mobile-session-read-operations.ts:119-143`, `use-mobile-harness-switch-roster.ts`                       |

- A declined plugin-agent launch never opens a terminal (`notifyHostDeclined`, `structured-agent-session-launch-admission.ts:78`).
- `agent.launch` accepts a plugin agent only for a chat. A terminal launch returns `plugin_agent_chat_only`.
- An agent outside the built-in list must never be recorded, launched or named as Claude.

**Self-started turns.** `RC/chat/chat-turns.ts` starts a drawn turn only at a user message, so this one merges into the previous turn. A turn with `startedBy: 'agent'` starts a new drawn turn with the label from the mock, in the existing transcript row style. The file is at its size limit, so extract first.

**Unavailable agent.** When the agent is absent, off, unapproved, missing or the wrong version, the transcript stays and a footer replaces the composer, modelled on `RC/chat/consult/PeerSessionFooter.tsx`. It gives the reason, the install command where there is one, and a switch to another agent. The install box uses the existing Card styles (`src/renderer/src/components/ui/card.tsx`) with a copy button. Switching must work with no source adapter. The phone uses its existing send-disabled state with the same text.

**Approval dialogs.** Two dialogs match _Allow the agent_ and _Allow the chat view_, opened from Settings, Plugins. Closing one decides nothing.

## View kit

Justified by [The view kit](logic.md#the-view-kit) and SC-8 to SC-10.

The kit lives in `RC/chat-view-kit/`, outside `RC/chat/`. Everything under `RC/chat/` is compiled into signed Chat releases and triggers the local-modules Chat override.

`CONTRACT:` `src/packages/plugin-sdk/chat-view.d.ts` (new), exported as `@quirky/plugin-sdk/chat-view`

```ts
export const CHAT_VIEW_KIT_MAJOR: 1
export type PluginChatViewModule = { chatViewKit: 1; ChatView: ComponentType<PluginChatViewProps> }
export type PluginChatViewProps = { sessionId: string; agent: ChatViewAgent; isVisible: boolean }

export function useChatItems(): { items: readonly ChatViewItem[]; hasOlder: boolean; loadOlder(): Promise<void> }
export function useChatTurn(): { state: 'idle' | 'working' | 'waiting'; startedByAgent: boolean; stop(): Promise<void> }
export function useChatSend(): { send(text: string): Promise<ChatSendResult>; queued: readonly QueuedChatMessage[] }
export function useChatRequests(): { requests: readonly ChatViewRequest[]; answer(id: string, answer: ChatViewAnswer): Promise<void> }
export function useChatOptions(): { model: ChatViewModelOption | null; options: readonly ChatViewOption[]; setOption(id: string, value: string): Promise<void> }
export function useChatSubagents(): { subagents: readonly ChatViewSubagent[]; openTranscript(id: string): ChatViewTranscript }
export function useAgentData(prefix?: string): readonly ChatViewAgentData[]

export const ChatHeader, ChatTimeline, ChatTimelineItem, ChatComposer, ChatRequestCard, ChatSubagentList: ComponentType<…>
```

- The types below are the kit's own and additive only. An unknown item `kind` is valid.

`SCHEMA:` in the same file

```
ChatViewAgent       { id, name, iconUrl?, fromPlugin: boolean }
ChatViewItem        { id, kind: "message"|"reasoning"|"tool"|"diff"|"request"|"plan"|"turn"|"status"|string,
                      role?: "user"|"assistant", text?, turnId?, at?, tool?: ChatViewTool,
                      diff?: { path, patch, truncated: boolean }, startedByAgent?: true }
ChatViewTool        { callId, name, title?, state: "running"|"done"|"failed", input?: unknown, output?: string }
ChatViewRequest     { id, kind: "approval"|"question", title, detail?,
                      questions: { id, prompt, choices: { id, label, detail? }[], multiple: boolean, allowsText: boolean }[] }
ChatViewAnswer      { answers: { questionId, choiceIds: string[], text?: string }[] }     // an approval has one question
ChatViewModelOption { id, label }
ChatViewOption      { id, label, value, choices: { id, label }[] }
ChatViewSubagent    { id, name, state: "running"|"idle"|"done"|"failed"|"stopped"|"unknown",
                      summary?, tokens?, runId? }                 // the roster's "unverifiable" maps to "unknown"
ChatViewTranscript  { state: "loading"|"live"|"ended"|"unsupported", messages: { role, text }[], close() }
ChatViewAgentData   { key, format: "text"|"lines"|"json", value: unknown, truncated: boolean, updatedAt }
ChatSendResult      "sent" | "queued" | "refused"
QueuedChatMessage   { id, text }

ChatHeader        { title?, trailing?: ReactNode }
ChatTimeline      { items?, renderItem?: (item) => ReactNode | undefined }   // undefined: draw the default
                  // neither prop: the built-in Chat's turns; renderItem: replaces rows inside those turns; items: a flat list
ChatTimelineItem  { item }
ChatComposer      { above?: ReactNode, placeholder? }
ChatRequestCard   { request, onAnswer? }
ChatSubagentList  { subagents?, onOpen? }
```

Optional data props default to the hooks' data.

- `startedByAgent` reads the turn's `startedBy` field.
- All hooks read one session controller supplied by the slot. Calling a hook outside a view throws `chat_view_kit_outside_view`.
- Actions follow the same host checks as the built-in Chat. The kit adds no permission.
- `ChatTimeline` owns scroll position and `ChatComposer` owns the draft, under today's keys (`native-chat-reading-position-store.ts`, `structuredAgentSessionDraftScopeKey`). The slot supplies `data-native-chat-root` and `data-chat-view`. A view that replaces either piece loses that carry-over, and the docs say so.
- `ChatTimelineItem` draws unknown kinds as a plain labelled row. `projectChatTurns` drops them today.

**Extraction.** The built-in Chat uses the same pieces after they move:

| Piece              | From                                                                         | Work                                      |
| ------------------ | ---------------------------------------------------------------------------- | ----------------------------------------- |
| Session controller | `RC/chat/session/ChatSession.tsx:105-213` around `useStructuredAgentSession` | move the wiring into a provider           |
| Timeline           | `RC/chat/ChatView.tsx:52-71,216-491`, `ChatTurnList`                         | extract scroll, paging and turn context   |
| Composer           | `RC/chat/session/ChatSessionComposer.tsx`                                    | wrap; it is at 600 of 600 lines           |
| Request cards      | `ApprovalCard` (`turn/AskRow.tsx:35`), `NativeChatStructuredQuestionCard`    | export and wrap                           |
| Subagent list      | `AgentDock`, `ChatSubagentSheet`                                             | wrap                                      |
| Header             | `RC/chat/header/ChatHeader.tsx:126`                                          | pass fork, cache and handle data as props |

`ChatView`, `ChatSession` and `ChatTurnList` have no dedicated tests. Write tests of today's behavior before moving code.

## Loading and choosing a view

Justified by SC-7 to SC-10.

- **Serving.** A new scheme, `quirky-plugin-view://<content hash>/<file>`, follows `src/main/chat-plugin/chat-release-protocol.ts`: only the approved entry and style, hashed again on every read. The address uses the content hash, not the approval fingerprint, because a linked folder keeps one fingerprint across edits and `import()` would return the old module. For a linked folder, serve the verified development build (`plugin-dev-build.ts`). Register it where the release scheme is registered (`startup/main-process-preflight.ts:377`, `main-process-ready-foundation.ts:220`).
- **Globals.** The view gets `react`, `react/jsx-runtime`, `react-dom` and the kit, through `globalThis.__quirkyChatViewKit1`, separate from `__quirkyChatHost`. The build writes `chat-view.requires.json` beside the entry: a sorted list of `module#name` strings, which `ApprovedPluginView.requires` carries. This is a contract, not a security barrier: the view shares the window.
- **Checks before running:** approval, kit major, every name the bundle requires, and no bundled React. `quirky plugin pack` and `dev` keep React external and fail if a copy is bundled. Main also scans the file for React's internals marker and reports `bundled-react`.
- **Styles** load with the view and unload when its last tab closes.

**Which view draws a tab**, first match wins:

1. Chat is off in Plugins: the disabled surface, as today.
2. A local-modules Chat override, or `QUIRKY_PLUGIN_RECOVERY=1`: built-in. The renderer can't read that variable, so main returns no approved views in recovery mode.
3. This chat's View menu choice, kept on this desktop by session id.
4. `settings.chatViewByAgent` for the chat's **current** agent (`RC/chat/session/use-live-chat-agent.ts`), not the one the tab opened with.
5. The view whose `defaultFor` names the agent.
6. Built-in, which means the active signed or bundled Chat.

A view that is off, unapproved, no longer installed or fails a check falls through to 6 with a notice. One case stays quiet: a view that is only the default, which you declined or whose plugin you turned off. A notice in every chat would repeat your own choice. Avatar skips 3 to 5.

**The View menu is drawn by the slot** (`RC/chat-plugin/ChatViewSlot.tsx`), not by the view, so a view can't hide the way back.

**Crash.** The slot's error boundary switches that chat to built-in and shows the notice. Retry loads the view again. A second crash in the same chat stays on built-in until you retry.

**Freeze.** Recovery works only during a signed-release trial today (`chat-release-service.ts:365`). Add a separate path: the renderer reports mounted plugin views to main. On a hang of 10 seconds or a lost renderer with any mounted, main writes `pluginViewsOff` for all of them **before** it reloads the window. An entry clears when the view's fingerprint changes or you turn the view on again.

## The starter and the Pi-Bolt plugin

Justified by [The view kit](logic.md#the-view-kit) and [Proof and milestones](logic.md#proof-and-milestones).

- `src/packages/plugin-sdk/examples/chat-view/` holds the starter: header, timeline, requests, subagents, composer.
- `plugins/pi-bolt/` holds the plugin: the declaration (driver `pi-rpc`, command `pi-bolt`, label `Pi-Bolt`, supported `>=1.5.0 <2.0.0`, install `brew install opensec-git/tap/pi-bolt`) and, in milestone 2, a copy of the starter plus the status strip, which reads `status:` agent data.
- It is not added to `config/plugin-projects.json`, so it doesn't ship inside the app. Install it from its folder or a release.
- Milestone 1 ships it without a chat view.
- **Departures from the mock.** An empty chat in Pi-Bolt's view stays blank, as in today's Chat, instead of saying Pi-Bolt is ready: the kit can't yet tell an empty chat from one still loading. The View menu sits in its own row above the view rather than in the header, so a view can't cover it.

## DO-NOT-CHANGE fences

- **The signed Chat channel** (`src/main/chat-plugin/`, `CHAT_VIEW_CONTRACT_VERSION`, `chat-release-*`): it has its own trust rules, and Avatar still depends on them. Copy its patterns; don't widen it.
- **`PEER_ELIGIBLE_AGENTS`** (`src/shared/consult/consult-peer-eligibility.ts`): it protects the read-only promise, and the owner chose to keep plugin agents out.
- **`src/main/plugins/plugin-sessions-owner.ts`**: plugins starting real chats is out of scope.
- **The `TuiAgent` union and `TUI_AGENT_CONFIG`**: adding plugin agents there would offer them terminal launches.
- **The sandbox and CSP of plugin panels**: chat views use a different route and must not loosen panels.
- **Regular Pi's version floor, resume handles and history import**: existing Pi chats must open unchanged.

The December 15 tech spec fenced off moving `RC/chat` code for that project. This work moves it on purpose.

## Always, ask, never

- **Always** check approval and version again at launch, resolve names through the shared lookup, and keep new wire fields optional.
- **Always** put host code in modules that run without `electron`.
- **Ask** before adding a kit hook or piece, a manifest field, or a new place that offers plugin agents.
- **Never** run a plugin's install command, let a paired client approve anything, treat an unknown agent as Claude, or send view code from a host.
- **Never** add Windows or Linux branches.

## Cross-cutting

- **Security.** An approved view shares the window and could call the approval IPC itself. The approval text already says it can do anything Quirky can. Agent approvals protect against a changed program path or arguments, not against a program you installed changing its own behavior.
- **Logging.** Log agent id, plugin key, version found and refusal reason. Don't log arguments beyond the approved command, prompts or agent data.
- **Migration.** No stored data changes. A build without this work ignores the new settings, keeps the chats and refuses to start their agent.
- **Localization.** New desktop text needs entries in all six locale files. Phone text follows `mobile/src/i18n/`.
- **Generated files.** New RPC parameters need `rpc-params-catalog.generated.ts` regenerated on the check host, and new methods need an entry in `src/shared/public-rpc/method-classification.ts`.

## Testing

No tests, typechecks, lint or builds run on the Mac. Task checks run on the check host, and the full suite and e2e run on GitHub Actions.

| Area             | Must cover                                                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manifest and ids | each limit and rejected form; the version label on Pi-Bolt's real output; no built-in id matches the plugin pattern                                                                                       |
| Approvals        | independence of agent and view; a Homebrew upgrade doesn't ask; changed args, path or bundled bytes do; a stale fingerprint; paired, agent and non-interactive callers refused                            |
| Roster           | add before and after the host exists; remove during a turn; restored chats waiting for a late agent; session-file ownership after removal                                                                 |
| Pi driver        | regular Pi unchanged; a replay of both recordings above; a self-started turn alone, with a send already waiting, and split by a send that arrives during it; every data key; oversized and malformed data |
| Clients          | names, icons and fallbacks; no Claude fallback; no terminal fallback; a self-started turn drawn separately; the footer for each reason; roster refresh                                                    |
| Views            | the selection order; each refused load; crash keeps the draft and turn; freeze writes the setting before reload; Avatar and the signed channel unchanged                                                  |

End to end, on `e2e.yml`, with a scripted stand-in for Pi-Bolt that replays the protocol: install, approve, chat, steer, stop, restart and resume; plugin off; then the view, its crash and its fallback. Record the UI evidence in `config/ui-scoreboard.json`. The real `pi-bolt` is checked by hand before each milestone's PR is called done.

## Non-goals

Everything in the logic spec's [Scope and non-goals](logic.md#scope-and-non-goals). Also: accepting two contract majors at once, a visual editor for views, background workers and automations using plugin agents, and per-agent default environment or arguments in Settings.
