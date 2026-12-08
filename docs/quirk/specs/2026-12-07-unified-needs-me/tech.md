# Needs you: tech spec

**Status:** Draft (2026-12-07) · Logic spec: [logic.md](logic.md) · Tech spec gate: fired (crosses main, renderer, shared, mobile and remote RPC)

All paths are relative to the repo root. Line numbers are from the tree at `31ad6da924` and are anchors, not contracts.

## Architecture

Back-links: [Conceptual model](logic.md#conceptual-model), [Data flow](logic.md#data-flow), [Key decisions & rationale](logic.md#key-decisions--rationale).

The ledger is the avatar's existing inbox, generalized. Every host already runs `AvatarHold` (`src/main/avatar/avatar-hold.ts`) whether or not the avatar is enabled: `startAvatarHold` (`src/main/avatar/avatar-hold-startup.ts:109`) is called unconditionally from `src/main/startup/main-process-runtime-service.ts:186`, persists to SQLite `avatar_inbox_items` (`src/main/avatar/avatar-inbox-store.ts`, desktop) or `held-items.json` (headless `quirky serve`), dedupes by `holdKey` among open states, and prunes `resolved`/`settled` rows after 7 days. It only becomes a hold when an avatar presence lease exists (`avatar-hold.ts:161`). This spec does not add a second store.

New pieces:

- **`src/main/needs-you/needs-you-ledger.ts`** — `NeedsYouLedger`, a thin service over `AvatarHold` and the inbox store. It records every item (including kinds the hold ignores today), attaches origin and resolution metadata, answers the Needs you RPCs, and emits changes. `offerToAvatar` / `resolveAvatarItem` (`src/main/avatar/avatar-offer.ts`) become delegates to it, so the ten existing offer sites keep their call shape.
- **`src/main/needs-you/sources/*`** — producers for kinds that have no offer site today: terminal-agent permission prompts, native chat prompts and brainstorm steps, approval asks, every automation run, agent finished, and PR/CI updates.
- **`src/main/runtime/rpc/methods/needs-you.ts`** — the `needsYou.*` RPC methods, gated by capability `needs-you.v1`.
- **`src/renderer/src/components/needs-you/*`** — the panel (a new right-sidebar tab `needs-you`), titlebar count, expanded row, floor detail and Recent.
- **`mobile/src/needs-you/*`** and **`mobile/app/needs-you.tsx`** — the phone tab, aggregated across paired hosts.

Data path: source → `NeedsYouLedger.record` → inbox store (+ `AvatarHold.offer` for judgment kinds) → `NeedsYouFeed` → `needsYou.subscribe` → desktop renderer per host / phone per host / paired desktops. Answers: client → `needsYou.answer` → `AvatarSettlement.answer` (`src/main/avatar/avatar-settle.ts:311`) → `runItemAction` (`src/main/avatar/avatar-item-actions.ts:312`) per kind → source resolves → ledger records resolution → feed.

## Code references

Back-links: [Data flow](logic.md#data-flow), [Screens](logic.md#screens).

### Ledger core (shared + main)

- `src/shared/avatar/avatar-types.ts` — `INBOX_ITEM_KIND_VALUES` (:59-71), `InboxItemInput` (:228-239), `InboxItem` (:241-253), `AVATAR_RESOLVED_ITEM_RETENTION_MS` (7 days), `AVATAR_UNSETTLEABLE_KINDS` (:100), `AVATAR_SETTLE_ROUTED_KINDS` (:107). Append new kinds; add optional fields (Data models).
- `src/shared/avatar/avatar-schema.ts` — `inboxItemInputSchema` (:155), `inboxItemSchema` (:159); `looseObject` + `openEnum` (:146-166) keep older readers tolerant. New optional fields go here.
- `src/shared/avatar/avatar-hold-keys.ts` — `parseHoldKey` (:3-60). Add the new key shapes (Data models) and the missing `wsmile:` milestone key.
- `src/main/avatar/avatar-hold.ts` — `offer()` (:152-189) returns `'direct'` without recording for kinds outside `JUDGMENT_KINDS` (:75). The ledger records those itself; `JUDGMENT_KINDS` must not grow (the avatar's judgment set is out of scope).
- `src/main/avatar/avatar-offer.ts` — `offerToAvatar` (:13), `resolveAvatarItem` (:43), `resolveAvatarItemsWhere` (:52). Re-point to the ledger singleton; keep names and return types.
- `src/main/avatar/avatar-inbox.ts` — `readAvatarState` (:23-33) keeps returning only judgment kinds and non-informational items, so `avatar.state` (used by older clients and by the avatar's own wake logic) is unchanged. The desktop avatar pane (`src/renderer/src/components/avatar/AvatarPane.tsx`) and the phone avatar screen show the Needs you list (the same shared list component and the same ledger feed as the panel) in place of their own direct/needs-you item lists, so the pane shows the same items in the same states; batch cards and rule suggestions stay.
- `src/main/avatar/avatar-hold-feed.ts` — the cursor feed pattern (`runId:seq`, 500 recent changes) to copy for `NeedsYouFeed`.
- `src/main/runtime/rpc/methods/avatar-inbox.ts:84-138` — the paired-mirror RPCs. `avatarInbox.subscribe` must keep emitting only the original eleven kinds (Contracts).
- `src/main/avatar/avatar-settle.ts` — `AvatarSettlement.answer` (:311), bound "whether or not the avatar session runs" by `bindAvatarUserMethods` (`src/main/avatar/avatar-authority.ts:104`). Reuse for `needsYou.answer`.
- `src/main/avatar/avatar-item-actions.ts` — `runItemAction` (:312) switches on kind (:319-358). Add cases for `approval`, `chat-prompt`, and the update kinds' Done.

### RPC and capability

- `src/shared/rpc-contract/` — add `needs-you-params.ts` (params zod schemas + result types).
- `src/main/runtime/rpc/methods/index.ts:73-74, :99-100` — spread `NEEDS_YOU_METHODS` beside `AVATAR_METHODS`.
- `src/shared/public-rpc/method-classification.ts:177-178` — classify the `needsYou.` prefix as `internal`.
- `src/shared/rpc-contract/rpc-params-catalog.generated.ts` — regenerate.
- `src/shared/protocol-version.ts` — `RUNTIME_CAPABILITIES` (:165-208): add `NEEDS_YOU_CAPABILITY`. `src/shared/protocol-version-published-capabilities.test.ts:180` lists published capabilities.
- `src/main/runtime/runtime-rpc/runtime-rpc-mobile-paired-desktop-methods.ts:5-9, :111-118` and `src/main/runtime/runtime-rpc-mobile-method-allowlist-fixtures.ts` — allow the `needsYou.*` methods for the phone.

### Sources without an offer site today

- Terminal-agent permission prompts (kind `permission`, one item per waiting episode): an item exists while a hook row is `blocked` or `waiting` **and** has a non-null `toolName` (a tool permission) or a non-null `interactivePrompt` (the agent asked a question in its TUI, such as AskUserQuestion); a `waiting` row with neither is idle, not an item. Hookless agents: `pty.lastAgentStatus === 'permission'` from the title fallback makes an item with no command. Resolve when the row leaves `blocked`/`waiting`: next state `working` with the pane alive → `{ by: 'you', surface: 'terminal', reason: 'answered' }`; pane closed or agent exited → `{ by: 'source', reason: 'withdrawn' }`. Hook rows: `AgentHookServer` rows — `getStatusSnapshot()` (`src/main/agent-hooks/server/server-listeners.ts:220`), `subscribeStatusRowMutations` (`server/server-row-ownership.ts:58`); row shape `AgentStatusEntry` (`src/shared/agent-status-types.ts:76`, `toolName` :128, `toolInput` :130 capped at 160 chars, `interactivePrompt` :133); states `blocked`/`waiting` (:51). Title fallback for hookless agents: `pty.lastAgentStatus` (`src/main/runtime/terminal/output/terminal-title-observation.ts`).
- Native chat prompts and brainstorm steps: `pendingStructuredAgentSessionPrompt` (`src/shared/structured-agent-session-projection.ts:283`), `projectStructuredAgentSessionStatusState` (:349, `pendingPromptIds`); host feed `src/main/native-chat/agent-session-wire/structured-agent-session-turn-completion-feed.ts` (`observe` ~:107, live only). Answer RPCs: `agentSession.respondToApproval`, `agentSession.respondToQuestion`; brainstorm steps are answered only in the chat (Open chat).
- Approval asks: `isApprovalRequestId` (`src/main/runtime/approvals/approval-gate.ts:16`). `isOfferableAskRequestId` (`src/main/fork-ask-question-tool/ask-avatar-offer.ts:18`) excludes them from the avatar; the ledger records them as kind `approval`. `ask.answer` refuses agent callers for approvals (`src/main/runtime/rpc/methods/fork-ask-question-tool/ask.ts:177`), so the answer path must carry user transport provenance.
- Automations: `markDispatchResult` (`src/main/automations/service.ts:~203`) calls `offerAvatarAutomationRun` (`src/main/avatar/avatar-started-work.ts:71`) only for avatar-started runs. Record every final run.
- Agent finished: `SortStampsProducer` (`src/main/runtime/sidebar-inputs/sort-stamps-producer.ts:68`) raises `isUnread` with source `'agent'` via `writeUnreadFlag`; the flag clears via `clearWorkspaceUnreadFlag` (`src/renderer/src/store/slices/workspace-attention/workspace-unread-flag.ts:187`) written back to the host, and `WorkspaceActivation.activateManagedWorktree` (`src/main/runtime/workspaces/workspace-activation.ts:~96-101`). Folder rows: `src/main/persistence/restoring-sessions/folder-workspace-operations.ts`.
- PR/CI: polling is renderer-driven; the host holds the persisted cache written through `cache:setGitHub` (`src/main/ipc/settings.ts:307`, `store.setGitHubCache`). `buildRuntimeWorktreePsSummaries` (`src/main/runtime/runtime-worktree-ps-summaries.ts:22-31`) shows how to read `ghCache.pr["<repoId|repoPath>::<branch>"].data.checksStatus`. Review state: `buildWorkspaceReviewFacts` (`src/shared/sidebar-list/workspace-review-facts.ts:62`).
- Folder workspaces: `workspaceKind` on `RuntimeWorktreePsSummary` (`src/shared/runtime-worktree-contracts.ts:~82`), `projectGroupIdFromRepoId` (`src/shared/folder-workspace-worktree.ts:~29`).

### Alerts

- `src/main/notifications/notification-delivery-service.ts` — `createNotificationDeliveryService` (:83); avatar hold check first (:110); dedupe key `attentionKey ?? worktreeId ?? …` (:90); mobile fan-out before desktop gates (:148-184), `mobileSourceFor` (:68).
- `src/shared/notification-settings-types.ts` — `NotificationEventSource` (:31-38), `NotificationDispatchRequest` (:44-93).
- `src/renderer/src/components/fork-ask-question-tool/ask-notification-escalation.ts` — 3-minute ask escalation (:14), dispatch with `holdKey` of kind `ask` (:53).
- `src/main/runtime/runtime-mobile-notification-controller.ts` — `MobileNotificationDispatchEvent.source` (:21-47).

### Desktop renderer

- Right-sidebar tab registration (all required): `RightSidebarTab` union (`src/shared/ui-chrome-types.ts:97-114`); `STATIC_RIGHT_SIDEBAR_TABS` (`src/shared/rpc-contract/client-ui-params.ts`, avatar entry ~:59); `normalizeRightSidebarTab` (`src/main/persistence/applying-settings/ui-selection-normalization.ts:63`); tab whitelist (`src/renderer/src/store/right-sidebar-route.ts:55`); lazy panel branch (`src/renderer/src/components/right-sidebar/right-sidebar-panel-content.tsx:18, :45`); activity rail item with `badgeCount` (`src/renderer/src/components/right-sidebar/use-right-sidebar-activity-items.ts:~118`, model like `src/renderer/src/components/avatar/avatar-activity-item.ts:12`); `canShowRightSidebar` (`src/renderer/src/lib/right-sidebar-visibility.ts:~28`); open helper like `src/renderer/src/components/avatar/open-avatar-tab.ts:4`.
- Titlebar: `src/renderer/src/app-shell/TitlebarLeftControls.tsx` mounts `AskPendingCountBadge` (:113) and `NeedsYouToggleBadge` (:114); right side `src/renderer/src/app-shell/TitlebarMainStrip.tsx:35`.
- Retire: `AskPendingCountBadge` mount; `ActivityTitlebarControls` (`TitlebarMainStrip.tsx:5, :49-50`) and `ActivityPrototypePage` (`src/renderer/src/app-shell/AppWorkspaceShell.tsx:30, :119`), `openActivityPage`/`closeActivityPage` (`src/renderer/src/store/slices/ui/ui-slice-view-actions.ts:6-13`), other `activeView === 'activity'` refs (`components/use-terminal-workspace-store-bindings.ts:65`, `components/sidebar/WorktreeList.tsx:329`, `components/avatar/use-screen-context.ts:88`); the `ask` right-sidebar tab (`AskQuestionsPanel`, `src/renderer/src/components/right-sidebar/fork-ask-question-tool/AskQuestionsPanel.tsx:32`).
- Reuse: `AskCard` / `AskFieldControl` / `AskOptionQuestion` for ask answer controls; `AvatarFloorItemSheet` for the floor detail; `SecuritySurface` (`src/renderer/src/components/ui/security-surface.tsx`) around permission and floor decisions; `attentionToneClassName` (`components/sidebar/workspace-attention/attention-tone.ts`) for the amber count.
- Needs-you worktree filter: when the worktree's host advertises `needs-you.v1`, its `NeedsYouFacts.hasPendingAsk` and `hasPermissionRequest` are replaced by one fact, `membership in worktreeKeysWaiting(ledger items)`, so the filter's "waiting" reason and the panel read the same items; hosts without the capability keep today's derivation. Pointers: `selectNeedsYouSet` (`src/renderer/src/components/sidebar/workspace-attention/needs-you.ts:100`), shared `needsYouReasons` (`src/shared/workspace-view/needs-you.ts:21`).
- Localization: fork catalog pattern `src/renderer/src/components/avatar/locales/*.json` + `localization-catalog.ts`, registered in `src/renderer/src/i18n/fork-localization-catalogs.ts`; `fork-localization-catalogs.test.ts` asserts the English catalog count (28).

### Mobile

- Tab bar: `mobile/src/navigation/RootTabBar.tsx` (`RootTab` :9, `TABS` :11-14, renders only when an avatar host exists :30). Add `'needs-you'` as the first tab (`/needs-you`), and render the bar when any paired host advertises `needs-you.v1` or `avatar.v1`, so it shows with the avatar off; mounted per screen (`MobileHomeScreen.tsx:215`, `mobile/app/avatar.tsx:42`); stack screens in `mobile/app/_layout.tsx:224-249`; `RootTabBar` test in `mobile/src/avatar/AvatarScreen.test.tsx:366`.
- Hosts: `useAllHostClients` (`mobile/src/transport/use-all-host-clients.ts:13`), capability probe like `startRuntimeCapabilityProbe` (`mobile/src/avatar/avatar-host-store.ts:135`).
- Reuse: `mobile/src/avatar/AvatarNeedsYouCards.tsx`, `AvatarFloorHoldCard.tsx`; ask stream fallback `mobile/src/ask/host-ask-stream.ts:23`, `ask-registry-state.ts`.
- Push routing: `getNotificationNavigationTarget` (`mobile/src/notifications/notification-routing.ts:34`), `useOpenNotificationRoute` (`mobile/src/notifications/use-open-notification-route.ts:10`).

## Contracts & interfaces

Back-links: [Data flow](logic.md#data-flow), [Behavior & scenarios](logic.md#behavior--scenarios).

CONTRACT: ledger service (`src/main/needs-you/needs-you-ledger.ts`)

```
class NeedsYouLedger {
  record(input: InboxItemInput): 'held' | 'direct'
  resolve(holdKey: string, resolution?: NeedsYouResolution): void
  resolveWhere(matches: (holdKey: string) => boolean, resolution?: NeedsYouResolution): void
  clearUpdates(target: { itemIds: string[] } | { all: true }, by: NeedsYouAnswerer): number
  snapshot(): NeedsYouItem[]          // open items, blocking + updates, held included
  recent(now: number): NeedsYouItem[] // resolved/settled within AVATAR_RESOLVED_ITEM_RETENTION_MS
  onChange(listener: (item: NeedsYouItem) => void): () => void
}
getNeedsYouLedger(): NeedsYouLedger | null; setNeedsYouLedger(l: NeedsYouLedger | null): void
```

- `record` never throws. Judgment kinds go through `AvatarHold.offer` unchanged and return its result. Every other kind is saved as `state: 'direct'` and returns `'direct'`. Dedupe: an open item with the same `holdKey` is updated in place (`updatedAt`, `originalText`, `title`), never duplicated.
- `resolve` on an unknown or already-terminal key is a no-op. The first resolution wins: a later `resolve` never overwrites a recorded `resolution` (this is what makes SC-12 report who answered first).
- `offerToAvatar(input)` ≡ `getNeedsYouLedger()?.record(input) ?? 'direct'`; `resolveAvatarItem(k)` ≡ `ledger.resolve(k)`. Existing semantics for judgment kinds, including `'held'` returns, are unchanged.

CONTRACT: RPC methods (`src/main/runtime/rpc/methods/needs-you.ts`, permission `'workspace'`)

```
needsYou.snapshot  {}                                      -> { items: NeedsYouItem[]; hostLabel: string }
needsYou.subscribe { after?: string }  (streaming)         -> frames: {type:'ready',cursor} | {type:'item',item,cursor} | {type:'gap'}
needsYou.recent    {}                                      -> { items: NeedsYouItem[] }
needsYou.answer    { itemId; optionId?; text?; surface: NeedsYouSurface } -> { item: NeedsYouItem }
needsYou.clear     { itemIds: string[] } | { all: true; surface: NeedsYouSurface } -> { cleared: number }
needsYou.cancel    { itemId; surface: NeedsYouSurface }   -> { item: NeedsYouItem }
```

- Errors: `item_not_found`; `item_already_resolved` (returns the resolved item in error data so the client can show "Answered on your phone: …"); `item_answer_on_source` (item mirrored from another host; existing code from `AvatarSettlement.answer`); `item_not_answerable` (any item whose answer shape is `none`, including every `permission` item).
- `needsYou.answer` records `resolution = { by: 'you', surface, answerLabel }` before running the kind's action, so the source's own `resolve` cannot overwrite it. Floor items rejected with a reason send it as `text` (Reject requires non-empty `text`).
- `needsYou.cancel` is the row menu's "cancel at source" (SC-3). It records `resolution = { by: 'you', surface, reason: 'withdrawn' }` and runs the kind's cancel action; the source's own resolve then lands as a no-op. Errors as `needsYou.answer`, plus `item_not_cancellable`.

| Kind                                                                          | Cancel action                                                            | Menu label          |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------- |
| `ask`, `approval`, `workstream-escalation`                                    | cancel the ask through `AskRegistry.cancel` (user provenance)            | Cancel the question |
| `loop-needs-you`, `loop-paused`, `loop-cap`                                   | stop the loop through the loop service                                   | Stop loop           |
| `permission`                                                                  | stop the agent in its pane through the existing terminal/agent stop path | Stop agent          |
| `chat-prompt`                                                                 | interrupt the native chat session through its existing cancel RPC        | Stop chat           |
| `workstream-decision`, `heimdall-approval`, `heimdall-escalation`, `reopened` | none: `item_not_cancellable`; the menu shows only Go to                  | (no cancel item)    |
| update kinds                                                                  | none: updates use Done (`needsYou.clear`)                                | Done                |

- `needsYou.subscribe` replay: with `after` inside the feed's recent window (500 changes, copied from `AvatarHoldFeed`), frames resume from that cursor; otherwise a `gap` frame, after which the client calls `needsYou.snapshot` and resubscribes without `after`.
- `hostLabel` is the host's display name from `status.get` (the same label the host picker shows).
- The user-provenance guards cited below are `ask.ts:180` (approvals), `:191` (decisions) and `:205` (floor holds).
- Clients call these only when the host advertises `needs-you.v1`; `method_not_found` → treat as an older host (Mixed versions).

CONTRACT: kind → group, answer shape, action

```
blocking: ask, workstream-decision, workstream-escalation, heimdall-approval, heimdall-escalation,
          loop-needs-you, loop-paused, loop-cap, reopened, permission, chat-prompt, approval
update:   finished, failed, agent-finished, ci-failing, pr-ready, pr-merged
```

- Group is derived from kind, not from `informational`/`blocked` (avatar fields keep their avatar meaning).
- States: `held` = the avatar is looking at it (_Avatar is on it_, shown, not counted). `batched` = the avatar passed it to you (counted; the avatar may still settle it under a rule, which moves it to Recent). `direct` and `delivered-direct` = with you (counted). Count = blocking items in `direct`, `batched` or `delivered-direct`. `needsYouItemView` sets `counted` and `waitStartAt` (= `createdAt`); hosts and clients both call it, so they agree.
- Alert timing for judgment kinds stays with the avatar's existing paths: the batch notice when it passes items on, and `deliverHeld` at the deadline. The ledger adds no alert for these.
- Answer shapes: `options` (ask, workstream-decision, workstream-escalation, loop-*, heimdall-escalation), `approve-reject` (heimdall-approval, approval), `allow-deny` (`chat-prompt` approvals from a native chat), `none` (brainstorm-step chat prompts, every `permission` item — terminal-agent prompts show the command and Go to terminal — and all updates, which expose Done instead).
- Floor flag: items with `floor ∈ {'scope-change','irreversible'}` render the floor detail before controls (SC-6).

CONTRACT: avatar mirror isolation

- `avatarInbox.subscribe`, `avatar.state`, and the avatar's wake/batch logic see only the original eleven kinds. New kinds never reach an older paired desktop's avatar (its `openEnum` fallback would coerce them to `ask`).

## Data models / schemas

Back-links: [Conceptual model](logic.md#conceptual-model), [Glossary](logic.md#glossary).

SCHEMA: new optional fields on `InboxItemInput` (`src/shared/avatar/avatar-types.ts`, zod in `avatar-schema.ts`, all optional for mixed versions)

```
origin?: {
  hostLabel?: string
  projectLabel: string | null
  workspaceLabel: string | null          // worktree display name or folder name
  workspaceKind: 'git' | 'folder-workspace' | null
  worktreeId: string | null
  paneKey: string | null
  workstreamId: string | null
  workstreamLabel: string | null
  loopLabel: string | null
  agentLabel: string | null              // 'Claude', 'Codex', 'liaison', 'Heimdall watcher', ...
}
title?: string                           // one line, <= 200 chars; falls back to originalText's first line
answerOptions?: Array<{ id: string; label: string; recommended?: boolean }>
command?: string                         // permission prompts: tool input preview
context?: string                         // expanded-row text (<= AVATAR_ORIGINAL_TEXT_MAX)
```

SCHEMA: new optional field on `InboxItem`

```
resolution?: NeedsYouResolution | null      // type from src/shared/needs-you/needs-you-types.ts
```

SCHEMA: shared view types (`src/shared/needs-you/needs-you-types.ts`, new; zod schemas beside them in `src/shared/needs-you/needs-you-schema.ts`)

```
NeedsYouSurface = 'desktop' | 'phone' | 'terminal' | 'chat'
NeedsYouAnswerer = 'you' | 'avatar' | 'rule' | 'source'
NeedsYouResolution = { by: NeedsYouAnswerer; surface?: NeedsYouSurface; ruleId?: string; answerLabel?: string;
  reason?: 'answered' | 'cleared' | 'opened' | 'withdrawn' | 'timed-out' | 'source-gone' | 'checks-green'; at: number }
NeedsYouStreamFrame = { type: 'ready'; cursor: string } | { type: 'item'; item: NeedsYouItem; cursor: string } | { type: 'gap' }
worktreeKeysWaiting(items: NeedsYouItem[]): Set<string>   // pure; keys = origin.worktreeId or folder workspace key of counted blocking items
NeedsYouGroup = 'blocking' | 'update'
NeedsYouAnswerShape = 'options' | 'approve-reject' | 'allow-deny' | 'none'
NeedsYouItem = InboxItem & { group: NeedsYouGroup; answerShape: NeedsYouAnswerShape; counted: boolean; waitStartAt: number }
NEEDS_YOU_CAPABILITY = 'needs-you.v1'
needsYouItemView(item: InboxItem): NeedsYouItem      // pure; used by host and clients
countNeedsYou(items: NeedsYouItem[]): number          // pure
```

SCHEMA: new kinds appended to `INBOX_ITEM_KIND_VALUES` (append only, never reorder)

```
'permission' | 'chat-prompt' | 'approval' | 'agent-finished' | 'ci-failing' | 'pr-ready' | 'pr-merged'
```

SCHEMA: new hold keys (`src/shared/avatar/avatar-hold-keys.ts`)

```
perm:<paneKey>:<stateStartedAt>          chat:<sessionId>:<promptId>
approval:<host>:<askId>                  done:<worktreeOrFolderKey>:<smartAt>
ci:<repoKey>::<branch>:<prNumber>        pr-ready:<repoKey>::<branch>:<prNumber>
pr-merged:<repoKey>::<branch>:<prNumber> automation:<runId>   (existing)
wsmile:<ws>:<at>                          (existing, add to parser)
```

Hold keys put `encodeURIComponent(repoKey)` and `encodeURIComponent(branch)` in their segments, so `:` and `::` inside repo keys or branch names never split a key; `parseHoldKey` decodes them. `ci:` is stable across pushes, so a PR that stays red updates its one item; it resolves with `reason: 'checks-green'` when checks pass.

## DO-NOT-CHANGE fences

- `AvatarHold`'s judgment set (`JUDGMENT_KINDS`, `avatar-hold.ts:75`), `AVATAR_UNSETTLEABLE_KINDS`, `AVATAR_SETTLE_ROUTED_KINDS`, rule coverage, floors and deadlines. Why: [Scope & non-goals](logic.md#scope--non-goals) excludes changing what the avatar may settle.
- `INBOX_ITEM_KIND_VALUES` and `INBOX_ITEM_STATE_VALUES` order and existing members. Why: persisted rows and paired mirrors depend on them; `openEnum` only tolerates additions.
- `avatarInbox.*` method names, params and the `avatar-inbox.v1` capability. Why: older paired desktops mirror through them.
- `ask.answer` provenance guards (`ask.ts:177, :191, :205`). Why: approvals, decisions and floor holds must stay answerable only by the user; `needsYou.answer` goes through them, not around them.
- Sidebar status glyphs, tab dots and the Needs-you worktree filter's look and placement. Why: [Scope & non-goals](logic.md#scope--non-goals); only their "waiting" reason changes to agree with the ledger.
- `GlobalAskPrompt` and `AskCard` behavior in terminal and chat panes. Why: not named for retirement; asks still answer in place in their panes.

## Always / Ask / Never

Back-links: [Key decisions & rationale](logic.md#key-decisions--rationale).

**Always**

- Record through `NeedsYouLedger`; resolve on every end of a wait (answered, cancelled, timed out, pane closed, worktree deleted, watcher deleted, loop left the state).
- Pass a `NeedsYouResolution` when the resolving code knows who answered.
- Gate every client call on `needs-you.v1`; fall back as in Mixed versions.
- Use `attentionKey = holdKey` on any notification a ledger item causes, so desktop and phone dedupe to one alert per item.
- Use Quirky tokens and shadcn primitives in `src/renderer/src/components/ui/`; follow `docs/STYLEGUIDE.md`.

**Ask**

- Before widening any task's `scope.files`.
- Before removing a notification path rather than re-keying it.

**Never**

- A second store or table for items.
- New kinds in `avatar.state` or `avatarInbox.subscribe`.
- Alerts for update kinds from the ledger.
- Lifting mock HTML/CSS into the app.
- Low-value tests (see `docs/reference/test-antipatterns.md`).

## Cross-cutting

Back-links: [Data flow](logic.md#data-flow) (Mixed versions, Folder workspaces).

- **Alerts.** Back-link: [Status & amendments](logic.md#status--amendments) (2026-12-07). One alert per blocking item when it first becomes counted; no alert for any update.
  - Existing blocking kinds keep their current `directNotice` paths (one per `holdKey`, skipped while held).
  - New blocking kinds: keep the path that already alerts and set `attentionKey`/`holdKey` to the ledger key. Terminal permission prompts alert today as `agent-task-complete` dispatches carrying a blocked/waiting `agentState` (`src/renderer/src/components/terminal-pane/pty-connection/agent-task-complete-notify.ts`, `src/renderer/src/components/terminal-pane/agent-task-complete-policy.ts`; phone: `src/main/runtime/terminal-agent-phone-push.ts`). Native chat prompts alert through structured attention (`src/main/runtime/structured-agent-session-mobile-attention.ts`, `runtime-mobile-notification-controller.ts:195`). Asks and approvals alert through the 3-minute escalation. Add a ledger dispatch (new `NotificationEventSource` `'needs-you'`, mapped to mobile `'plugin'` in `mobileSourceFor`) only for a blocking kind with no path. The `'needs-you'` source is gated like the other toggle-less sources: the global `enabled` setting and the per-host `mutedNotificationSourceIds`; blocking kinds that alert through an existing path keep that path's gating.
  - Updates are silent everywhere: drop `agent-task-complete` dispatches whose state is done/finished (desktop and phone), drop `terminal-bell` dispatches entirely (`src/renderer/src/components/terminal-pane/parked-terminal-byte-watcher.ts:137` and the pty-connection bell path), drop structured-session completion pushes (keep prompt pushes), and remove the `directNotice` from update offers (`heimdallTerminalOfferInput`, loop `completed`, `milestoneOfferInput`, automation finished).
  - Remove the Agent finished and Terminal bell toggles from `src/renderer/src/components/settings/NotificationsPane.tsx` and the per-source branch in `notification-delivery-service.ts:130-133`. Keep `agentTaskComplete`/`terminalBell` as ignored optional fields in `NotificationSettings` so older persisted settings still parse; the tray attention dot for those two sources (`:119-123`) goes with them.
- **Mixed versions.** Desktop: for each connected remote environment, call `needsYou.*` when it advertises `needs-you.v1`; otherwise show that host's pending asks from the existing ask stream under a banner naming the host and its version (version from `status.get`). Phone: same per host. A host without contact: banner with last contact time from the environment/host client state; its items are hidden and not counted.
- **Paired desktops.** A desktop shows the local host's ledger plus each remote host's ledger directly (not through the avatar mirror). Answers to a remote host's item go to that host's `needsYou.answer`.
- **Data migration.** None: new fields are optional; existing rows read as items with `origin` absent (render origin from `source` ids).
- **Retention.** Recent = `resolved`/`settled` rows within 7 days; `AvatarInboxStore.prune` already deletes older ones. Open items whose source never resolves them are a bug in that source, not something to expire.
- **Rollback.** Reverting the branch leaves extra kinds in `avatar_inbox_items`; `readAvatarState` filters them out.

## Testing strategy

Back-links: [Behavior & scenarios](logic.md#behavior--scenarios), [Screens](logic.md#screens).

Local gates are scoped typecheck (`pnpm typecheck:node` for main/shared/preload, `pnpm typecheck:web` for renderer, `cd mobile && pnpm typecheck` for mobile) plus `pnpm run check:code-quality:changed`; vitest runs on PR CI. Add tests only where they protect behavior in the logic spec's scenarios:

- `src/main/needs-you/needs-you-ledger.test.ts` — record/dedupe/resolve-first-wins/clear/recent; held items not counted (SC-1, SC-2, SC-3, SC-7, SC-12).
- `src/main/runtime/rpc/methods/needs-you.test.ts` — answer records surface, `item_already_resolved` returns the winner (SC-12), capability gating.
- `src/main/needs-you/sources/*.test.ts` — one per new source: start and every end path (SC-3, SC-5, SC-8).
- `src/shared/needs-you/needs-you-types.test.ts` — group/answer-shape/count table.
- `src/renderer/src/components/needs-you/NeedsYouPanel.test.tsx` — default, avatar-on, empty, host-unreachable states; floor items show no inline approve (SC-6, SC-9, SC-10).
- `mobile/src/needs-you/NeedsYouScreen.test.tsx` — multi-host aggregation and older-host fallback (SC-9, SC-11).
- Update existing tests that pin retired surfaces (`AskPendingCountBadge.test.tsx`, `TitlebarPendingAsks.test.tsx`, Activity tests, `AskQuestionsPanel.test.tsx`, `fork-localization-catalogs.test.ts` count, `protocol-version-published-capabilities.test.ts`, `AvatarScreen.test.tsx` RootTabBar) by deleting tests of removed behavior rather than rewriting them.

Screens acceptance: each item in [Screens](logic.md#screens) is checked against `mock/mock.html` by rendering the hidden app with CDP screenshots (`QUIRKY_BACKGROUND_LAUNCH=1`, per AGENTS.md).

## Non-goals

Back-links: [Scope & non-goals](logic.md#scope--non-goals).

- GitHub/GitLab feeds, Quirky issues, keyboard triage, bulk actions on blocking items, snooze/dismiss for blocking items, history beyond 7 days ([Scope & non-goals](logic.md#scope--non-goals)).
- Moving PR/CI polling into main. Headless hosts only know the PR state already in their persisted cache.
- Changing the dock badge or tray attention counts.
- Localizing mobile strings (mobile has no i18n).
