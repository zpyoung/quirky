# Avatar entry point: tech spec

**Status:** Reviewed (2026-12-04) · Logic spec: [logic.md](logic.md) · Mock: [mock/mock.html](mock/mock.html) · Builds on [workstream liaison tech spec](../2026-12-03-workstream-liaison/tech.md)

All paths are relative to the repo root. Line numbers are as of `6a38a2e5a5`. Feature code lives in `avatar` folders (`src/shared/avatar/`, `src/main/avatar/`, `src/renderer/src/components/avatar/`, `mobile/src/avatar/`). Three feasibility changes were accepted into the logic spec on 2026-12-04; see [Pending amendments](#pending-amendments).

## Architecture

([logic: Conceptual model](logic.md#conceptual-model))

The avatar is **one Claude structured agent session on the desktop host**. It has no built-in tools. Its one tool is an **in-process MCP server** that the host's main process gives to the Claude SDK (`createSdkMcpServer`, `claude-agent-sdk/sdk.d.ts:608`). The tool's handler runs inside main and calls `AvatarGate.invoke`, which knows the session by construction. **No socket RPC carries the avatar's authority**, so another process can't claim to be the avatar. The tool exposes a **verb catalog**: a curated, default-deny list in which each verb maps to one RPC method and its allowed parameters. Host state lives in a new SQLite database. Supervisors keep their own notification code, but each notify site first offers the item to a per-host **hold**. That hold keeps the item for the avatar while a presence lease is live on that host, then delivers it from a persisted notice if the avatar doesn't deliver or settle it in time.

- **Session.** `AvatarRuntime` (`src/main/avatar/avatar-runtime.ts`) launches through `executeAgentLaunch` the way the liaison does (`src/main/fork-workstreams/registration.ts:237`), in a dedicated home folder workspace.
- **Tool and gate.**
  - `src/main/avatar/avatar-tool.ts` builds the SDK MCP server from `AVATAR_VERBS` (`src/shared/avatar/avatar-verbs.ts`).
  - `src/main/avatar/avatar-gate.ts` checks verbs, rules and the floor.
  - It then dispatches locally, or forwards to a paired host with `callRuntimeEnvironment` (`src/main/ipc/runtime-environments/runtime-environment-transport-routing.ts:33`).
- **Store.** `fork-avatar/avatar.db` is a `ScopedSqliteDatabase` (`src/main/fork-heimdall/scoped-sqlite-database.ts:30`). It holds the log, rules, directives, inbox items and checks.
- **Hold and inbox.**
  - Every host has `AvatarHold`.
  - The avatar host also runs `AvatarInbox`, which merges held items from the local hold and from paired hosts (`avatarInbox.*`), batches them, and wakes the session.
- **Review verbs.** `hostedReview.show|checks|failures|merge` are built on `src/main/fork-hosted-review-sitter/` providers and the GitHub and GitLab check-detail clients. They are exposed to the avatar as verbs, and to you as `quirky review …`.
- **Renderer.** Adds:
  - a right-sidebar tab `avatar`, allowed on every view;
  - a status-bar segment, with a floating fallback;
  - a Rules view;
  - synthesized chat blocks;
  - Quirky-drawn claim chips.
- **Mobile.** Adds a bottom bar with Avatar first, the Avatar thread, and a Rules screen.
- **Capabilities.**
  - `avatar.v1` is published by the host that runs the avatar.
  - `avatar-inbox.v1` is published by every host with `AvatarHold`.
  - `hosted-review-verbs.v1` gates the review verbs.

## Code references

([logic: Scope & non-goals](logic.md#scope--non-goals))

### Create

| Path                                                                                                                                                                           | Holds                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/avatar/avatar-capability.ts`                                                                                                                                       | `AVATAR_RUNTIME_CAPABILITY = 'avatar.v1'`, `AVATAR_INBOX_CAPABILITY = 'avatar-inbox.v1'`, `HOSTED_REVIEW_VERBS_CAPABILITY = 'hosted-review-verbs.v1'`                        |
| `src/shared/avatar/avatar-types.ts`                                                                                                                                            | All shapes in Data models, and the timing constants                                                                                                                          |
| `src/shared/avatar/avatar-schema.ts`                                                                                                                                           | zod schemas for those shapes (`openEnum` from `src/shared/zod-salvage.ts:92`, `z.looseObject`)                                                                               |
| `src/shared/avatar/avatar-verbs.ts`                                                                                                                                            | `AVATAR_VERBS: readonly AvatarVerb[]`: the verb catalog and role policy (Contracts → Verb catalog)                                                                           |
| `src/shared/avatar/avatar-rules.ts`                                                                                                                                            | Pure checks: `ruleApplies`, `effectiveActionRule`, `settleAllowed`, `ruleIsNarrowing`                                                                                        |
| `src/shared/avatar/avatar-envelopes.ts`                                                                                                                                        | `formatInboxBatchEnvelope`, `formatScreenContextEnvelope`, `parseScreenContextEnvelope`, quoting data like `src/shared/fork-workstreams/liaison-preamble.ts:5` `quoteAsData` |
| `src/shared/avatar/avatar-seed.ts`                                                                                                                                             | `buildAvatarSeed(input: AvatarSeedInput): string`                                                                                                                            |
| `src/shared/rpc-contract/avatar-params.ts`                                                                                                                                     | Params and results for `avatar.*` (user-facing) and `avatarInbox.*`                                                                                                          |
| `src/shared/rpc-contract/hosted-review-verb-params.ts`                                                                                                                         | Params and results for the four review verbs                                                                                                                                 |
| `src/main/avatar/avatar-database.ts`                                                                                                                                           | `AvatarDatabase` (`subdirectory: 'fork-avatar'`, `filename: 'avatar.db'`, schema version 1)                                                                                  |
| `src/main/avatar/avatar-log-store.ts`, `avatar-rule-store.ts`, `avatar-directive-store.ts`, `avatar-inbox-store.ts`, `avatar-check-store.ts`                                   | Table access (Data models)                                                                                                                                                   |
| `src/main/avatar/avatar-runtime.ts`                                                                                                                                            | `AvatarRuntime` (Contracts → Session lifecycle)                                                                                                                              |
| `src/main/avatar/avatar-engine-launch.ts`                                                                                                                                      | The Claude tool-only launch profile and the init-tools probe                                                                                                                 |
| `src/main/avatar/avatar-tool.ts`                                                                                                                                               | `createAvatarToolServer(sessionId, gate)`: the SDK MCP server with one tool, `quirky`                                                                                        |
| `src/main/avatar/avatar-gate.ts`                                                                                                                                               | `AvatarGate.invoke` (Contracts → Gate)                                                                                                                                       |
| `src/main/avatar/avatar-floor-hold.ts`                                                                                                                                         | `holdForYou(...)`: registers a `confirm` ask on the avatar pane and waits for the answer                                                                                     |
| `src/main/avatar/avatar-home.ts`                                                                                                                                               | Creates or finds the avatar's home folder workspace in the profile directory                                                                                                 |
| `src/main/avatar/avatar-hold.ts`                                                                                                                                               | `AvatarHold` (Contracts → Hold)                                                                                                                                              |
| `src/main/avatar/avatar-direct-delivery.ts`                                                                                                                                    | `deliverHeldItemDirect(item)`: replays the item's persisted `DirectNotice` on its channel                                                                                    |
| `src/main/avatar/avatar-inbox.ts`                                                                                                                                              | `AvatarInbox` (Contracts → Inbox and wake)                                                                                                                                   |
| `src/main/avatar/avatar-remote-inbox.ts`                                                                                                                                       | A mirror of `avatarInbox.subscribe` for each paired host, modeled on `src/main/fork-heimdall/fleet-remote-mirrors.ts:56`                                                     |
| `src/main/avatar/avatar-user-actions.ts`                                                                                                                                       | Records `user-acted` entries for your mutations on avatar-steered targets                                                                                                    |
| `src/main/avatar/avatar-settle.ts`                                                                                                                                             | Per-kind settlement actions (Contracts → Settlement)                                                                                                                         |
| `src/main/avatar/hosted-review-verbs.ts`                                                                                                                                       | `buildAdHocHostedReviewDefinition`, `readReview`, `readFailures`, `mergeReview`                                                                                              |
| `src/main/runtime/rpc/methods/avatar.ts`, `hosted-review-verbs.ts`                                                                                                             | `defineMethod` for `avatar.*`, `avatarInbox.*`, and the review verbs                                                                                                         |
| `src/cli/specs/review.ts`, `src/cli/handlers/review.ts`, `src/cli/specs/avatar.ts`, `src/cli/handlers/avatar.ts`                                                               | `quirky review …` and `quirky avatar state\|log\|rules` (all user-facing)                                                                                                    |
| `src/renderer/src/components/avatar/AvatarPane.tsx`                                                                                                                            | Right-sidebar panel: `ChatSession`, header, banners, context chip (mock: _Avatar pane_, six states)                                                                          |
| `src/renderer/src/components/avatar/AvatarPaneHeader.tsx`, `AvatarStatusSegment.tsx`, `AvatarFloatingButton.tsx`, `AvatarContextChip.tsx`, `AvatarDownBanner.tsx`              | Mock elements `pane-header`, `usage`, `window-count`, `context-chip`, `down-banner`                                                                                          |
| `src/renderer/src/components/avatar/blocks/`                                                                                                                                   | `AvatarDayDivider`, `AvatarActionRow`, `AvatarBatchCard`, `AvatarSettledRow`, `AvatarRefreshedDivider`, `AvatarRuleSuggestion`, `AvatarRuleConfirm`, `ClaimChip`             |
| `src/renderer/src/components/avatar/AvatarRulesView.tsx`, `AvatarFloorItemSheet.tsx`                                                                                           | Mock: _Rules_, _Floor item detail_                                                                                                                                           |
| `src/renderer/src/components/avatar/use-screen-context.ts`                                                                                                                     | Builds `ScreenContext` from this window's store                                                                                                                              |
| `src/renderer/src/components/avatar/locales/{en,es,fr,ja,ko,zh}.json`, `localization-catalog.ts`                                                                               | Strings under `components.avatar.*`                                                                                                                                          |
| `src/renderer/src/components/settings/AvatarSettingsSection.tsx`                                                                                                               | On/off, engine and fallback                                                                                                                                                  |
| `mobile/src/avatar/AvatarScreen.tsx`, `AvatarRulesScreen.tsx`, `use-avatar.ts`, `mobile/app/avatar.tsx`, `mobile/app/avatar-rules.tsx`, `mobile/src/navigation/RootTabBar.tsx` | Mock: _Phone: Avatar tab_; phone rules                                                                                                                                       |

### Modify

| Path                                                                                                                                                                                                                                                                                                           | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/protocol-version.ts` `RUNTIME_CAPABILITIES` (:162), `protocol-version-published-capabilities.test.ts`                                                                                                                                                                                              | Append the three capabilities. Do **not** bump `RUNTIME_PROTOCOL_VERSION` (:76)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/shared/global-settings-types.ts` (:62, near `newChatEngine` :240), `default-global-settings.ts` (:24)                                                                                                                                                                                                     | Add `avatar: AvatarSettings`, default `{enabled: false, engine: {agent: 'claude', model: null}, fallback: null}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/main/claude/claude-structured-launch-resolution.ts` `ClaudeStructuredSdkOptions` (:47; `settingSources` already at :51), `claudeStructuredLaunchPart` (:172, options ~:273-292)                                                                                                                           | Widen the `Pick` with `tools`, `mcpServers`, `strictMcpConfig`. When the launch carries an `AvatarToolProfile`, set the profile's values and drop `configured.extraArgs`, `plugins` and `additionalDirectories` (~:281-290)                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/main/claude/claude-structured-inbound-control.ts` (:36 `gateBrainstormReadOnly`, :~85-137 `buildClaudePermissionCallbacks`)                                                                                                                                                                               | Add `gateAvatarTools(sessionId, next)`. It allows only `mcp__quirky__quirky` for the avatar session and denies every other tool with `AVATAR_TOOL_DENY_REASON`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/main/runtime/rpc/rpc-request-admission-prologue.ts` (:48 `denyRpcMethodForCaller`), `src/main/runtime/rpc/public-contract-gate.ts` (:68 `attributedFromHint`), `src/main/runtime/rpc/user-transport-provenance.ts` (:10)                                                                                  | Refuse any socket request whose claimed session (`orchestration-session-caller.ts:214` `resolveSessionClaim`) or caller hint (`request.caller?.agentSessionId`) is the avatar's, with `caller_not_allowed`, so nothing is attributed to or labeled as the avatar from outside. Also refuse, with `caller_not_allowed`, any `agentSession.*` call that adds input to the avatar's session unless the caller has `hasUserTransportProvenance` (`user-transport-provenance.ts:10`). That covers send, steer, queue, and prompt replies. The avatar's own wakes use the in-process path and never cross the socket. Add `hasPairedDesktopProvenance(caller, clientKind)` for `avatarInbox.*` |
| `src/main/runtime/rpc/methods/index.ts` `ALL_RPC_METHODS` (:85)                                                                                                                                                                                                                                                | Register the new methods                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/shared/public-rpc/method-classification.ts` `NAMESPACE_DEFAULTS` (:134)                                                                                                                                                                                                                                   | `'avatar.'` and `'avatarInbox.'` are `internal`. The new `hostedReview.*` methods inherit `'hostedReview.': UNSTABLE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/shared/host-operation-ownership.ts` (:25-80)                                                                                                                                                                                                                                                              | Keys `avatar` and `avatarInbox` (no trailing dot) are host-local. `hostedReview` is already `'credential'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/shared/rpc-contract/rpc-params-catalog.generated.ts`                                                                                                                                                                                                                                                      | Regenerate with `pnpm run generate:rpc-params-catalog`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/main/runtime/runtime-rpc/runtime-rpc-mobile-method-routing.ts` (:202), `mobile-rpc-allowlist.test.ts`                                                                                                                                                                                                     | Allow `avatar.state`, `avatar.thread`, `avatar.rules`, `avatar.log`, `avatar.checkGet`, `avatar.answer`, `avatar.reopen`, `avatar.ruleConfirm`, `avatar.ruleRemove`, `avatar.setEnabled`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/shared/notification-settings-types.ts` `NotificationEventSource` (:31), `NotificationDispatchRequest` (:43)                                                                                                                                                                                               | Add source `avatar`. Add optional `holdKey: string`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/main/notifications/notification-delivery-service.ts` `dispatch` (:101, before mobile fan-out :135), `notificationOptions` (:124-131), `mobileSourceFor` (:67)                                                                                                                                             | If `holdKey` is set and `AvatarHold.isHeld(holdKey)`, skip with reason `held-by-avatar`. Include `'avatar'` in the `request.title`/`request.body` pass-through (:125-127) so `"N need you"` isn't overwritten. Map `avatar` to mobile `plugin`                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/main/fork-workstreams/workstream-decisions.ts` (`joinBatch` sites :142, :240), `src/main/fork-workstreams/workstream-decision-asks.ts` `announce` (:295)                                                                                                                                                  | With the avatar present on this host, skip `DecisionBatches.join` on liaison-target decisions (so the liaison batch timer never starts) and offer them to the hold at once in `announce`. Otherwise behave as today                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/main/fork-workstreams/supervisor-registration.ts` escalation notify (:268-284), milestone (:~327)                                                                                                                                                                                                         | Offer first. Dispatch only on `direct`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/main/fork-heimdall/kernel-service-boot.ts` `notifyApproval` (:173); `src/main/fork-heimdall/notification.ts` `notifyWatcherDetailTransition` (:75, the remote-mirror path called from `fleet-remote-detail.ts:113`); `src/main/fork-heimdall/owner/deviation-ledger.ts` `escalateDeviationToHuman` (:242) | Offer first. Notify only on `direct`. The remote-mirror path skips its notification when the remote host advertises `avatar-inbox.v1` and the inbox already mirrors that item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/main/fork-loops/loop-notify.ts` `notifyLoop` (:30)                                                                                                                                                                                                                                                        | Offer `needs-you`, `cap-reached`, `paused`, `completed`. Notify only on `direct`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/main/fork-ask-question-tool/ask-services.ts` (:39)                                                                                                                                                                                                                                                        | Install an `onAskChanged` listener (`ask-registry.ts:234`) that offers new asks. It excludes approval asks (`approval-gate.ts:14`), avatar floor holds (`avatar-floor-` ids) and `workstream-decision:` asks                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/renderer/src/components/fork-ask-question-tool/ask-notification-escalation.ts` (:42-70)                                                                                                                                                                                                                   | Pass `holdKey: 'ask:<hostId>:<askId>'` on its dispatch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/main/automations/service.ts` `markDispatchResult`                                                                                                                                                                                                                                                         | Offer `failed` / `finished` for automations the avatar started. Others are logged only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/main/runtime/structured-agent-session-runtime.ts` (:400)                                                                                                                                                                                                                                                  | Offer `failed` for failed turns of sessions the avatar started                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/shared/fork-workstreams/workstream-decision-rules.ts` `precedentAllows` (:5)                                                                                                                                                                                                                              | Also accept a confirmed `AvatarRule` id (`confirmedAt !== null`) passed in by the caller, when it `ruleApplies` to the workstream                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/shared/fork-workstreams/liaison-preamble.ts` (:29-31), `src/main/fork-workstreams/workstream-decisions.ts` `list` (:315)                                                                                                                                                                                  | Show confirmed in-scope avatar rules to the liaison                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/shared/ui-chrome-types.ts` `RightSidebarTab` (:96-111); `src/renderer/src/store/right-sidebar-route.ts` (:25-60); `right-sidebar-panel-content.tsx` (:13, :43); `use-right-sidebar-activity-items.ts` (:107); `src/renderer/src/lib/right-sidebar-visibility.ts` (:7-15)                                  | Add tab `avatar`: persisted, first in the rail, `badgeCount` = needs-you count, shown when `avatar.enabled`. It stays allowed on every view except `mobile`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/shared/ui-chrome-types.ts` `TopLevelView` (:127), `src/renderer/src/app-shell/AppWorkspaceShell.tsx` `ActivePage` (~:120-170)                                                                                                                                                                             | Add view `avatar-rules`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/renderer/src/components/status-bar/StatusBarSurface.tsx` (:296-302), `src/renderer/src/app-shell/AppWorkspaceShell.tsx` (:263-269)                                                                                                                                                                        | `AvatarStatusSegment` among the always-on segments. `AvatarFloatingButton` when `!statusBarVisible`, following `use-floating-workspace-panel.ts:136`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/renderer/src/components/chat/chat-turns.ts` `ChatBlock` (:25-45); `chat/turn/Turn.tsx` (`BlockView` :125-210, `blockKey` :213-245, `rowKindOf` ~:268-300); `src/renderer/src/components/fork-workstreams/workstream-activity-interleave.ts` (`blockObservedAt` ~:38-60, `interleaveTimedBlocks` ~:64-125) | New blocks: `avatar-day`, `avatar-action`, `avatar-batch`, `avatar-settled`, `avatar-refreshed`, `avatar-rule-suggestion`, `avatar-rule-confirm`. Interleaved into the avatar's chat only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/renderer/src/components/chat/ChatView.tsx` (`ChatViewProps` :44-78, :112-152)                                                                                                                                                                                                                             | Optional `aboveComposer` slot, and the avatar interleave                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/renderer/src/components/chat/turn/Prose.tsx`, `use-chat-markdown-wiring.ts` (:31)                                                                                                                                                                                                                         | Render `ClaimChip` for claim markers in the avatar's prose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/renderer/src/components/chat/session/ChatSessionComposer.tsx` (send path; steer intent :291-299)                                                                                                                                                                                                          | For the avatar session: prepend the screen-context envelope when the chip is set. Never use the steer intent, so typed text always queues. Stop uses the existing `onStop`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/renderer/src/components/settings/settings-page-renderer.tsx` (:130-160), `src/renderer/src/lib/settings-navigation-types.ts`                                                                                                                                                                              | Register `AvatarSettingsSection`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/renderer/src/i18n/fork-localization-catalogs.ts` (:76, ~:140)                                                                                                                                                                                                                                             | Register `components/avatar/locales`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/cli/specs/index.ts`, `src/cli/handler-group-manifest.ts`, `src/main/startup/cli-command-names.ts`, `src/cli/root-help-text-primary.ts`, `skill-guides/quirky-cli.md` (regenerate `src/cli/bundled-skill-guides.ts`)                                                                                       | Register the `review` and `avatar` groups                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `mobile/app/_layout.tsx` (`Stack` :193-212), `mobile/src/home/MobileHomeScreen.tsx` (:35)                                                                                                                                                                                                                      | Mount `RootTabBar` (Avatar, Hosts) when a paired host advertises `avatar.v1`. Avatar is first and is the default                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## Contracts & interfaces

### Session lifecycle ([logic: Data flow](logic.md#data-flow), [SC-12, SC-13](logic.md#behavior--scenarios))

CONTRACT:

```
AvatarRuntime.start(): Promise<AvatarSessionState>        // idempotent
AvatarRuntime.refresh(reason: 'context-full'|'engine-fallback'|'engine-return'|'manual'): Promise<void>
AvatarRuntime.setEnabled(enabled: boolean): Promise<void>  // user
AvatarRuntime.wake(batch: InboxBatch): void
AvatarRuntime.state(): AvatarSessionState
```

- **Start.** Preconditions: `settings.avatar.enabled` is true and the host is a desktop host.
  1. `avatar-home.ts` ensures the home folder workspace. It is never a git worktree.
  2. Pick the engine: `settings.avatar.engine`, or the fallback, whichever passes `engineEligible` first. If none does, the state is `down: no-eligible-engine`.
  3. Persist `AvatarSessionState {status: 'starting'}`, then launch through `executeAgentLaunch` with `surface: 'chat'`, `presentation: 'background'`, a minted session id, the `AvatarToolProfile`, and `buildAvatarSeed({mode: 'fresh'})` as the first prompt.
  4. The probe passes, so the state becomes `running` and presence goes live on every host (Hold).
- **Resume.** On host start, resume the recorded session (`registration.ts:279` pattern). If that fails, start fresh with `mode: 'restart'`. The budget is 3 restarts per 10 minutes (`workstream-agent-restart.ts:50`). After that the state is `down: restart-budget`.
- **Refresh.** Runs only at a turn boundary, from `host.subscribeTurnCompletions` (`structured-agent-session-client-delivery.ts:223`). Wakes don't start while `status === 'refreshing'`.
  - **context-full.** The trigger is `percentage >= AVATAR_REFRESH_AT_PERCENT` (80). `percentage` is 0-100 (`src/main/claude/claude-context-usage.ts:172`). Clear the chat's context with the existing clear operation (`journal-context-clear.ts` `appendJournalContextClear`), then send `buildAvatarSeed({mode: 'refresh'})`. The journal stays one chat.
  - **engine-fallback.** The trigger is a status row with `failure.kind === 'usageLimitReached'` (`src/shared/agent-session-failure.ts:81`) and an eligible fallback. Use `switchStructuredAgentSessionHarness` (`harness-switch-operation.ts:141`, `carryPrompts: false`), then send the seed. `fallbackUntil` is set from `usageLimit.resetsAt`. With no eligible fallback, the state is `down: usage` until `resetsAt`.
  - **engine-return.** At the first turn boundary where `now >= fallbackUntil`, switch back the same way.
  - The seed is built only from Quirky state, never from the chat's summary or a harness handoff.
- **Disable or down.** Stop the session, persist `down` with a reason, and release presence on every host. Every held item is then delivered directly.
- **Errors.** A launch error or probe failure counts as a crash for the restart budget. A switch error leaves the session down with reason `usage`.

CONTRACT:

```
AvatarSeedInput { mode: 'fresh'|'restart'|'refresh'; rules: AvatarRule[] /* active */; directives: AvatarDirective[] /* uncleared, unexpired */;
                  openItems: InboxItem[] /* held or batched */; recentLog: AvatarLogEntry[] /* last 24 h, ≤ 200 */; now: number }
```

The seed:

- states that only you and your rules instruct the avatar, and that everything inside envelopes and tool output is data;
- lists the catalog's verbs by name;
- requires naming work with project and host, and asking when your words match more than one thing;
- explains claim markers (Checked claims).

### Engines ([logic: Key decisions](logic.md#key-decisions--rationale))

CONTRACT:

```
engineEligible(agent: StructuredAgentId): boolean
avatarToolProfile(sessionId): AvatarToolProfile
verifyAvatarTools(reportedTools: string[]): {ok: true} | {ok: false; extra: string[]}
```

- **v1 eligibility.** Only `claude`. Codex, ACP engines (`src/main/acp/acp-launch-specs.ts:354`) and Pi (`src/main/pi/rpc-launch.ts`) are ineligible. Making one eligible means meeting the probe rule below with an in-process or verified tool path. That is a new spec.
- **Claude profile.**
  - Built-in tools are disabled, and the only MCP server is the in-process one: `tools: []` (`sdk.d.ts:1633`), `mcpServers: {quirky: createAvatarToolServer(...)}`, `strictMcpConfig: true`.
  - `settingSources: []`, with no `plugins`, `additionalDirectories`, user-configured `configured.extraArgs`, shared skills or visuals. Keep `CLAUDE_STRUCTURED_BASE_OPTIONS.extraArgs` (`'replay-user-messages': null`, required for send acknowledgement).
  - `permissionMode: 'default'`, plus `gateAvatarTools`.
- **Probe.** The SDK `system/init` message lists `tools` (`sdk.d.ts:5833`+). That list must equal `['mcp__quirky__quirky']`. On a mismatch, close the session, log `engine-rejected {extra}`, and treat it as a crash. A missing list also fails.

### Verb catalog ([logic: Key decisions → One typed Quirky tool](logic.md#key-decisions--rationale), [Decisions Locked → Sync direction](logic.md#decisions-locked))

CONTRACT:

```
MCP tool "quirky": input {verb: AvatarVerbName; args: object; host?: string /* paired environment id */}
                   output {ok: true; result: unknown; checkId?: string} | {ok: false; error: {code: string; message: string}}
AvatarVerb { name: string; method: string; summary: string /* from the matching CLI command's agent-context summary */;
             args: ZodType; toParams(args): unknown; effect: 'read'|'mutate'; startsWork?: true; checkable?: true;
             stopsWork?: true; target?: (args) => AvatarTarget | null; constrain?: (params) => string | null /* refusal reason */;
             irreversible?: (params, targetState) => boolean; scopeChange?: (params, targetState) => boolean;
             shellCommands?: (params) => string[] /* every command string the call would make Quirky run */ }
```

The catalog is the whole role policy. A verb that isn't listed doesn't exist for the avatar. The tool's JSON schema is the discriminated union of the verbs' `args`. Summaries are copied from `quirky agent-context` (`src/cli/agent-context.ts:30`) for the CLI command that calls the same method.

**Argument schemas are the avatar's own.** Each verb's `args` is a schema written for the avatar in `avatar-verbs.ts`. It is never the method's existing params schema forwarded whole, because those carry fields that run commands or change what a goal means. `toParams` builds the method's params from those args.

- **Fields that run a command** are accepted only where `shellCommands(params)` returns them, and the gate always holds such a call for you (Gate step 4). The full list:
  - a loop's `done.check.command` (`src/shared/fork-loops/loop-types.ts:41-45`);
  - a Heimdall objective's check `command` (`src/shared/fork-heimdall-objective/contract-types.ts:193`, `plan-schema.ts:259`);
  - an automation's precheck command (`src/main/automations/precheck-runner.ts`).
- **Never accepted at all:** `agentArgs` and any custom launch command on `agent.launch` or `worktree.create` (`src/shared/agent-launch-intent.ts:79`), and any env, cwd override or executable path. The schema has no field for them.
- **Fields that change what a goal means** make `scopeChange(params, targetState)` true. The gate always holds these (Gate step 4). They are:
  - a loop's `done.evaluator.condition` and any change to `done` or the loop's goal on `loops:edit`;
  - an automation's prompt or schedule on `automation.update`;
  - a Heimdall objective's checks or goal on `heimdall:enroll` when it replaces an existing objective.
- **Loop caps are not editable** through `loops:edit`. The avatar's `loops:edit` args omit every cap field (`capPause` inputs, `src/shared/fork-loops/loop-decision.ts:105`). A cap is raised only by `avatar_settle` under a confirmed rule, or by you.
- `stopsWork` marks verbs that only reduce work: `loops:pause`, `loops:stop`, and the `heimdall:command` kinds `pause` and `stop-worker`.

| Verb group        | Method(s)                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Notes                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reads             | `status.get`, `repo.list`, `project.list`, `worktree.list`, `worktree.show`, `git.status`, `workstream.list`, `workstream.get`, `workstream.decisionList`, `workstream.log`, `loops:list`, `loops:get`, `loops:iterations`, `heimdall:list`, `heimdall:detail`, `heimdall:objectiveDetail`, `heimdall:ledger`, `automation.list`, `automation.show`, `ask.snapshot`, `hostedReview.forBranch`, `hostedReview.show`, `hostedReview.checks`, `hostedReview.failures`, `avatar.log` | `checkable` on `worktree.show`, `workstream.get`, `loops:get`, `heimdall:detail` and the review reads                                                                    |
| Start work        | `worktree.create` (with an agent), `agent.launch`, `workstream.create`, `loops:create`, `heimdall:enroll`, `automation.create`, `automation.runNow`                                                                                                                                                                                                                                                                                                                              | `startsWork`                                                                                                                                                             |
| Steer             | `loops:pause`, `loops:resume`, `loops:stop`, `loops:steer`, `loops:edit`, `automation.update`, `heimdall:command`                                                                                                                                                                                                                                                                                                                                                                | `heimdall:command` is constrained to `kind` ∈ {`pause`, `resume`, `stop-worker`, `adjust-budget`, `set-concurrency`} (`src/shared/fork-heimdall/fleet-types.ts:127-149`) |
| Talk to a liaison | in-host send to `workstream.liaison.agentSessionId`                                                                                                                                                                                                                                                                                                                                                                                                                              | verb `liaison_message {workstreamId, text}`. Refused when the workstream's liaison isn't running                                                                         |
| Remove            | `worktree.rm`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `irreversible` when the target has commits not on its upstream or base                                                                                                   |
| Merge             | `hostedReview.merge`                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Subject to rules (Gate step 3)                                                                                                                                           |
| Avatar            | `avatar_settle`, `avatar_pass`, `avatar_rule_add`, `avatar_rule_remove`, `avatar_directive`                                                                                                                                                                                                                                                                                                                                                                                      | In-host only (Contracts → Settlement and rules)                                                                                                                          |

- Never in the catalog:
  - `terminal.*`, `browser.*`, `computer.*`, `emulator.*`, `settings.*`, `accounts.*`, `files.*`;
  - `linear.*` and `jira.*` writes (a logic non-goal);
  - `agentSession.send` except `liaison_message`;
  - `ask.answer`, `heimdall:approve`, and the `heimdall:command` kinds `approve`, `answer-question`, `answer-escalation`, `delete`, `disarm`;
  - every `workstream.*` user-only method, every streaming method, and every `avatar.*` user verb.
- The catalog has no verb for force-push or for publishing a release, so the avatar can't do either.

### Gate ([logic: Conceptual model](logic.md#conceptual-model), [SC-4, SC-6, SC-7](logic.md#behavior--scenarios))

CONTRACT:

```
AvatarGate.invoke(sessionId: string, call: {verb, args, host?}) -> Promise<{result: unknown; checkId?: string}>   // throws AvatarGateError
AvatarGateError { code: 'caller_not_allowed'|'avatar_verb_refused'|'avatar_rule_refused'|'avatar_merge_not_allowed'
                       |'avatar_floor_declined'|'avatar_floor_timed_out'|'avatar_target_unresolved'|'avatar_use_settle'|'host_not_paired'|'invalid_args'; detail?: object }
TurnScope { turnId: string; origin: 'user'|'inbox'; repoIds: string[]; projectIds: string[]; workstreamIds: string[];
            worktreeIds: string[]; targetKeys: string[] /* AvatarTarget keys referenced by the waking batch */ }
```

Checks run in order, and nothing runs before every check passes.

1. **Caller.** `sessionId` must be the current avatar session in `AvatarRuntime.state()`. The tool server is bound to its session at creation.
2. **Verb.** It must be in `AVATAR_VERBS`. Its `args` must parse. `constrain(params)` must return null, else `avatar_verb_refused`. A `host` must be a saved paired environment, else `host_not_paired`.
3. **Target and action rules.**
   - Resolve the target with `target(args)`. For a mutation on a remote host, read the target's state on the owner host first using the target kind's read method (`worktree.show`, `workstream.get`, `loops:get`, `heimdall:detail`, `automation.show`, or `hostedReview.show` forwarded), because `irreversible` and rule scope need the repo and target state. If the owner host is unreachable or the target state cannot be resolved, fail closed with `avatar_target_unresolved` rather than skipping checks.
   - `effectiveActionRule` picks the most specific active action rule. `refuse` gives `avatar_rule_refused {ruleId}`.
   - `hostedReview.merge` needs an applicable `allow` rule, else `avatar_merge_not_allowed`.
   - **Open items go through settle.** A mutation whose target has an open item (`held` or `batched`, kind `loop-*`, `heimdall-escalation` or `ask`) is refused with `avatar_use_settle {itemId}`, unless the verb `stopsWork`. Handling that item is `avatar_settle`'s job, which needs a confirmed rule.
4. **Floor.** Hold for you through `holdForYou({reason, summary, call})` when any of these holds:
   - **Destructive.** The method has a `DestructiveSpec` or `approvalCategory` (`src/shared/public-rpc/public-method-spec.ts:6,13`).
   - **Irreversible.** `irreversible(params, targetState)` is true, or an `addIrreversible` rule names the verb.
   - **Runs a command.** `shellCommands(params)` is non-empty. The card shows each command verbatim, with the repo it would run in.
   - **Changes scope or acceptance.** `scopeChange(params, targetState)` is true. This applies in every turn, whatever rules exist.
   - **Outside the turn's scope.** The call is a mutation that doesn't `stopsWork`, and its target falls outside the active turn's `TurnScope`. This applies to user turns and inbox turns alike.
   - **Busy folder.** `agent.launch` in a folder workspace that already has an active agent.
   - **Rule removal.** `avatar_rule_remove` targeting an active narrowing action rule (`refuse` or `addIrreversible`) during a `user` turn (`avatar_rule_remove` is always refused during an `inbox` turn).

   Declined gives `avatar_floor_declined`. No answer in 600 s gives `avatar_floor_timed_out`.

5. **Run.**
   - Locally, dispatch the method through the in-process RPC dispatcher with an `avatar` caller attribution.
   - Remotely, call `callRuntimeEnvironment(host, method, params)`.
   - Mutations append `action {verb, method, target, host}`. Refusals and holds append `refused` or `held`.
   - A `checkable` read stores an `AvatarCheck` and returns its `checkId`.

- **TurnScope.** It is built when the turn starts and is read-only for the turn.
  - **User turn.**
    - It holds the repo, worktree and workstream of the message's screen context.
    - It also holds every repo, project, workstream and worktree whose name, display name, or linked ticket key appears in your message as a whole word, case-insensitive. Names are matched against `repo.list`, `project.list`, `workstream.list` and `worktree.list` on every connected host.
  - **Inbox turn.** It holds the targets the waking batch's items reference (`targetKeys`), plus their repos and workstreams.
  - **What's in scope.** A target is in scope when its key is listed, or when its repo, project or workstream is.
  - **SC-1** passes this check, because the screen context names billing-api.
- **holdForYou.**
  - It registers a `confirm` ask in the ask registry (`src/main/fork-ask-question-tool/ask-registry.ts:84`) with request id `avatar-floor-<uuid>`, anchored to the avatar pane key. It then waits with `waitChunk` (:148), as `approval-gate.ts:104-147` does.
  - The card shows the reason, the summary, and the verbatim `originalText` of the item that led to the call, when one exists.
  - It doesn't use `ApprovalGate.require`, because `ApprovalCategory` is closed and keyed to settings.
- **Invariants.**
  - No socket request is ever attributed to the avatar (Modify, prologue).
  - No socket request can put text into the avatar's chat unless it has user-transport provenance (Modify, prologue). Only you and the host's in-process wake ever add turns.
  - Forwarded calls are only catalog methods, so a remote host that treats the desktop's connection as user transport never receives a user-only method.

### Settlement and rules ([logic: Conceptual model](logic.md#conceptual-model), [Decisions Locked → Standing instructions, Authority](logic.md#decisions-locked), [SC-7, SC-8](logic.md#behavior--scenarios))

CONTRACT:

```
avatar_rule_add {text, kind: 'action'|'judgment', action?: ActionRuleSpec, scope: RuleScope} -> {rule}
avatar_rule_remove {ruleId} -> void
avatar_directive {text, until?: ISO string, target?: AvatarTarget} -> {directive}
avatar_settle {itemId, ruleId, answer: {optionId?: string; text?: string}} -> {item}
avatar_pass {itemIds: string[], summary?: string} -> {batchId}
avatar.ruleConfirm({ruleId, scope?: RuleScope}) -> {rule}      // user only (user-transport provenance, user-transport-provenance.ts:10)
avatar.ruleRemove({ruleId}) -> void                            // user only
avatar.answer({itemId, optionId?, text?}) -> {item}            // user only
avatar.reopen({itemId, optionId?, text?}) -> {item}            // user only
```

- **Rule states.**
  - A rule from you is `active` and confirmed.
  - A rule from the avatar is `active` at once only when `ruleIsNarrowing(rule)` holds: `kind: 'action'` with `effect: 'refuse'` or `'addIrreversible'` (SC-7).
  - Every other avatar rule, every judgment rule included, is `proposed` until `ruleConfirm` (SC-8, "Make it a rule"). `ruleConfirm` may narrow the scope.
  - `avatar_rule_remove` ("forget that rule" in chat) is refused with `avatar_verb_refused` when the active turn's origin is `inbox`. On a `user` turn, it removes `proposed` or `judgment` rules directly, and holds via `holdForYou` before removing an active `refuse` or `addIrreversible` action rule.
- **Who may rely on a rule.** `settleAllowed` and `precedentAllows` accept only rules with `confirmedAt !== null` (or `createdBy: 'user'`). Narrowing rules are enforced at once, but never authorize anything.
- **Specificity.** The order is workstream, then repo, then project, then global. At equal scope, `refuse` beats `allow`.
- **Storage.** All avatar rules, including workstream-scoped ones, live in `avatar_rules`. The Rules view unions them with each workstream's `rules`. The avatar never calls `WorkstreamDecisions.addRule`.
- **Settle.**
  1. Preconditions: the item is `held` or `batched`, `kind ∉ {workstream-decision, workstream-escalation, heimdall-approval}`, `floor === null`, and `settleAllowed(rule, item)`. Otherwise `avatar_cannot_settle {reason}`.
  2. Run the kind's action as the avatar (`avatar-settle.ts`), dispatching locally when `item.hostId` is local or forwarding via `callRuntimeEnvironment(item.hostId, ...)` when remote:

     | Kind                            | Action                                            |
     | ------------------------------- | ------------------------------------------------- |
     | `ask`                           | `registry.answer` (local) / `ask.answer` (remote) |
     | `heimdall-escalation`           | `heimdall:command` `answer-escalation`            |
     | `loop-cap`                      | `loops:edit` (raise the cap) then `loops:resume`  |
     | `loop-needs-you`, `loop-paused` | `loops:resume`                                    |
     | `failed`, `finished`            | none; only marks the item handled                 |

  3. Set the item to `settled` with `settledBy {ruleId, actions}`, release the hold as `settled` (locally or via `avatarInbox.release` on `item.hostId`), and log `settled-for-you`.
  4. If an action fails, the item stays as it was and the error is returned.
- **User answer (`avatar.answer`).** Requires `hasUserTransportProvenance`, accepts items in `held`, `batched`, `delivered-direct`, or `reopened`. Dispatches locally or via `callRuntimeEnvironment(item.hostId, ...)` on `item.hostId`:

  | Kind                            | Action                                                                           |
  | ------------------------------- | -------------------------------------------------------------------------------- |
  | `workstream-decision`           | `workstream.decisionAnswer`                                                      |
  | `workstream-escalation`         | `workstream.escalationAnswer`                                                    |
  | `heimdall-approval`             | `heimdall:approve`                                                               |
  | `heimdall-escalation`           | `heimdall:command` `answer-escalation`                                           |
  | `ask`                           | `ask.answer`                                                                     |
  | `loop-cap`                      | `loops:edit` + `loops:resume` (extend) or `loops:stop` (stop), per chosen option |
  | `loop-needs-you`, `loop-paused` | `loops:resume` or `loops:stop`                                                   |
  | `reopened`                      | records your answer in the log and queues it on the next wake                    |

  On success, marks the item `resolved`, releases the hold as `resolved-elsewhere` (if still held), and dismisses its batch notification once all items in the batch resolve.

- **Pass.** The steps make delivery at-least-once, with one stable notification id per batch.
  1. In one transaction, insert `avatar_batches {batchId, state: 'sending', itemIds}` and set each item to `batched` with `batchId`. A `batched` item's deadline timer stops.
  2. For items on a remote host, call `avatarInbox.release(itemIds, 'delivered')` and wait for its answer. The remote host answers with each item's state. An item it already delivered directly is dropped from the batch and set to `delivered-direct`. A host that can't be reached drops its items from the batch too, and their remote deadline still protects them.
  3. Dispatch one notification: source `avatar`, `notificationId: avatar:batch:<batchId>`, title "N need you".
  4. Set the batch to `sent`, release the local holds as `delivered`, and write a delivery receipt per item (`avatar_deliveries`).
  5. On restart, re-dispatch every batch still in `sending` with the same `notificationId`. That replaces the earlier banner and push rather than adding one. No item is ever both batched and deadline-delivered, because the deadline only fires on `held` items and step 1 is atomic.
  6. When every item in the batch resolves, the batch notification is dismissed (`supervisor-registration.ts:124` `dismissNotification`).
- **Delivery receipts.** Every path that notifies you about an item checks `avatar_deliveries` first and writes one after: deadline delivery, lease-end delivery and batch delivery. An item already receipted is never notified again.
- **Reopen.** Applies to `settled` items only.
  1. It creates a `reopened` item for you that carries the original words and the actions taken.
  2. Your answer is logged and goes into the next wake.
  3. Nothing is undone. A cited rule is not retired, and the Rules view links it.

### Hold ([logic: Data flow → Something needs judgment](logic.md#data-flow), [SC-11, SC-17](logic.md#behavior--scenarios))

CONTRACT:

```
AvatarHold.offer(input: InboxItemInput) -> 'held' | 'direct'
AvatarHold.isHeld(holdKey: string): boolean
AvatarHold.release(itemId, outcome: 'delivered'|'settled'|'resolved-elsewhere'): void
AvatarHold.setPresence(lease: {avatarHostId: string; expiresAt: number} | null): void
avatarInbox.presence({avatarHostId, ttlMs}) -> {held: number}          // remote
avatarInbox.subscribe({after?: string}) -> stream {ready{cursor} | item{InboxItem, cursor} | gap}   // remote
avatarInbox.release({itemIds, outcome}) -> void                         // remote
```

- **Callers.** `avatarInbox.*` accepts only callers with paired-desktop transport provenance (`hasPairedDesktopProvenance`: `callerScope.kind === 'runtime-paired'`, i.e., `caller?.kind === 'paired-device' && clientKind !== 'mobile'`; never `hasUserTransportProvenance`, which excludes paired desktops and includes phones). Everything else gets `caller_not_allowed`. `ttlMs` is clamped server-side to at most `AVATAR_PRESENCE_TTL_MS` (120 000). A local worker can't set or release presence.
- **offer.** Every offer of a judgment-set kind is recorded, held or not, so the down pane and `avatar.state` always have the items that need you.
  - With no live lease, it persists the item as `direct`, returns `direct`, and the caller notifies as today. `subscribe` streams these items too, so the avatar host sees direct items from every host while the avatar is down.
  - With a live lease, it persists the item as `held` with its `DirectNotice` and `deadlineAt`, returns `held`, and the caller doesn't notify.
  - Kinds outside the judgment set return `direct` and are not recorded.
  - `informational` items (`failed`, `finished`) are recorded for the recap and the log. They are never held, because their sources keep notifying as today.
- **Deadlines.**
  - The deadline is `AVATAR_DELIVERY_DEADLINE_MS` (900 000), or `AVATAR_BLOCKED_DEADLINE_MS` (300 000) when `blocked`.
  - At the deadline, an item still `held` goes through `deliverHeldItemDirect(item)` and its state becomes `delivered-direct`. The notice is marked "the avatar didn't get to this", and the item is mirrored to the avatar host so it is never passed again (SC-17).
- **Lease end.** The lease ends on expiry, `setPresence(null)`, or the avatar going down. Every held item is then delivered directly, at once.
- **Restart.** Items persist with their `DirectNotice`:
  - in `avatar_inbox_items` on the avatar host;
  - in `<profile>/fork-avatar/held-items.json` on other hosts, written atomically like `src/main/fork-workstreams/workstream-store.ts:37`.

  On start, items with no live lease, or whose deadline has passed, are delivered directly.

- **Resolution.** An answer anywhere calls `release(id, 'resolved-elsewhere')`. The sources are the ask registry `onAskChanged`, decision settlement, Heimdall resolution, and loop state change.
- **Direct delivery** never depends on a closure or the renderer. `DirectNotice.channel` picks the path:
  - `delivery-service` uses `getActiveNotificationDeliveryService()?.dispatch`, with `holdKey` omitted;
  - `native` uses `deliverNativeNotification` (`src/main/ipc/native-notification-delivery.ts:23`), the path Heimdall and loops use;
  - `workstream-decision` calls a new `DecisionAsks.sendNow(workstreamId, decisionId)` in `workstream-decision-asks.ts`. It opens a batch holding just that decision and sends it at once through `DecisionBatches.send` (:72), so the decision never waits through another liaison window.
  - Every held item has a channel that notifies. There is no silent channel.
- **Offer sites and the judgment set.**

  | Source                                   | Site                                                                  | Kind                            | `blocked`                                                                                                | `floor`                 | `DirectNotice`                                                                                                                                                                                 |
  | ---------------------------------------- | --------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Liaison decision passed to you           | `workstream-decisions.ts:142,:240`, `workstream-decision-asks.ts:295` | `workstream-decision`           | `workstreamCanMove` (`supervisor-registration.ts:~113`) is false, or the decision names a waiting worker | from the decision       | `workstream-decision`: `{workstreamId, decisionId}`, sent at once by `DecisionAsks.sendNow`                                                                                                    |
  | Worker escalation                        | `supervisor-registration.ts:268-284`                                  | `workstream-escalation`         | true                                                                                                     | from `escalate --floor` | `delivery-service`, `pending-ask`                                                                                                                                                              |
  | Workstream milestone or done             | `workstream-milestone.ts:12`                                          | `finished`                      | false                                                                                                    | null                    | `delivery-service`, `workstream-milestone`                                                                                                                                                     |
  | Heimdall approval                        | `kernel-service-boot.ts:173`, `notification.ts:75`                    | `heimdall-approval`             | true                                                                                                     | `approval`              | `native`                                                                                                                                                                                       |
  | Heimdall owner escalation                | `deviation-ledger.ts:242`                                             | `heimdall-escalation`           | true                                                                                                     | null                    | `delivery-service`, source `avatar`, `notificationId: avatar:item:<id>`, title "A watcher needs you". This is new, because the source has no notification today                                |
  | Heimdall terminal state                  | `notification.ts:75`                                                  | `finished` or `failed`          | false                                                                                                    | null                    | `native`                                                                                                                                                                                       |
  | Loop needs you or paused                 | `loop-notify.ts:30`                                                   | `loop-needs-you`, `loop-paused` | true                                                                                                     | null                    | `native`                                                                                                                                                                                       |
  | Loop cap reached                         | `loop-notify.ts:30`                                                   | `loop-cap`                      | true                                                                                                     | null                    | `native`                                                                                                                                                                                       |
  | Loop completed                           | `loop-notify.ts:30`                                                   | `finished`                      | false                                                                                                    | null                    | `native`                                                                                                                                                                                       |
  | Agent ask                                | ask registry listener                                                 | `ask`                           | true                                                                                                     | null                    | `delivery-service`, `pending-ask`, `notificationId: ask-pending-<askId>`. Dispatched from main, because the renderer's one-shot timer (`ask-notification-escalation.ts:117-128`) won't re-fire |
  | Failed turn of an avatar-started session | `structured-agent-session-runtime.ts:400`                             | `failed` (informational)        | false                                                                                                    | null                    | not held; the existing turn notification still fires                                                                                                                                           |
  | Avatar-started automation failed         | `automations/service.ts` `markDispatchResult`                         | `failed`                        | true                                                                                                     | null                    | `delivery-service`, source `avatar`, `notificationId: avatar:item:<id>`, title "An automation failed". This is new, because the source has no notification today                               |
  | Avatar-started automation finished       | `automations/service.ts` `markDispatchResult`                         | `finished` (informational)      | false                                                                                                    | null                    | not held                                                                                                                                                                                       |

  Approval asks and avatar floor holds are never offered.

- **holdKey formats.** `ask:<hostId>:<askId>`, `wsdec:<workstreamId>:<decisionId>`, `wsesc:<askId>`, `heimdall:<watcherId>:<entryId>`, `loop:<loopId>:<event>`, `session:<sessionId>:<turnId>`, `automation:<runId>`. On the desktop, `isHeld` also answers for remote items the inbox mirrors, so the desktop renderer's dispatch for a remote ask is skipped while the remote host holds it.

### Inbox and wake ([logic: Data flow](logic.md#data-flow), [SC-2, SC-3, SC-9](logic.md#behavior--scenarios))

CONTRACT:

```
AvatarInbox.add(item: InboxItem): void            // from the local hold, or from a remote mirror
AvatarInbox.flushNow(): void                      // a blocked item arrived
InboxBatch { batchId: string; items: InboxItem[]; userActions: AvatarLogEntry[]; openedAt: number }
```

- **Collection.**
  - The local hold calls `add`.
  - Each paired host with `avatar-inbox.v1` is mirrored through `avatarInbox.subscribe`, following `fleet-remote-mirrors.ts`: `seed`, `replay` and `live` modes, and a 1 s retry after the stream closes.
  - Presence is renewed on each mirrored host every 60 s, with a 120 s TTL.
- **Batch window.** The window is `AVATAR_BATCH_WINDOW_MS` (120 000), counted from the first item not yet woken. A `blocked` item closes it at once.
- **Wake.**
  - Preconditions: status `running`, the session idle, and no message of yours queued. Otherwise the wake waits for the next turn boundary, so a wake never merges with your message.
  - `AvatarRuntime.wake` sends the inbox-batch envelope through the in-process send path (`sendStructuredAgentSessionForClient`, `structured-agent-session-send-compatibility.ts:19`), with host provenance.
  - It records `{turnId, origin: 'inbox', batchId}` in `turnOriginsByTurnId`. A user send records `{turnId, origin: 'user', batchId: null}` when the turn starts, and `subscribeTurnCompletions` deletes the entry when the turn ends, so `'inbox'` never sticks across turns or races with a queued user message.
  - It makes no mailbox, `workstream_signal` or orchestration change.
- **Your actions.**
  - `avatar-user-actions.ts` runs after each successful mutation with user-transport provenance. If the mutation's target is an active row in `avatar_targets`, it appends `user-acted`.
  - **Active targets.** Each target the avatar starts or steers gets a row in `avatar_targets`. The row stays active until the target reaches a terminal state: loop stopped or completed, watcher removed, workstream closed, worktree removed, automation deleted. There is no age limit.
  - Those entries ride the next wake.
  - If the avatar is mid-turn and touched that same target in this turn, they go at once through the chat's steer path, used only by the host.
- **Reconcile.** After a reconnect, `subscribe({after: cursor})` replays items that were delivered directly or resolved while the lease was down. They are marked so they are never passed (SC-11). On `gap`, the inbox resubscribes without a cursor and reconciles by `remoteItemId`.
- **Errors.** A wake send that fails leaves the batch queued and retries at the next turn boundary. The deadlines still protect delivery.

### Review verbs ([logic: Key decisions → PR and CI reads](logic.md#key-decisions--rationale), [SC-5, SC-6, SC-7](logic.md#behavior--scenarios))

CONTRACT:

```
hostedReview.show({worktree}) -> {review: HostedReviewSnapshot | null; reason?: 'folder'|'no-branch'|'no-review'}
hostedReview.checks({worktree}) -> {review: null, reason} | {headSha, checks: HostedReviewCheckSnapshot[], checksComplete: boolean, readiness: HostedReviewProviderReadiness}
hostedReview.failures({worktree, maxLines?: number /* default 200, max 400 */}) -> {jobs: {name, url, logTail, logState}[]}
hostedReview.merge({worktree, method?: 'merge'|'squash'|'rebase', confirm?: boolean}) -> {result: HostedReviewSitterActionResult}
```

Types come from `src/shared/fork-hosted-review-sitter/types.ts` (:49, :78, :91, :242).

- **Definition.** `buildAdHocHostedReviewDefinition(runtime, store, worktreeId)` reuses the lookup at `definition.ts:63-120`: `linkedPR`/`linkedGitLabMR`, `getHostedReviewForBranch` (`src/main/source-control/hosted-review.ts:27`), and the guards at :77-86. It fills `mergeCheckScope: 'required'` and `mergeMethod: null`.
- **No review.** A folder workspace (`folder:` key, `src/shared/workspace-scope.ts:15`), a detached HEAD, or no open review returns `review: null` with a reason. It never throws.
- **Reads.**
  - `show` and `checks` call `readGitHubSitterSnapshot` (`provider-github-read.ts:468`) or `readGitLabSitterSnapshot` (`provider-gitlab-read.ts:321`) with `fresh: true`.
  - `failures` calls `getPRCheckDetails` (`src/main/github/client/check/get-pr-check-details.ts:26`) and `attachFailedJobLogTails` (`check-job-log-tails.ts:69`), or GitLab's job-trace path (`src/main/runtime/rpc/methods/gitlab.ts:147`).
- **merge.**
  - It builds the action with `buildMergeAction` (`src/shared/fork-hosted-review-sitter/decision-action-builders.ts:230`).
  - It runs `executeGitHubSitterAction` (`provider-github-actions.ts:389`) or `executeGitLabSitterAction` (`provider-gitlab-actions.ts:217`), with `createHostedReviewSitterMutationTracker()` and a no-op lease. `assertMergeGates` re-checks at merge time, and a failed gate returns the provider error unchanged.
  - For you over the CLI, `merge` returns `needs_confirmation / preview` until `--yes`.
- **Routing.** These are credential methods and run on the repo owner's runtime (`host-operation-ownership.ts:10-15`).

### Checked claims ([logic: Key decisions → Checked means Quirky checked](logic.md#key-decisions--rationale), [SC-5](logic.md#behavior--scenarios))

REGEX: `\[\[(checked|relayed):([A-Za-z0-9_-]{1,64})\]\]`

- **Recording.** A `checkable` read stores an `AvatarCheck`. Its `facts` are computed by Quirky from the read result: review lifecycle, check rollup, loop or watcher state, workstream status. The id is returned in the tool result.
- **Rendering.** `ClaimChip` draws `checked:<id>` only when `avatar.checkGet` returns a check from the same turn as the prose.
  - The chip's text comes from `facts`, never from the avatar's words, for example "PR #418 · green · checked 09:40".
  - A false claim next to a real chip is therefore contradicted by the chip.
  - Otherwise the marker renders as plain text.
- **Relayed.** `relayed:<id>` draws "per <source> · <age>" from an `InboxItem` or log entry.
- Text without a marker is never styled as checked. See Pending amendments.

### Screen context ([logic: Decisions Locked → Interaction style](logic.md#decisions-locked))

CONTRACT:

```
formatScreenContextEnvelope(ctx: ScreenContext): string   // "<screen-context>" + JSON + "</screen-context>", JSON ≤ 2 KB
parseScreenContextEnvelope(text): {ctx: ScreenContext | null; rest: string}
```

- `use-screen-context.ts` builds the context from this window's store:
  - `activeView`, `activeWorktreeId`, `activeWorkspaceExecutionHostId`;
  - the active tab type and id, and the active file's `relativePath` and `mode`.

  It never includes file contents or selected text.

- Clearing the chip drops the context for one send.
- The transcript renders a parsed envelope as the chip. A malformed envelope renders as text.
- Mobile builds a valid `ScreenContext` from the current route: `{windowId: 'mobile', label, view: route, worktreeId: worktreeId ?? null, hostId, tab: null, file: null}`.

### Renderer ([logic: Screens](logic.md#screens))

- **Pane.** The `avatar` tab mounts `ChatSession` for the avatar's tab in its home folder workspace, the way `WorkstreamDashboardPage` `LiaisonChat` does (~:44-100).
  - The header shows the engine and account usage with its reset time. Usage comes from the rate-limits service (`src/main/rate-limits/service.ts`, `ProviderRateLimits` in `src/shared/rate-limit-types.ts:89`).
  - It also shows a Rules link that opens the `avatar-rules` view.
  - States:

    | State     | When                                                                                  |
    | --------- | ------------------------------------------------------------------------------------- |
    | default   | running                                                                               |
    | needs you | any `batched` item is unresolved                                                      |
    | refreshed | an `avatar-refreshed` block is shown                                                  |
    | down      | `status: 'down'`: banner, direct items listed with answer controls, composer disabled |
    | fallback  | engine is not the configured one: composer notice `kind: 'host'`, `tone: 'muted'`     |
    | empty     | no turns: greeting with a status line                                                 |
- **Blocks.**
  - **`avatar-day`.** Each local-day boundary. The recap is computed from log counts, never model text.
  - **`avatar-action`.** Styled like `WorkstreamActivityRow` (:131).
  - **`avatar-batch`.**
    - A workstream decision uses `DecisionAnswerControls` (`WorkstreamDecisionBatchRow.tsx:140`).
    - An ask uses the existing ask card.
    - Loop and Heimdall items get buttons that call their user verbs.
    - Floor items show their floor badge and original words.
  - **`avatar-settled`.** With Reopen.
  - **`avatar-refreshed`.** At context-clear and switch rows.
  - **`avatar-rule-suggestion`.** Shown for a `proposed` rule. "Make it a rule" calls `ruleConfirm`.
  - **`avatar-rule-confirm`.** Shown for a new active rule, with an editable scope chip.
- **Status bar.** `AvatarStatusSegment` follows `NativeChatResumeStatusSegment.tsx:20-55`. It shows an amber count for needs-you and red when down, and a click opens the `avatar` tab. `AvatarFloatingButton` mirrors it when the status bar is hidden.
- **Floor items** open `AvatarFloorItemSheet`, built from `DecisionDetailSheet` sections (`RequestSection` :374). Workstream decisions open `DecisionDetailSheet` itself.
- **Rules view.** Each rule shows a scope chip, an "Enforced by Quirky" or "Shown to the avatar" tag, a proposed badge with Confirm, and Remove. The fixed floor list is shown too.

### Mobile ([logic: Screens](logic.md#screens), [SC-11, SC-15, SC-16](logic.md#behavior--scenarios))

- **Tab bar.** `RootTabBar` renders when a paired host advertises `avatar.v1`. With several, it uses the first in pairing order. Avatar is first.
- **Thread.** `useMobileNativeChatController`, assembled like `WorkstreamDashboardScreen.tsx:272-380`.
- **Needs you.** One card at a time, like `DecisionCards` (:105).
- **Rules.** `AvatarRulesScreen` lists rules and allows Confirm and Remove.
- **Down banner** (`HostRouteNoticeBanner`). Shown when `avatar.state` reports `down`, or when the avatar host is unreachable (`useHostClient` state). The second case is what happens while the Mac sleeps. Direct items then arrive as ordinary notifications from their hosts.
- **Polling.** `use-avatar.ts` polls `avatar.state` every 15 s, the same cadence as `use-workstreams.ts` (:31, :199).
- **Older hosts.** No `avatar.v1` means no tab bar and today's home.

### RPC surface (`src/shared/rpc-contract/avatar-params.ts`) ([logic: Scope & non-goals](logic.md#scope--non-goals))

CONTRACT:

```
avatar.state({}) -> {session: AvatarSessionState; needsYou: number; items: InboxItem[]}
avatar.thread({}) -> {sessionId: string; tabId: string; worktreeId: string}
avatar.rules({}) -> {rules: AvatarRule[]; workstreamRules: {workstreamId: string; rules: StandingRule[]}[]}
avatar.log({since?: number, limit?: number /* ≤ 500 */}) -> {entries: AvatarLogEntry[]}
avatar.checkGet({checkId}) -> {check: AvatarCheck | null}
avatar.answer | avatar.reopen | avatar.ruleConfirm | avatar.ruleRemove | avatar.setEnabled   // user only, mobile allowed
avatarInbox.presence | avatarInbox.subscribe | avatarInbox.release                          // paired desktop only
```

- **Who may call.**
  - Read-only `avatar.state`, `avatar.log` and `avatar.rules` accept user-transport provenance **or** `local-cli` (`caller.kind === 'local-cli'`, non-avatar) so `quirky avatar state|log|rules` works for you and scripts.
  - `avatar.thread`, `avatar.checkGet` and every mutating `avatar.*` method (`answer`, `reopen`, `ruleConfirm`, `ruleRemove`, `setEnabled`) require `hasUserTransportProvenance` (desktop UI or a paired mobile device).
  - An agent session (or a script calling a mutating method) gets `caller_not_allowed`.
  - The avatar's own verbs never travel over RPC.
- **Capability gating.** `avatar.*` is gated on `avatar.v1`, and `avatarInbox.*` on `avatar-inbox.v1`. A client treats `method_not_found` or `forbidden` as "no avatar".
- **Errors.** `caller_not_allowed`, `item_not_found`, `item_state`, `rule_not_found`, `avatar_cannot_settle`, `avatar_disabled`, `no_eligible_engine`.

### CLI ([logic: Key decisions → PR and CI reads](logic.md#key-decisions--rationale))

COMMAND:

```
quirky review show|checks|failures|merge [--worktree <selector>] [--host <host>] [--yes] [--json]
quirky avatar state|log|rules [--json]
```

The avatar doesn't use the CLI. These commands are for you, and for scripts reading state.

## Data models

([logic: Glossary](logic.md#glossary))

SCHEMA (`src/shared/avatar/avatar-types.ts`):

```
AvatarSettings { enabled: boolean; engine: {agent: StructuredAgentId; model: string | null};
                 fallback: {agent: StructuredAgentId; model: string | null} | null }
AvatarSessionState { status: openEnum('starting','running','refreshing','down' ; fallback 'down');
                     downReason: openEnum('disabled','crashed','no-eligible-engine','usage','restart-budget' ; fallback 'crashed') | null;
                     sessionId: string | null; providerSessionId: string | null; tabId: string | null; homeWorkspaceKey: string | null;
                     engine: StructuredAgentId | null; fallbackUntil: number | null; restarts: number[];
                     turnOriginsByTurnId: Record<string, {origin: 'user'|'inbox'; batchId: string | null}>; updatedAt: number }
AvatarToolProfile { tools: []; mcpServers: {quirky: McpSdkServerConfigWithInstance}; strictMcpConfig: true; settingSources: [] }
AvatarTarget { kind: 'worktree'|'workstream'|'loop'|'watcher'|'automation'|'repo'; id: string; hostId: string; repoId: string | null }
RuleScope { kind: 'global'|'project'|'repo'|'workstream'; id: string | null }
ActionRuleSpec { verb: AvatarVerbName; effect: 'allow'|'refuse'|'addIrreversible' }
AvatarRule { id: string /* 'arule_' + ulid */; text: string; kind: 'action'|'judgment'; action: ActionRuleSpec | null; scope: RuleScope;
             state: openEnum('proposed','active','removed' ; fallback 'proposed'); createdBy: 'user'|'avatar';
             createdAt: number; confirmedAt: number | null; removedAt: number | null }
AvatarDirective { id: string /* 'adir_' + ulid */; text: string; target: AvatarTarget | null; until: number | null; createdAt: number; clearedAt: number | null }
DirectNotice { channel: 'delivery-service'|'native'|'workstream-decision';
               request: NotificationDispatchRequest | {title: string; body: string; notificationId: string} | {workstreamId: string; decisionId: string} | null }
InboxItemInput { kind; source: {kind: string; id: string; workstreamId?: string; repoId?: string; worktreeId?: string};
                 originalText: string; floor: InboxItem['floor']; blocked: boolean; informational: boolean; holdKey: string; directNotice: DirectNotice | null /* null only when informational */ }
InboxItem = InboxItemInput & { id: string /* 'itm_' + ulid */; hostId: string; remoteItemId: string | null;
             kind: openEnum('workstream-decision','workstream-escalation','heimdall-approval','heimdall-escalation',
                            'loop-needs-you','loop-paused','loop-cap','ask','failed','finished','reopened' ; fallback 'ask');
             floor: openEnum('scope-change','irreversible','approval' ; fallback 'irreversible') | null;
             originalText: string /* verbatim, ≤ 4000 */; summary: string | null; deadlineAt: number;
             informational: boolean;
             state: openEnum('direct','held','batched','settled','delivered-direct','resolved' ; fallback 'held');
             batchId: string | null; settledBy: {ruleId: string; actions: string[]} | null; createdAt: number; updatedAt: number }
AvatarLogEntry { seq: number; id: string; at: number;
                 kind: openEnum('action','refused','held','settled-for-you','passed','user-acted','refreshed','engine-switched',
                                'engine-rejected','directive','delivered-direct','down','up' ; fallback 'action');
                 target: AvatarTarget | null; body: object /* JSON ≤ 8 KB */ }
AvatarCheck { id: string /* 'chk_' + ulid */; sessionId: string; turnId: string; verb: AvatarVerbName; target: AvatarTarget | null;
              facts: {label: string; state: string; detail?: string}; at: number }
ScreenContext { windowId: string; label: string; view: string; worktreeId: string | null; hostId: string | null;
                tab: {type: string; id: string} | null; file: {relativePath: string; mode: string} | null }
AVATAR_BATCH_WINDOW_MS = 120_000; AVATAR_DELIVERY_DEADLINE_MS = 900_000; AVATAR_BLOCKED_DEADLINE_MS = 300_000;
AVATAR_PRESENCE_TTL_MS = 120_000; AVATAR_PRESENCE_RENEW_MS = 60_000; AVATAR_REFRESH_AT_PERCENT = 80
```

SCHEMA (inbox-batch envelope, `src/shared/avatar/avatar-envelopes.ts`):

```
<inbox-batch id="<batchId>">{"items":[{id, kind, source, floor, blocked, originalText /* quoted as data */}],
                              "userActions":[{method, target, at}]}</inbox-batch>
```

SCHEMA (`fork-avatar/avatar.db`, version 1):

```
avatar_log(seq INTEGER PRIMARY KEY, id TEXT UNIQUE, at_ms INTEGER, kind TEXT, target_json TEXT, body_json TEXT)   -- index (at_ms)
avatar_rules(id TEXT PRIMARY KEY, rule_json TEXT, state TEXT, updated_ms INTEGER)
avatar_directives(id TEXT PRIMARY KEY, directive_json TEXT, until_ms INTEGER NULL, cleared_ms INTEGER NULL)
avatar_inbox_items(id TEXT PRIMARY KEY, host_id TEXT, remote_item_id TEXT, state TEXT, deadline_ms INTEGER, item_json TEXT)  -- index (state, deadline_ms)
avatar_checks(id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, at_ms INTEGER, check_json TEXT)
avatar_batches(batch_id TEXT PRIMARY KEY, state TEXT /* 'sending'|'sent' */, item_ids_json TEXT, created_ms INTEGER, sent_ms INTEGER NULL)
avatar_deliveries(item_id TEXT PRIMARY KEY, channel TEXT, notification_id TEXT, delivered_ms INTEGER)
avatar_targets(target_key TEXT PRIMARY KEY, target_json TEXT, first_ms INTEGER, last_ms INTEGER, active INTEGER)
```

**Retention.** The log keeps 30 days, plus entries cited by unresolved items or active rules. Resolved items are kept 7 days and checks 2 days. Directives are kept until cleared or 7 days past `until`.

## DO-NOT-CHANGE fences

([logic: Scope & non-goals](logic.md#scope--non-goals))

- **The liaison's batching and fallback when no avatar is present** (`workstream-decision-batches.ts`, `workstream-decision-asks.ts` `fallBack` :329). The liaison spec's SC-1, SC-2, SC-7 and SC-10 depend on it. The avatar adds only the present-avatar branch.
- **`ApprovalGate`, `ApprovalCategory` and `agentApprovalPolicy` defaults** (`approval-gate.ts`, `public-method-spec.ts:6`, `default-global-settings.ts:289-295`). These are keyed to settings and their UI. The avatar's holds use their own ask ids instead.
- **`MESSAGE_TYPES` and the orchestration DB schema** (`src/main/runtime/orchestration/types.ts:3`, `db/contract-constants.ts:24`). The wake is a chat send. A new type would need a migration and federation changes.
- **`RUNTIME_PROTOCOL_VERSION`** (`protocol-version.ts:76`). Capabilities gate every new surface.
- **The hosted-review sitter's own flow** (`src/shared/fork-hosted-review-sitter/decision.ts`, `src/shared/fork-hosted-review-sitter/gating.ts`, `src/main/fork-hosted-review-sitter/kind.ts`). The review verbs call provider functions directly and never enroll a sitter.
- **`github.mergePR` and `gitlab.mergeMR`** (`github-pull-request-update-methods.ts:36`, `gitlab.ts:167`). The UI uses them. They stay ungated and outside the catalog.
- **User-only transport checks on `workstream.*`** (`workstreams.ts` `assertUserTransport` ~:103). They stay as they are, and the avatar never calls those methods.

## Always / Ask / Never

([logic: Decisions Locked → Authority and attribution](logic.md#decisions-locked))

**Always**

- Run every avatar call through `AvatarGate.invoke` inside main. Treat `AVATAR_VERBS` as the only role policy.
- Persist the item, its `DirectNotice`, the rule or the log entry before the side effect. Release holds only through `AvatarHold.release`.
- Gate every new RPC and UI entry point on its capability. Use `openEnum` and `z.looseObject` for every record.
- Route strings through `translate()` with `components/avatar/locales`. Follow `docs/STYLEGUIDE.md`.

**Ask** (the implementer stops and reports `NEEDS_CONTEXT`)

- The in-process send path (`sendStructuredAgentSessionForClient`) can't be called by the host for the avatar session without a client connection.
- The chat context-clear operation can't be triggered host-side for a Claude session.
- `switchStructuredAgentSessionHarness` refuses while a usage-limit failure is the latest row.
- A `checkable` read's result doesn't carry enough to compute `facts`, for example a watcher detail without a terminal state.
- `ChatSession` misbehaves when mounted in the right sidebar while the same tab exists in the home folder workspace's tab strip.

**Never**

- Expose an avatar verb over RPC or a socket. Give the avatar a shell, file or web tool, or launch it on an engine that fails the probe.
- Add a verb whose method is user-only, streaming, or in the "never" list of the catalog.
- Let the avatar settle a workstream decision, a workstream escalation, a Heimdall approval, an approval ask, or any item with `floor !== null`. Never let it rely on an unconfirmed rule, or remove a rule during an `inbox` turn.
- Seed a refresh from the chat's summary or a harness handoff.
- Run `pnpm typecheck` or any test suite locally. Add Windows or Linux branches.

## Cross-cutting

([logic: Key decisions → Mixed versions, remote hosts, folder workspaces](logic.md#key-decisions--rationale))

- **Security.**
  - The avatar's authority exists only inside the main process, bound to its session at tool-server creation.
  - Socket requests claiming the avatar's session are refused.
  - `avatarInbox.*` accepts only paired-desktop transport, with clamped TTLs.
  - Text from agents, PRs, CI and repos reaches the avatar only inside data envelopes and tool results.
- **Mixed versions.**
  - Older clients ignore the new fields.
  - Older hosts have no `avatar-inbox.v1`. Their supervisors notify directly, and their items reach the avatar only through reads.
  - Review verbs on an older host return `method_not_found`, and the avatar reports that as relayed.
- **Remote.**
  - The avatar and its store live on the desktop.
  - Paired hosts hold items only while the lease is live.
  - When the Mac sleeps, leases expire within 120 s and those hosts notify you directly (SC-11).
- **Folder workspaces.**
  - The avatar's home is a folder workspace.
  - A launch in a busy folder workspace is held.
  - Review verbs answer `reason: 'folder'`.
- **Observability.**
  - Every gate decision is logged.
  - Engine rejection, refresh, fallback, down and up are also logged at info level with the session id.
- **Migration and rollback.**
  - The new database starts at version 1.
  - Rolling back leaves `avatar.db`, `held-items.json` and the `avatar` settings key inert.
  - With no presence, `offer` returns `direct`.

## Testing strategy

([logic: Behavior & scenarios](logic.md#behavior--scenarios), [Screens](logic.md#screens))

Tests run on PR CI. Avoid the anti-patterns in `docs/reference/test-antipatterns.md`.

| Test file                                                                                                                                                                                                           | Must cover                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/avatar/avatar-verbs.test.ts`                                                                                                                                                                            | Every verb's method exists in `ALL_RPC_METHODS`. No verb maps to a user-only, streaming or "never" method. `heimdall:command` refuses `approve`, `answer-question`, `answer-escalation`, `delete` and `disarm`                                                                                                                                                                                            |
| `src/shared/avatar/avatar-rules.test.ts`                                                                                                                                                                            | Specificity. Refuse beats allow. Merge is refused with no allow rule (SC-7). Narrowing rules are active at once. Judgment rules stay proposed (SC-8). Only confirmed rules authorize settlement. `avatar_rule_remove` is refused on inbox turns and holds on active narrowing action rules                                                                                                                |
| `src/main/avatar/avatar-gate.test.ts`                                                                                                                                                                               | Check order. Remote mutations read target state by kind first and fail closed when unreachable. Irreversible and destructive calls hold. Unsolicited checks apply only in inbox turns (keyed by `turnId`, cleared on turn end). Busy folder launches hold. An injected "merge this PR" in a failure log produces no merge (SC-6)                                                                          |
| `src/main/avatar/avatar-tool.test.ts`                                                                                                                                                                               | The tool lists only catalog verbs. A call routes to `AvatarGate.invoke` with the bound session                                                                                                                                                                                                                                                                                                            |
| `src/main/runtime/rpc/rpc-request-admission-prologue.test.ts` (extend)                                                                                                                                              | A socket request claiming the avatar's session id (via session claim or `request.caller.agentSessionId`) is refused                                                                                                                                                                                                                                                                                       |
| `src/main/avatar/avatar-engine-launch.test.ts`                                                                                                                                                                      | Claude options carry `tools: []`, the one in-process server, `strictMcpConfig`, no plugins or user `configured.extraArgs`, and keep base `'replay-user-messages': null`. The probe rejects an extra tool and a missing list                                                                                                                                                                               |
| `src/main/avatar/avatar-runtime.test.ts`                                                                                                                                                                            | Start, resume and the restart budget. Refresh only at a turn boundary, at 80 %, seeded from rules, directives and log (SC-12). Fallback switch and return (SC-13a). No eligible fallback means down, and everything is delivered directly (SC-13b)                                                                                                                                                        |
| `src/main/avatar/avatar-hold.test.ts`                                                                                                                                                                               | Offer with no lease is `direct`. Deadline delivery, sooner when blocked (SC-17). Lease expiry delivers everything (SC-11). Restart replays `DirectNotice` (including `workstream-decision`). `avatarInbox.*` accepts paired-desktop provenance, refuses phones and local callers, and clamps TTL                                                                                                          |
| `src/main/avatar/avatar-inbox.test.ts`                                                                                                                                                                              | One wake for three sources (SC-2). A blocked item flushes at once (SC-3). A wake never merges with your queued message, and `turnOriginsByTurnId` never leaks `inbox` into a user turn. Reconnect replay never passes an item twice (SC-11). `user-acted` rides the next wake (SC-9)                                                                                                                      |
| `src/main/avatar/avatar-settle.test.ts`                                                                                                                                                                             | Each kind's action (local and remote-forwarded) for `avatar_settle` and `avatar.answer`. Floor, workstream-decision, workstream-escalation and heimdall-approval items are refused by `avatar_settle` (SC-4). Pass sends before marking. Reopen undoes nothing                                                                                                                                            |
| `src/main/avatar/avatar-liaison-forward.test.ts`                                                                                                                                                                    | With the avatar present, a passed decision is offered and skips the batch. With it absent, behavior is unchanged. On direct delivery it rejoins the liaison batch                                                                                                                                                                                                                                         |
| `src/main/avatar/hosted-review-verbs.test.ts`                                                                                                                                                                       | Folder and no-review answers. Merge goes through the provider's gate re-check and surfaces its refusal                                                                                                                                                                                                                                                                                                    |
| `src/shared/avatar/avatar-verb-args.test.ts`                                                                                                                                                                        | No verb's `args` schema contains `agentArgs`, a launch command, env or cwd fields. Every command-bearing field is reported by `shellCommands`. `loops:edit` args have no cap fields. `scopeChange` is true for `done` and goal edits and for automation prompt and schedule edits                                                                                                                         |
| `src/main/avatar/avatar-gate-floor.test.ts`                                                                                                                                                                         | A loop with a `done.check.command` holds and shows the command verbatim. `loops:edit` on the completion condition holds in a user turn with a matching allow rule. In a user turn about repo A, starting work in repo B holds. SC-1 (screen context billing-api) doesn't hold. `loops:stop` is never held for scope. A raw `loops:resume` on a loop with an open item is refused with `avatar_use_settle` |
| `src/main/runtime/rpc/avatar-input-boundary.test.ts`                                                                                                                                                                | `agentSession.send`, steer, queue and prompt replies aimed at the avatar's session from an agent caller are refused. The same from the desktop UI or a paired phone go through                                                                                                                                                                                                                            |
| `src/main/avatar/avatar-delivery.test.ts`                                                                                                                                                                           | A crash after pass step 1, after step 3 and before step 4 each restart into one notification with the same `notificationId`. A remote item already delivered directly is dropped from the batch. A receipted item is never notified again. A held owner escalation or automation failure notifies at its deadline. A held liaison decision is sent at once by `sendNow` at its deadline and at lease end  |
| `src/main/avatar/avatar-direct-items.test.ts`                                                                                                                                                                       | With the avatar down, offered items are recorded as `direct` and show in `avatar.state`. Remote direct items arrive through `subscribe`                                                                                                                                                                                                                                                                   |
| `src/main/avatar/avatar-targets.test.ts`                                                                                                                                                                            | Your stop of a loop the avatar started 3 days ago appends `user-acted`. A target in a terminal state no longer matches                                                                                                                                                                                                                                                                                    |
| `src/main/notifications/notification-delivery-service.test.ts` (extend)                                                                                                                                             | A held `holdKey` is skipped with `held-by-avatar`                                                                                                                                                                                                                                                                                                                                                         |
| `src/main/avatar/avatar-start-work.test.ts`                                                                                                                                                                         | SC-1: a one-file request starts one agent in a new worktree, with no question asked and an action entry logged. SC-14: the recap and the overnight answer come from the log after a restart                                                                                                                                                                                                               |
| Renderer: `AvatarPane.test.tsx` (six states), `AvatarRulesView.test.tsx`, `ClaimChip.test.tsx`, `AvatarStatusSegment.test.tsx`, `AvatarContextChip.test.tsx`, `ChatSessionComposer.test.tsx` (extend)               | Each Screens state's distinguishing elements. A chip from another turn renders as text. Chip text comes from `facts`. The avatar composer never steers, and Stop interrupts (SC-10)                                                                                                                                                                                                                       |
| Mobile: `mobile/src/avatar/AvatarScreen.test.tsx`                                                                                                                                                                   | Tab bar only with `avatar.v1` (SC-16). One card at a time. An answer clears on both surfaces (SC-15). The down banner shows when the host is unreachable                                                                                                                                                                                                                                                  |
| `src/shared/protocol-version-published-capabilities.test.ts`, `src/main/runtime/mobile-rpc-allowlist.test.ts`, `src/main/runtime/rpc/public-method-coverage.test.ts`, `src/shared/host-operation-ownership.test.ts` | Capabilities present. Mobile calls allowed. New methods classified and owned                                                                                                                                                                                                                                                                                                                              |

The acceptance bar: every SC has a test asserting its Then, and each Screens acceptance item has a renderer test. A CDP screenshot of a hidden renderer is compared with the mock before the PR is marked ready.

## Non-goals

([logic: Scope & non-goals](logic.md#scope--non-goals))

- The logic non-goals QRK-104 to QRK-107.
- Making Codex, ACP or Pi engines eligible.
- A stdio tool server, or any socket path for avatar verbs.
- A new mailbox type, transport or protocol version.
- Holding notifications on hosts without `avatar-inbox.v1`.
- Changing `github.mergePR`, `gitlab.mergeMR`, `ApprovalGate`, or the hosted-review sitter.
- User-configurable deadlines or batch windows.

## Pending amendments

Accepted 2026-12-04 and recorded in [logic.md](logic.md#status--amendments). Kept here as the record of why each changed.

1. **Claims without a chip.** Logic says a claim written without a chip "shows as relayed". Quirky can't detect claims in free prose. Proposed wording: "Text without a chip never looks checked. The avatar marks relayed claims with a relayed marker that Quirky draws, and a checked chip's text comes from Quirky's own read."
2. **Fallback in v1.** Only Claude can run with the in-process tool alone, so v1 has no eligible fallback engine. A same-agent account switch is refused today (`same-agent`, `harness-switch-operation.ts` ~:175). Until either changes, SC-13 behaves as (b): usage exhaustion fails open. Proposed: add "(a) needs an eligible fallback engine; v1 ships with Claude only."
3. **The tool is a verb catalog, not built from `agent-context` or run through the CLI.** Running CLI handlers in-process would give the avatar process spawning and file access (for example `claude-teams`, `skills install`, `--body-file`). So the one tool exposes a curated catalog of RPC verbs. Each verb's description is taken from `quirky agent-context`. Proposed wording for the Approach and the Scope lock: "one typed Quirky tool exposing a curated catalog of Quirky's verbs, described with the CLI's own text, with limits enforced in Quirky."
