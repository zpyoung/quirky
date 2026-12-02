# Chat as its own provider: tech spec

Status: Reviewed (automated tech-spec review, fixes applied). Logic spec: [logic.md](logic.md).

All paths are relative to the repo root. Renderer paths under `src/renderer/src/` are written `renderer/…`.

## Architecture

Back-link: [Conceptual model](logic.md#conceptual-model).

The change has four layers. None of them touches session records, the journal or `agentSession.*`.

1. **Shared contracts (new).** The `chat` provider id, the identity shape and its label, two capability names, and new optional fields on the status, worktree-row, mobile-tab and notification shapes. Settings gain `defaultAgentOpensChat` and `newChatEngine`, and lose `experimentalNativeChat`.
2. **Launch.** Every settings-driven route to a chat is deleted, so an agent launch is a terminal unless the caller passes `surface: 'chat'`. Chat requests resolve to `(engine, surface: 'chat')` before reaching code typed `TuiAgent`. `TUI_AGENT_CONFIG`, `AgentLaunchIntent.agent`, `LaunchAgent` and `planAgentSessionLaunch` stay engine-typed, and `'chat'` never reaches them.
3. **Identity projection.** Status entries keep `agentType = engine`, because about a dozen readers branch on `agentType === 'claude'` (e.g. `renderer/lib/claude-session-account-move.ts:69`). A new `chatProvider: true` marker is added beside it. Display code derives "Chat · Claude Opus 5.5" from the marker. Wire projections rewrite or strip the marker per reader capability.
4. **Clients.**
   - Desktop: menu rows, draft chat, composer engine picker, settings, toast.
   - CLI: `--agent chat --engine`, plus `worktree ps` identity.
   - Mobile: the Chat entry, a pre-send composer, and identity rendering.

## Data models

Every shape below that more than one task builds against is created in the shared-contracts task (T1) at the path named. Later tasks consume it.

### Chat provider identity

Back-link: [Conceptual model](logic.md#conceptual-model), [Identity](logic.md#identity).

New file `src/shared/chat-provider.ts`.

CONTRACT:

```
export const CHAT_PROVIDER_ID = 'chat' as const
export type ChatProviderId = typeof CHAT_PROVIDER_ID
export type ChatIdentity = { provider: ChatProviderId; engine: StructuredAgentId; model?: string }
export function chatIdentity(engine: StructuredAgentId, model?: string): ChatIdentity
export function chatIdentityLabel(
  identity: Pick<ChatIdentity, 'engine' | 'model'>,
  modelLabel?: string
): string
  // "Chat · Claude" ; with model "Chat · Claude Opus 5.5" (engine via formatAgentTypeLabel)
  // modelLabel (the catalog display name) replaces the raw model id when given
export function isChatProviderAgent(value: unknown): value is ChatProviderId
```

Invariants:

- `isTuiAgent('chat')` stays false, and `'chat'` is never added to `TuiAgent`, `TUI_AGENT_CONFIG` or the agent catalog entries.
- `chatIdentityLabel` is the only producer of the "Chat · …" string. Desktop, mobile, notifications and the CLI text output all call it.
- The model part uses the catalog display name when one is known, and the raw model id otherwise. A caller that has the display name passes it as `modelLabel`; `identity.model` stays the raw id.

### Capabilities

Back-link: [Phone and mixed versions](logic.md#phone-and-mixed-versions).

Add these in `src/shared/agent-session-runtime-capabilities.ts`, which `protocol-version.ts` re-exports.

CONFIG:

```
AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY = 'agent.launch.chat-provider.v1'
  // host-advertised: agent.launch and orchestration.workerStart accept agent: 'chat' (+ engine)
  // add to AGENT_SESSION_RUNTIME_CAPABILITIES so it is in RUNTIME_CAPABILITIES
CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY = 'agent-identity.chat-provider.v1'
  // client-declared: this reader renders chatProvider rows as Chat
  // NOT in RUNTIME_CAPABILITIES; declared by updated clients only
```

The client capability is declared in these places:

- `remoteRuntimeClientCapabilities` (`src/shared/remote-runtime-client-capabilities.ts:25`)
- `ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES`
- `DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES` (`src/main/ipc/desktop-renderer-runtime-capabilities.ts`)
- `WEB_RUNTIME_CLIENT_CAPABILITIES` (`renderer/web/web-runtime-client-capabilities.ts:23`)
- `CLI_REMOTE_CLIENT_CAPABILITIES` (`src/cli/runtime/websocket-transport.ts:24`)
- `MOBILE_RUNTIME_CLIENT_CAPABILITIES` (`mobile/src/transport/mobile-runtime-client-capabilities.ts:21`)

The local CLI socket has `clientKind === undefined` and declares nothing, so it opts in per request (see [worktree ps](#worktree-ps)).

### Status, row, tab and notification fields

Back-link: [Identity](logic.md#identity).

SCHEMA:

```
AgentStatusEntry           (src/shared/agent-status-types.ts:75)   + chatProvider?: true
AgentStatusPayload         (same file)                              + chatProvider?: true
  pickParsedAgentStatusPayload whitelist must copy chatProvider
RuntimeWorktreeAgentRow    (src/shared/runtime-worktree-contracts.ts:26)
                                                                    + chatProvider?: true
                                                                    + engine?: StructuredAgentId
                                                                    + model?: string
RuntimeMobileSessionAgentTab (src/shared/runtime-mobile-session-tab-contracts.ts:104)
                                                                    + chatProvider?: true
NotificationDispatchRequest (src/shared/notification-settings-types.ts:41)
                                                                    + chatProvider?: true
                                                                    + model?: string
```

Invariants:

- `agentType` (entry, payload, row) and `agent` (mobile tab) always name the engine on every write.
- For readers that opted in, the `worktree.ps` wire projection is the only place that rewrites `agentType` to `'chat'`. It moves the engine to `row.engine` (see [worktree ps](#worktree-ps)).
- `chatProvider` is set only for rows backed by a structured agent session, which is the same population `isStructuredTab` selects.

### Settings

Back-link: [Launching](logic.md#starting-a-chat), [Upgrade](logic.md#upgrade).

SCHEMA:

```
GlobalSettings (src/shared/global-settings-types.ts)
  - experimentalNativeChat?: boolean                 REMOVED (retired key, see migration)
  + defaultAgentOpensChat?: boolean                  default false (default-global-settings.ts)
  + newChatEngine?: { agent: StructuredAgentId; model?: string }   default undefined
  nativeChatProviders (native-chat-appearance-settings.ts:21)  UNCHANGED shape; meaning: false hides
                                                     the engine from Chat's picker, nothing else
PersistedState (src/shared/persisted-state-types.ts)
  + chatProviderUpgradeNotice?: 'default-became-chat' | 'default-unchanged' | 'shown'
```

Resolving the engine for a new chat is one function in `src/shared/chat-provider.ts`:

CONTRACT:

```
export function resolveNewChatEngine(args: {
  requested?: StructuredAgentId                // explicit --engine / picker
  settings: Pick<GlobalSettings, 'newChatEngine' | 'nativeChatProviders'>
  available: readonly StructuredAgentId[]      // chat engines runnable on the target host, in order
}): { engine: StructuredAgentId; model?: string } | { engine: null }
// requested if available; else settings.newChatEngine.agent if available (with its model);
// else first available not switched off in nativeChatProviders; else { engine: null } (SC-4)
```

- `defaultTuiAgent` keeps its type `TuiAgent | 'blank' | null`, and `'chat'` is never stored in it. When `defaultAgentOpensChat` is true, the new-tab shortcut, the empty workspace and the floating-terminal default open Chat. Every other reader of `defaultTuiAgent` (source control, commit messages, automations, onboarding, heimdall, review sitter) keeps the real agent unchanged.
- In Settings, the default-agent picker shows "Chat" when `defaultAgentOpensChat` is true. Picking Chat sets `defaultAgentOpensChat: true` and leaves `defaultTuiAgent` alone. Picking an agent sets that agent and `defaultAgentOpensChat: false`.

## Launch

### Host: launch mode

Back-link: [Headless launches](logic.md#headless-launches), decision 3.

- `src/main/agent-launch/agent-launch-mode.ts:157`: the condition becomes `args.terminalOnly || surface !== 'chat'`. It returns a terminal with `reason: 'user_default'`. Keep that enum value on the wire, and change only the `detail` text to "Started … in a terminal." Remove `settings` from `decideAgentLaunchMode`'s inputs and delete `readAgentLaunchModeSettings`.
- An explicit chat (`surface === 'chat'`) never downgrades to a terminal.
  - `unavailableLaunchMode` (`:320`) throws `AgentLaunchSurfaceUnavailableError` in the `created-workspace` phase too, not only `before-effects`.
  - `downgradeAgentLaunchModeForStructuredRefusal` (`:285`) and its executor caller (`src/main/agent-launch/agent-launch-executor.ts`, about `:185`) refuse instead of starting a terminal.
  - The error message names the blocker. It drops "Start it in a terminal instead." and becomes "Chat can't start here: <reason>."
  - A workspace that `worktree create --agent chat` already made stays created. Only the agent is refused.
- `src/main/runtime/rpc/methods/orchestration-worker-start-mode.ts:55` `decideWorkerStartMode`: no `engine` means a terminal. `agent: 'chat'` means a chat on the resolved engine.

### Host: `agent.launch` and `workerStart` accept `chat`

Back-link: [Headless launches](logic.md#headless-launches).

- `src/shared/rpc-contract/agent-launch-params.ts`: accept `agent: 'chat'` with an optional `engine` (a structured agent id slug) and the existing `surface` and `sessionOptions`. Normalize at the boundary, before `superRefine(isTuiAgent)` runs, into `{agent: <engine>, surface: 'chat'}`.
  - A missing `engine` resolves on the host through `resolveNewChatEngine`, using the host's settings and `REGISTERED_STRUCTURED_AGENTS`. `{engine: null}` is refused with "No chat engine is available on this host."
  - `agent: 'chat'` with `surface: 'terminal'` is refused as invalid.
  - The replay fingerprint uses the normalized form as sent, before the host resolves a missing engine, and the engine is resolved only after admission, so a retry replays its recorded answer even if the setting changed.
- `src/shared/rpc-contract/orchestration-worker-start-params.ts`: add `engine: OptionalString`. The same normalization applies when `agent === 'chat'`.
- Advertise `AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY` from this host.

### Host: released-phone compatibility

Back-link: SC-18.

- `src/main/runtime/rpc/methods/structured-agent-session-policy.ts:121` `isStructuredNativeChatDefaultFor` returns `true` for every structured agent. The host's chat setting is gone, and feasibility is still checked by `requireStructuredCreateSupportAdmission` (`structured-agent-session-gate.ts:53`). Keep the `COMPAT(released phones)` marker.
- `src/main/runtime/runtime-client-settings.ts:72-75` projects `experimentalNativeChat: true` and `experimentalStructuredNativeChat: true` to clients, with a `COMPAT(released clients)` comment. Released phones and web builds read these to keep their chat paths. `openAgentTabsInChatByDefault` stays `false`. Project `defaultAgentOpensChat` and `newChatEngine` as new fields. `defaultTuiAgent` is projected unchanged, so it is always a real agent.
- `src/shared/rpc-contract/client-settings-params.ts:91` `SettingsUpdate` adds `defaultAgentOpensChat` (boolean) and `newChatEngine` (`{agent: slug, model?: string}` or null) so phones and web can set them.

### Registered structured agent ids

Back-link: [Upgrade](logic.md#upgrade), [Headless launches](logic.md#headless-launches).

`REGISTERED_STRUCTURED_AGENTS` is exported from `src/main/agent-launch/agent-launch-mode.ts:93` for the `agent.launch` engine resolver (`src/main/runtime/rpc/methods/agent-launch-chat-engine.ts`), and is built from `STRUCTURED_AGENT_RUNTIME_METADATA` (`src/main/runtime/structured-agent-runtime-metadata.ts:122`). That module imports every agent runtime, so persistence must not import it.

New file `src/main/runtime/structured-agent-ids.ts`:

CONTRACT:

```
export const STRUCTURED_AGENT_IDS: readonly string[]   // literal ids only; imports nothing from agent runtimes
```

- `structured-agent-runtime-metadata.test.ts` asserts that `STRUCTURED_AGENT_IDS` equals the catalog's `definition.agent` list, in the same order.
- `agent-launch-mode.ts` (`REGISTERED_STRUCTURED_AGENTS`) and the `agent.launch` engine resolver keep using the metadata.
- The load-time migration uses `STRUCTURED_AGENT_IDS`.

### Settings migration and the upgrade notice

Back-link: SC-13, SC-14, SC-15.

The migration runs once at load, in `src/main/persistence/loading-store/`, following the `captureNativeChatUpgradeTipAudience` / `migrateTabSwitchKeybindings` pattern in `loaded-cohort-migrations.ts`. It reads the raw saved profile before `stripRetiredGlobalSettings` (`applying-settings/terminal-settings-migrations.ts:73`) drops `experimentalNativeChat`.

It applies only when the saved `experimentalNativeChat === true` and `chatProviderUpgradeNotice` is absent. If the saved key is absent or false, the migration only strips the key, and no notice is set.

1. **The default agent can run as a chat.** A saved `defaultTuiAgent` is in `STRUCTURED_AGENT_IDS` (see below) and not switched off in `nativeChatProviders`. Set:
   - `defaultAgentOpensChat: true`
   - `newChatEngine: {agent: defaultTuiAgent}`
   - `chatProviderUpgradeNotice: 'default-became-chat'`
2. **The default is `null`, meaning auto-pick.** Set:
   - `defaultAgentOpensChat: true`
   - leave `newChatEngine` unset
   - `chatProviderUpgradeNotice: 'default-became-chat'`
3. **Any other default** (a non-chat agent, or `'blank'`). Leave the defaults alone and set `chatProviderUpgradeNotice: 'default-unchanged'`. This includes the cohort with the Chat UI on whose agent tabs opened in the terminal by default (`savedChatUiWithTerminalDefaultView`): their default opened a terminal before the update, so it keeps doing that, even when their `defaultTuiAgent` could run as a chat.

Rules for the migration and the notice:

- Mark the load as needing a save.
- `nativeChatProviders` carries over untouched.
- Add `experimentalNativeChat` to `RetiredGlobalSettings`.
- `normalize-loaded-global-settings.ts:75` no longer writes `experimentalNativeChat`.
- `captureNativeChatUpgradeTipAudience` and `savedChatUiWithTerminalDefaultView` keep reading the raw key, and are otherwise unchanged.
- Expose the notice through the existing profile-preferences path, next to `getNativeChatUpgradeTipVariant()` (`profile-preferences.ts`, about `:180`). The renderer shows one sonner toast. The `default-became-chat` copy is in SC-13. The `default-unchanged` copy is in SC-14. Both have the buttons Open settings and Got it. Either button, or dismissing the toast, writes `'shown'`.
- The renderer reads the notice through the onboarding IPC path, next to `getNativeChatUpgradeTipVariant`. The IPC channels are `onboarding:getChatProviderUpgradeNotice` and `onboarding:markChatProviderUpgradeNoticeShown`. The browser client has nothing to migrate, so its `getChatProviderUpgradeNotice` resolves `null`.

  CONTRACT:

  ```
  window.api.onboarding.getChatProviderUpgradeNotice(): Promise<'default-became-chat' | 'default-unchanged' | null>
    // null when absent or 'shown'
  window.api.onboarding.markChatProviderUpgradeNoticeShown(): Promise<void>
  ```

- Add a disposition for `chatProviderUpgradeNotice`, `defaultAgentOpensChat` and `newChatEngine` in `src/shared/wsl-move/wsl-move-dispositions.ts` (and `wsl-move-ui-dispositions.ts` if the notice lands in UI state). Their parity test requires it.
- `renderer/components/feature-tips/FeatureTipsModal.tsx:140-143`: the `learn-native-chat-upgrade` action writes `defaultAgentOpensChat: true` in place of `experimentalNativeChat: true`.

### Renderer: routing

Back-link: [Launching](logic.md#starting-a-chat).

- `renderer/lib/agent-launch-routing.ts:32` `resolveAgentLaunchRoute` returns `'terminal-tui'` unless the request carries `requestedSurface: 'chat'`. Drop `settings` from `AgentLaunchRoutingInput`. Delete `isNativeChatEnabled`, `isNativeChatDefaultFor` and `NativeChatDefaultSettings` from `src/shared/structured-native-chat-launch-route.ts`. `resolveStructuredNativeChatSupport` stays as the feasibility check.
- Gates that read the removed switch get a new basis. Chat is always requestable, so each of these becomes unconditional:
  - `renderer/runtime/host-structured-agents-sync.ts:21`
  - `renderer/runtime/local-structured-chats.ts:77`
  - `renderer/components/settings/AntigravityAccountsSection.tsx:54`
  - `renderer/lib/agent-launch-through-host.ts:66`
  - `renderer/components/tab-bar/tab-agent-types-by-tab-id.ts:139`
  - `renderer/components/settings/ChatSettingsSection.tsx:40`
  - `renderer/hooks/useSettingsNavigationMetadata.ts:129`
- Every caller that launches without `requestedSurface` becomes a terminal. The callers that pass `requestedSurface: 'chat'` are the ones that act on an existing chat:
  - the chat fork, `terminal-agent-session-fork.ts:272`, when the source pane's tab is in chat view
  - the existing Continue in Chat resume paths, which already build chat verdicts
  - Continuation (`launch-agent-session-continuation.ts`, the Hand Off dialog) and `recovery-launch.ts` (source-control recovery) don't act on an existing chat, so they stay terminal.
  - The implementer checks each caller listed under "Behaviour change" in the survey: fix-checks, source-control actions, dashboard, quick command, onboarding folder, folder composer, work-item direct route, worktree-creation seeds. Every caller that doesn't act on an existing chat keeps the terminal default.

### Renderer: Chat launch and draft chat

Back-link: SC-1, SC-2, SC-3, SC-4.

New entry point `renderer/lib/launch-chat-in-new-tab.ts`:

CONTRACT:

```
export function launchChatInNewTab(args: {
  worktreeId: string
  selectedExecutionHostId?: ExecutionHostId
  engine?: StructuredAgentId           // omitted: resolveNewChatEngine over the host's available engines
  prompt?: string
}): Promise<LaunchChatResult>
type LaunchChatResult =
  | { kind: 'opened'; tabId: string | null; launch: NonNullable<LaunchAgentInNewTabResult> }
  | { kind: 'refused'; reason: StructuredNativeChatBlocker }
```

- It resolves the engine, then calls the existing `launchAgentInNewTab` with `agent: engine, requestedSurface: 'chat'` and, when there is no prompt, `draft: true`. A Chat launch that carries a prompt is not a draft: it creates at once. `tabId` is null while the chat's tab waits on its host, as a chat opened with a prompt does.
- With `{engine: null}` it opens a draft chat tab on a placeholder engine with the composer disabled (SC-4).
- **Draft chat.** `agentSession.create` is held until the first send.

  CONTRACT:

  ```
  StructuredAgentSessionLaunchIntent (renderer/lib/launch-structured-agent-session.ts:38)
    + createGate?: { promise: Promise<'release' | 'cancel'>; release(): void; cancel(): void }
  renderer/lib/structured-agent-session-launch-registry.ts
    + releaseStructuredLaunchCreateGate(sessionId: string): boolean   // false: no gate pending
  ```

  - **Gate.** `launchStructuredAgentSession` awaits `intent.createGate.promise` when the gate is present. `'release'` proceeds to create. `'cancel'` abandons the launch with no create.
  - **Who releases it.** The composer's first send calls `releaseStructuredLaunchCreateGate` before it waits on the launch promise.
  - **Who cancels it.** `cancelStructuredAgentLaunch` (tab close) and an engine switch call `cancel()`.
  - **Restriction.** Only `launchChatInNewTab` creates intents with a gate.
  - Add an awaitable gate in `renderer/lib/structured-agent-session-launch-create-call.ts` (`launchStructuredAgentSession`, about `:118`). It sits after `requireHostCreateSupport` / `requireHostPermission` and before `callStructuredAgentSession(..., 'agentSession.create', ...)`.
  - The first composer send releases the gate. The existing `prepareStructuredLaunchCreateMessage` (`structured-agent-session-launch-create-message.ts:18`) folds held option picks and the first message into create.
  - Before release, an engine switch abandons the intent, which is safe because no host record exists yet. It replaces the draft tab with a new draft tab in the same group, because the tab id derives from the session id. The new tab carries the typed text, label, colour and pin.
  - After release the engine is fixed.
  - A draft tab restored after a reload reopens as a draft on the same engine (`structured-agent-session-launch-persistence.ts`).

- Only Chat launches without a prompt are drafts. Continue in Chat, fork and recovery create at once, as today.

### Renderer: New tab menu

Back-link: SC-1, SC-5.

`renderer/lib/new-tab-agent-menu-rows.ts`:

SCHEMA:

```
type NewTabAgentMenuRow =
  | { kind: 'chat'; engine: StructuredAgentId | null; model?: string; executionHostId?: ExecutionHostId }
  | { kind: 'chat-unavailable'; reason: 'ssh' | 'wsl' | 'browser' | 'not-on-host' | 'check-failed' }
  | { kind: 'terminal'; agent: TuiAgent; executionHostId?: ExecutionHostId }
```

- There is exactly one Chat row, and it comes first. The rest are terminal rows for installed and enabled agents, ordered as today (`orderTabLaunchAgents`). The `'cli'` kind is removed.
- The chat row's `engine` and `model` are the `resolveNewChatEngine` result for that host, and they drive the hint text. The row can't run at all (`chat-unavailable`) when the host answer is SSH, WSL, browser client, or no chats.
- `renderer/components/tab-bar/QuickLaunchButton.tsx:70-90`: a chat row calls `launchChatInNewTab`, and a terminal row calls `launchAgentInNewTab` with `requestedSurface: 'terminal'`.
- `renderer/components/tab-bar/use-new-tab-agent-menu-rows.ts` keeps its host probing. `use-tab-bar-create-menu-controller.ts:89` follows the new row shape.

### Renderer: default agent paths

Back-link: SC-3.

When `defaultAgentOpensChat` is true:

- `renderer/lib/agent-tab-shortcuts.ts:55` `resolveDefaultAgentForNewTab` returns a Chat marker. The handlers in `renderer/app-shell/app-command-tab-handlers.ts:140-175` and `renderer/components/use-terminal-create-actions.ts:67` call `launchChatInNewTab`.
- `renderer/lib/empty-workspace-default-agent-chat.ts:65` opens Chat through `launchChatInNewTab`, and seeds the shell only on refusal.
- `renderer/components/floating-terminal/FloatingTerminalWindowControls.tsx:64` behaves the same way.

### Renderer: composer engine picker

Back-link: SC-2, SC-4, Screens: New chat.

- `renderer/components/chat/composer/SettingsChip.tsx` takes an optional `engineChoice` prop:

  CONTRACT:

  ```
  engineChoice?: { engines: { id: StructuredAgentId; label: string }[]; current: StructuredAgentId | null;
                   locked: boolean; onPick: (engine: StructuredAgentId) => void }
  ```

  It renders an Engine group before Model and Effort when present. When `locked` is true, the chip shows the engine read-only.

- `renderer/components/chat/session/ChatSessionComposer.tsx` supplies it. `engines` is the host's runnable chat engines minus those switched off in `nativeChatProviders`. `locked` is false only while the tab is a draft. Model and effort options come from `readHostModelCatalogSnapshot(target, engine)` for the picked engine. `planModeAvailable` and the other capability gates read `useHostStructuredAgent(target, engine)`.
- With `current === null`, the composer shows the SC-4 message through the existing `sendBlockedReason` path, and Send is disabled.

### Renderer: settings UI

Back-link: Screens: Settings.

- Delete `renderer/components/settings/NativeChatExperimentalSetting.tsx` and its Experimental pane entry and search entry.
- `AgentDefaultSetting.tsx` and `AgentLaunchSettingsCatalog.tsx` offer Chat as a default, as described under [Settings](#settings).
- Add a "New chats start on" control (engine select plus model select from the engine's catalog snapshot) to `ChatSettingsSection.tsx`. It writes `newChatEngine`.
- `NativeChatProvidersSetting.tsx` is retitled "Chat engines", with the description from the mock.

### Renderer: Continue items

Back-link: SC-11.

- `components.tab.bar.SortableTabContextMenu.switchToChatView` becomes "Continue in Chat".
- `switchToTerminalView` becomes "Continue in {{engine}} terminal", interpolated with `formatAgentTypeLabel(engine)`.
- Update all six locales (`renderer/i18n/locales/{en,es,fr,ja,ko,zh}.json`), plus the call sites:
  - `AiVaultSessionSurfaceSwitchMenuItems.tsx:44,64`
  - `TerminalContextMenu.tsx:251-258`
  - `TerminalPaneResumeInChatButton.tsx:30`
- Behavior stays the same. Continue in Chat passes `requestedSurface: 'chat'` (see Routing).

## Identity projection

Back-link: [Identity](logic.md#identity).

### Writers

- `renderer/components/native-chat/StructuredAgentSessionStatusBridge.tsx:189,241` sets `chatProvider: true`, includes it in the equality check at `:258`, and keeps `agentType: tab.agentSessionAgent`.
- `src/main/agent-hooks/server/server-ingest-structured.ts` (about `:70-80`) sets `chatProvider: true` on host-ingested structured rows.
- `src/main/runtime/runtime-worktree-pty-agent-sources.ts:71` and `runtime-worktree-agent-rows.ts:39-66` copy `chatProvider` and `model` onto `RuntimeWorktreeAgentRow`, and set `engine` equal to `agentType`.

### Desktop readers

- **Icon.** New `ChatProviderIcon({ engine, size })` in `renderer/lib/agent-catalog.tsx`: the Chat glyph with the engine's `AgentIcon` as a corner badge.
  - Tab: `renderer/components/tab-bar/TabBarItemRow.tsx:110-135` passes a chat identity, not `agentTypeToIconAgent(engine)`. `SortableTab.tsx` and `TerminalTabLeadingIcon.tsx:36` render `ChatProviderIcon` for it. The drag preview (`TabDragPreview.tsx:20`) and hover card (`SortableTab.tsx:377`, program name "Chat · Claude") follow.
- **Tab title.** The title stays `conversationName ?? item.data.label`, except when `label === defaultAgentChatLabel(engine)` (a pre-update "Claude Chat" label, SC-16). Then the desktop shows "Chat". `defaultAgentChatLabel` itself is unchanged, because host and old-client projections still use it.
- **Sidebar, dashboard, kanban, activity, terminal dialog rows.** `renderer/…/worktree-agent-row-type.ts:10` `resolveRowAgentType` keeps the engine. Add a sibling resolver `resolveRowAgentIdentity(entry, tab)` that returns a `ChatIdentity` or the agent type. The label and icon readers named in the survey switch to it:
  - `worktree-card-agent-summary.ts:101,111`
  - `worktree-card-compact-agent-row.tsx:78,238`
  - `worktree-card-compact-agents.tsx:162`
  - `DashboardAgentRow.tsx:182,285`
  - `AgentKanbanCard.tsx:242,268`
  - `AgentTerminalDialog.tsx:58,62`
  - `activity-thread-grouping.ts:64`
- **Running-agent targets.** `renderer/lib/running-agent-targets.ts:174-191` adds `chatProvider: true` to `StructuredAgentSendTarget`, and the send-to menus show the Chat label.
- **Notifications.** `src/main/ipc/notification-options.ts:51-56` uses `chatIdentityLabel({engine: agentType, model})` as the agent label when `request.chatProvider`. The renderer dispatch (`renderer/components/native-chat/structured-attention-dispatch.ts:142-157`) sets `chatProvider` and `model`.

### Wire readers

- <a id="worktree-ps"></a>**worktree ps.** `WorktreePsParams` (`src/shared/rpc-contract/worktree-params.ts:72`) adds `supportsChatProviderIdentity: z.literal(true).optional()`.
  - `worktree.ps` (`src/main/runtime/rpc/methods/worktree-catalog-methods.ts:19-50`) projects rows next to `markWorktreePsOtherClientRows`.
  - The reader opted in when it sent the param or declared `CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY`. Then a chat row goes out as `agentType: 'chat'`, `engine: <engine>`, `model`, `chatProvider: true`.
  - Otherwise `agentType` stays the engine, and `chatProvider`, `engine` and `model` are stripped.
  - Unlike `readsTurnItems`, there is no `clientKind === undefined` shortcut, because an older local CLI must keep seeing `claude` (SC-10).
- **Mobile tabs.** `src/main/runtime/rpc/methods/session-tab-agent-status-projection.ts:50` (`projectSessionTabAgentStatus`) strips `chatProvider` from `RuntimeMobileSessionAgentTab` unless the client declared the capability. The producer `src/shared/workspace-layout/old-client/old-client-session-tabs-projection.ts:303-320` sets it on every agent-session row. `agent` stays the engine.
- **Status streams to clients.** No per-connection strip. `chatProvider` is an optional field, and released readers parse status payloads with non-strict zod objects, which drop unknown keys. These paths copy it through unchanged:
  - `src/main/runtime/runtime-mobile-agent-status-projection.ts:194` (`toHookLiveAgentRow`, via `pickParsedAgentStatusPayload`)
  - `renderer/runtime/web-session-tabs-sync/store-patch.ts:40`

  An older reader that does parse these with `.strict()` gets a strip at that path. The implementer greps the mobile and web parsers to confirm.

- **Phone push and the notification stream.** `src/main/runtime/structured-agent-session-mobile-attention.ts:95-120` builds one title and body from `buildNotificationOptions`. When the chat flag is set, it also builds the Chat-labelled pair, and attaches both to the dispatched event:

  SCHEMA:

  ```
  MobileNotificationDispatchEvent (src/main/runtime/runtime-mobile-notification-controller.ts:21)
    + chatProviderVariant?: { title: string; body: string }
  DeviceEntry (src/main/runtime/device-entry.ts:6)
    + chatProviderIdentity?: true      // absent on every older row = engine label
  ```

  - **`notifications.subscribe` (`src/main/runtime/rpc/methods/notifications.ts:19`).** It sends `chatProviderVariant` in place of `title` and `body` to a connection whose `ctx.clientCapabilities` includes `CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY`.
  - **Push delivery.** It sends the variant to devices with `chatProviderIdentity: true`.
  - **Recording the flag.** `runtime-rpc-lifecycle.ts:263-280` (`onReady`) and the mobile `runtime.clientCapabilities.update` handler (`runtime-rpc-websocket-dispatch.ts:166-171`) set `chatProviderIdentity` on the connection's `DeviceEntry` when the capability is declared. They clear it when it isn't.
  - `device-registry-row-validation.ts` accepts the optional field.

## CLI

Back-link: SC-7, SC-8, SC-9.

- `src/cli/agent-launch-request.ts`:
  - `parseCliAgent` (`:59`) accepts `'chat'` and returns a discriminated `{kind: 'chat'} | {kind: 'agent', agent: TuiAgent}`.
  - A new `--engine` flag is valid only with `--agent chat`. `--surface terminal` with `--agent chat` is a usage error.
  - Model and effort validation (`checkAgentLaunchModelPreferences`, `:73`) runs against the engine when one is given.
- `callAgentLaunch` (`:121`) sends the new form (`agent: 'chat', engine?`) when the host advertises `AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY`.
  - Otherwise, with `--engine`, it sends the old form (`agent: engine, surface: 'chat'`), which still needs `AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY`.
  - Otherwise, without `--engine`, it fails with "This host needs --engine to start a chat."
- `formatAgentLaunch` prints "agent: chat (claude)" for chats.
- Apply the same flags to `worktree create --agent` (`src/cli/handlers/worktree.ts:70-82`, `src/cli/specs/core.ts:71-112`) and `orchestration worker-start` (`src/cli/specs/orchestration-worker-specs.ts`).
- Add `engine` to `src/cli/flag-help-text.ts`. Reword `surface` help to drop "instead of your setting". The agent-launch spec notes drop "your Chat UI setting".
- `src/cli/handlers/worktree.ts:104` sends `supportsChatProviderIdentity: true` on `worktree.ps`. `formatWorktreePs` (`src/cli/workspace-format.ts:136`) prints `chat (claude)` for chat rows next to the program status. JSON output passes rows through as the host sent them.
- `quirky chat` list (`src/cli/handlers/chat.ts:269-280`) keeps printing the engine, because it is an `agentSession.*` surface.

## Mobile

Back-link: SC-17, SC-18.

- Declare `CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY` in `mobile/src/transport/mobile-runtime-client-capabilities.ts`.
- **New session list.**
  - `mobile/src/session/mobile-new-tab-agent-options.ts` puts one Chat option first: `{kind: 'chat'}` plus the resolved engine hint from host settings `newChatEngine` and the detected engines. Agent options launch with `surface: 'terminal'` through `agent.launch` (`new-tab-agent-host-launch.ts`).
  - The legacy `createMobileStructuredAgentSession` path in `use-mobile-session-terminal-create-actions.ts:138` is no longer reached from agent rows on an updated phone.
- **Pre-send chat composer.** A new screen opens from the Chat option. It has an engine, model and effort picker (model and effort from the host's model catalog for the picked engine) and a message box. Send calls `agent.launch` with `agent: <engine>, surface: 'chat', prompt, sessionOptions`. No session exists before Send.
- **Identity rendering.**
  - `MobileSessionTabStrip.tsx:124` and `getMobileSessionTabTitle` (`mobile-terminal-tab-agent.ts:48`) render the Chat icon with the engine badge when the tab has `chatProvider`.
  - `WorktreeAgentRow.tsx:61` and `WorktreeAgentSummary.tsx:45` do the same for rows with `chatProvider`.
  - `MobileAgentIcon.tsx` gains the Chat glyph.

## DO-NOT-CHANGE fences

- **`AgentSessionRecord` and `AGENT_SESSION_RECORD_SCHEMA_VERSION`** (`src/shared/agent-session-record.ts`). Records keep `provider = engine`, and no field is added, because of decision 1 and SC-16. Released phones and older hosts read these records.
- **`agentSession.*` params and results** (`src/shared/rpc-contract/structured-agent-session-params.ts`, `src/shared/agent-session-wire.ts`). Same reason. The draft chat is renderer-only.
- **Journal schemas** (`src/shared/agent-session-journal-*.ts`). No journal item is involved.
- **`TuiAgent`, `TUI_AGENT_CONFIG`, `isTuiAgent`.** `'chat'` is not a terminal agent. Adding it would make it launchable as a PTY and break about 12 `defaultTuiAgent` readers.
- **`AgentLaunchModeReason` values** (`src/shared/agent-launch-intent.ts:222`). Released clients render receipts by reason, so only the `detail` text changes.
- **`defaultAgentChatLabel`** (`src/shared/agent-session-chat-label.ts:7`). Old-client tab titles, orchestration sender names and ai-vault ownership use it.
- **Released-client fields in `runtime-client-settings.ts`.** They keep their names and are projected true (see compat). Removing them makes released phones fall back to terminals, which SC-18 forbids.

## Always / Ask / Never

**Always**

- Resolve Chat to `(engine, surface: 'chat')` before calling any `TuiAgent`-typed launch code.
- Keep `agentType` and `agent` as the engine on every write. Derive Chat at display time or at the opted-in wire projection.
- Gate every new wire field on capability, a request opt-in, or optional-field tolerance on older readers.
- Use `chatIdentityLabel` for every "Chat · …" string.
- Put every new user-facing string through `translate`, with entries in all six locales.

**Ask** (through the orchestrator, Tier 2)

- A launch caller in the Routing list whose chat-or-terminal intent can't be read from the code.

**Never**

- Silently fall back to a terminal on an explicit Chat request.
- Store `'chat'` in `defaultTuiAgent`.
- Change `agentSession.*`, records or the journal.
- Run the full test suite or `pnpm typecheck` locally.

## Cross-cutting

- **Migration rollback.** A downgrade to an older build ignores `defaultAgentOpensChat` and `newChatEngine`, and finds no `experimentalNativeChat`, so the older build opens terminals. Re-upgrading doesn't re-run the migration, because `chatProviderUpgradeNotice` is already set.
- **Cost.** The host-agent sync and the local chat runtime gate are now always on. That is the price of Chat being a standing menu row.
- **macOS only.** There are no platform branches. WSL shows as a `chat-unavailable` reason only where the existing blocker already reports it.
- **Folder workspaces.** No git assumption is added. Chat feasibility is the existing `resolveStructuredNativeChatSupport`.

## Testing strategy

Run the targeted files through the sandbox runner. Never run the full suite locally; PR CI runs it.

- `src/shared/chat-provider.test.ts` (new): `resolveNewChatEngine` order and the null case; `chatIdentityLabel` with and without a model.
- `src/main/agent-launch/agent-launch-mode-settings.test.ts`, `agent-launch-executor.test.ts`: no surface gives a terminal; an explicit chat is refused in both the before-effects and created-workspace phases, and after a structured refusal.
- `src/shared/rpc-contract/agent-launch-params` tests: `agent: 'chat'` normalizes; `chat` + `terminal` is refused; a missing engine resolves on the host.
- `src/main/persistence/normalize-loaded-global-settings.test.ts` and a new migration test: the three migration branches, the one-time behavior, and the retired-key strip.
- `structured-agent-session-admission.test.ts`: released-phone createSupport says yes wherever feasible.
- `renderer/lib/new-tab-agent-menu-rows.test.ts`, `use-new-tab-agent-menu-rows.test.tsx`, `QuickLaunchButton.test.ts`: one Chat row first, terminal rows carry `'terminal'`, and the unavailable reasons.
- `renderer/lib/structured-agent-session-launch.test.ts` (or a new draft test): create is held until the first send; an engine switch before send issues no create for the old engine.
- `renderer/components/chat/composer/SettingsChip.test.tsx`: Engine group present, locked after send, and the no-engine state.
- `src/main/runtime/rpc/methods/worktree-catalog-methods` test: rows for opted-in and not-opted-in readers.
- `session-tab-agent-status-projection` test: `chatProvider` is stripped for clients without the capability.
- `src/cli/agent-launch-request` tests: `--agent chat` with and without `--engine`, on a host with and without the capability.
- `mobile/src/session/mobile-new-tab-agent-options.test.ts`: the Chat option comes first.
- Existing tests that assert `experimentalNativeChat` behavior are updated or deleted with the code they cover. No test is kept for removed behavior.

## Non-goals

- Changing a chat's engine after the first send, which another worktree owns.
- A cross-engine model catalog.
- Chats on SSH hosts or in the browser client.
- Restyling the chat view.
