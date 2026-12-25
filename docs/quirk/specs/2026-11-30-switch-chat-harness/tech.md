# Switch a native chat's harness mid-session: tech spec

Status: Reviewed (automated tech-spec review, fixes applied; SC-13 amendment approved 2026-11-30). Logic spec: [logic.md](logic.md). Mock: [mock/screens.md](mock/screens.md).

All paths are relative to the repo root. Line numbers were read at `d5f5e22d9d` and drift. Search by symbol when a line is off.

## Architecture

Back-link: [Conceptual model](logic.md#conceptual-model), [How data flows](logic.md#how-data-flows).

**Record.** `AgentSessionRecord` (`src/shared/agent-session-record.ts:143`) keeps describing the **live segment** in its existing top-level fields: `provider`, `providerHandleChain`, `providerContextBoundary`, `accountHome`, `options`, `permissionMode`. A new optional field holds the **dormant segments** only. Older builds validate and rewrite the top-level fields (`isPersistedAgentSessionRecord`, `:334-385`), so they keep seeing a valid single-agent record whose agent is the live harness. Because the dormant list never mirrors the live segment, an older writer that only touches top-level fields cannot desync it. Records persist as one JSON value in `agent_session_records` (`src/main/native-chat/agent-session-journal/journal-database-schema.ts:56`). No migration is needed: the field is optional and absent on every existing record.

**Switch operation.** A new host operation runs under the session's serialize lane:

1. Settle the live segment: stop the turn, stop background tasks, cancel pending prompts, settle held sends.
2. Stop the live agent to rest, with exit proof.
3. In one store transaction, move the live segment into the dormant list and make the target live. The target is either the agent's most recent dormant segment (switch-back) or a fresh segment with an empty handle chain.
4. Write a `switch` journal item.
5. Rebind the journal identity and adapter route to the new agent.

Nothing is sent to a model.

**Handoff.** The live segment carries a persisted `pendingHandoff`. On the next conversational send, the host builds the handoff text from the journal with a pure builder. It attaches the text to the dispatched body through the same hook the stopped-history carry uses (`src/main/native-chat/agent-session-wire/structured-agent-session-handover.ts:86,208`), so the journal keeps only the user's text. The switch item is revised with the exact handoff and its counts. `pendingHandoff` clears only once the adapter accepts the dispatch.

**Wire.**

- **New host method:** `agentSession.switchHarness`, gated by a new host capability.
- **New journal kind:** `switch`, gated by a new client capability with its own downgrade to a readable status row.
- **No existing method's params change.**

**Renderer.**

- The chat's agent becomes live session state instead of a fixed tab prop.
- The composer's settings chip gains a harness section.
- New pieces: a `/switch` local command, a switch confirm dialog, a switch row, a per-turn harness badge, and a turn actions menu.

**Phone.** A harness sheet in the option pickers, an older-host note, and a switch row through the shared projection.

## Data models

Back-link: [Glossary](logic.md#glossary), [What a handoff contains](logic.md#what-a-handoff-contains) scenarios SC-14 to SC-16.

### Dormant segments on the record

Type and validator go in `src/shared/agent-session-segment.ts` (new). The record gains the optional field in `src/shared/agent-session-record.ts`. The stored form in `src/shared/agent-session-record-stored-form.ts` encodes each dormant segment's handle chain with the same typed or neutral encoding the top-level chain uses.

SCHEMA:

```
AgentSessionSegmentId = string                       // 'seg_' + uuid
AgentSessionDormantSegment {
  segmentId: AgentSessionSegmentId
  provider: StructuredAgentId                        // the agent
  providerHandleChain: AgentSessionProviderHandleLink[]   // single-namespace, same rules as top level
  providerContextBoundary?: AgentSessionProviderContextBoundary
  accountHome: AgentSessionAccountHome
  options?: Record<string, string>
  permissionMode?: string
  launchArgs?: string[]                              // moved with the segment; same shape as the record's launchArgs
  endedAtFence: number                               // record fence when it went dormant
  endedAfterItemId: string | null                    // last journal item id of this segment, null if it made none
}
AgentSessionRecord (additions) {
  liveSegmentId?: AgentSessionSegmentId              // absent on records that never switched
  dormantSegments?: AgentSessionDormantSegment[]     // oldest first; at most 32
  pendingHandoff?: AgentSessionPendingHandoff
}
AgentSessionPendingHandoff {
  switchItemId: string                               // journal item to revise with the sent handoff
  kind: 'full' | 'catch-up'
  sinceItemId: string | null                         // catch-up: first item after the resumed segment ended
  untilItemId: string | null                         // rewind/fork to an earlier turn: last item to include
  carriedPrompts: AgentSessionCarriedPrompt[]        // SC-8, SC-9
  planDraft: { text: string } | null                 // SC-15
}
AgentSessionCarriedPrompt { kind: 'approval' | 'question'; fromAgent: StructuredAgentId; text: string }
```

Invariants:

- Each dormant segment's chain passes the same per-chain checks as the top-level chain: single namespace, monotonic `mintedAtFence`, at most 256 links.
- `dormantSegments` never contains `liveSegmentId`.
- A `provider` may appear in several dormant segments. Switch-back resumes the **last** one for that provider.

### `switch` journal item

Type in `src/shared/agent-session-switch-item.ts` (new). It is added to `AgentJournalItemBody` (`src/shared/agent-session-journal-types.ts:373`) and gets a zod arm spread into `KnownItemBody` (`src/shared/agent-session-journal-schemas.ts:285`). It is **not** added to `V1_CHAT_ITEM_KINDS`, because a client that reads v1 items but predates `switch` must still get a readable downgrade.

SCHEMA:

```
AgentJournalSwitchItem {
  kind: 'switch'
  fromAgent: StructuredAgentId
  toAgent: StructuredAgentId
  fromSegmentId: string
  toSegmentId: string
  resumed: boolean                                   // switch-back resumed the agent's own session
  permission: { from: AgentChatPermissionMode; to: AgentChatPermissionMode } | null   // set only when it changed
  handoff:
    | { state: 'pending' }
    | { state: 'sent'; kind: 'full' | 'catch-up'; text: AgentJournalBoundedPayload;
        turnsIncluded: number; turnsTotal: number; tokens: number; transcriptPath: string | null
        carriedBy?: string }                         // the message it went ahead of; absent from older hosts
    | { state: 'fresh-fallback'; reason: 'not-resumable' | 'account-gone' | 'catch-up-too-large' }
  origin: 'switch' | 'rewind' | 'fork'
}
```

Identity is `{provider: 'quirky', clientMessageId: 'switch:<n>'}`, modeled on `modeIdentity` in `src/main/native-chat/agent-session-timeline/plan-mode-items.ts:20`. The item is written with `turnScope: {kind: 'thread'}` and revised in place when the handoff is sent. `text` is a bounded payload under the limits in `journal-payload-bounds.ts`. The full text is always readable through `agentSession.item`.

**Segment attribution.** A turn belongs to the segment named by the nearest earlier `switch` item's `toSegmentId`. Before the first switch item, it belongs to the record's original segment. The projection derives this attribution, and it is never stored per item.

### Capabilities

Constants in `src/shared/agent-session-runtime-capabilities.ts`.

CONFIG:

```
AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY = 'agent-session.switch-harness.v1'   // host; add to AGENT_SESSION_RUNTIME_CAPABILITIES
AGENT_SESSION_SWITCH_ITEM_CAPABILITY            = 'agent-session.switch-item.v1'      // client-declared; not in the host list
```

The client capability is declared in the same four lists that declare `AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY`:

- `src/shared/remote-runtime-client-capabilities.ts:33`
- `mobile/src/transport/mobile-runtime-client-capabilities.ts:39`
- `src/main/ipc/desktop-renderer-runtime-capabilities.ts:51`
- `src/renderer/src/web/web-runtime-client-capabilities.ts:28`

### RPC: `agentSession.switchHarness`

Back-link: [Committing the switch](logic.md#committing-the-switch).

Params and result in `src/shared/rpc-contract/structured-agent-session-switch-params.ts` (new), both `.strict()`.

SCHEMA:

```
AgentSessionSwitchHarnessParams {
  envelope: MutationEnvelope                         // same envelope agentSession.fork uses
  agent: StructuredAgentId
  options?: Record<string, string>                   // model/effort picked; omitted = remembered, else catalog default
  interrupt: 'none' | 'stop-turn-and-background'     // 'none' refuses when anything runs
  carryPrompts: boolean                              // false refuses when a prompt is pending
}
AgentSessionSwitchHarnessResult =
  | { status: 'switched'; segmentId: string; resumed: boolean;
      permission: { from: string; to: string } | null; switchItemId: string }
  | { status: 'busy'; turnRunning: boolean; background: AgentSessionSwitchBackgroundSummary[];
      pendingPrompts: AgentSessionCarriedPrompt[] }
  | { status: 'refused'; reason: 'same-agent' | 'agent-unavailable' | 'not-signed-in'
      | 'not-installed' | 'session-not-found' | 'unsupported' | 'rewind-in-progress'
      | 'start-failed'; detail?: string }
AgentSessionSwitchBackgroundSummary { kind: 'subagent' | 'shell' | 'task'; label: string }
```

The client calls it only against a host that advertises `AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY`.

### Handoff builder input and output

The builder lives in `src/main/native-chat/harness-switch/handoff-builder.ts` (new). It is a pure function with no I/O.

CONTRACT:

```
buildHarnessHandoff(input: {
  items: readonly AgentJournalRenderItem[]            // root-agent items only, journal order
  kind: 'full' | 'catch-up'
  sinceItemId: string | null
  untilItemId: string | null
  budgetTokens: number
  pinned: { approvedPlan: string | null; openTodos: string[]; planDraft: string | null;
            carriedPrompts: AgentSessionCarriedPrompt[] }
  agentLabel: (agent: StructuredAgentId) => string
  attachmentPath: (block: NativeChatImageRefBlock) => string | null
  transcriptPath: string                             // where the full transcript will be written
}): { text: string; fullTranscript: string; turnsIncluded: number; turnsTotal: number;
      tokens: number; trimmed: boolean }
```

## Code references by area

### Shared contracts

- `src/shared/agent-session-record.ts:143-169` adds the record fields. `isPersistedAgentSessionRecord` (`:334-385`) validates `dormantSegments` per segment. The top-level checks stay exactly as they are, including `head.handle.agent === provider` at `:375`.
- `src/shared/agent-session-provider-handle.ts:201-225`: reuse `appendAgentSessionProviderHandleLink` and its namespace check per segment. Do not loosen it.
- `src/shared/agent-session-record-stored-form.ts:19,~50`: `decodePersistedAgentSessionRecord` and `encodeAgentSessionRecord` round-trip `dormantSegments`.
- `src/shared/agent-chat-permission-mode.ts:13,64-80` adds `closestPermissionModeWithin(mode, targetAgent, support?) → AgentChatPermissionMode`. It returns the greatest mode the target offers whose position in `AGENT_CHAT_PERMISSION_MODES` is at or below `mode`, and `'ask'` when the target offers nothing lower. It reuses `agentChatPermissionModes` and `effectiveChatPermissionMode` (`:112`).
- `src/renderer/src/lib/fork-session-handoff/handoff-token-estimate.ts` (`estimateHandoffTokens`): move it to `src/shared/handoff-token-estimate.ts` and re-export it from the old path. It has no renderer imports.
- `src/shared/structured-agent-session-projection.ts:85-110`: `v1ChatItemText`, or a sibling switch arm, gets the `switch` case. This exhaustive switch fails typecheck until it is handled. `itemBlocks` (`:170-182`) projects `switch` to a system row for the phone.
- `src/shared/rpc-contract/structured-agent-session-switch-params.ts` (new): params and result above.

### Engine: switch operation

Back-link: [Committing the switch](logic.md#committing-the-switch), SC-5 to SC-9, SC-13.

- `src/main/native-chat/harness-switch/harness-switch-operation.ts` (new) owns the sequence in Architecture. It takes the serialize lane the same way `cancelStructuredAgentSessionTurn` does (`structured-agent-session-host-mutations.ts:125`). Its steps reuse existing functions:
  - **busy check:** `transportState` turn state, plus background tasks, plus pending prompts.
  - **turn stop:** `cancelPlan` (`structured-agent-session-mutation-plans.ts:274`).
  - **background stop:** `runTargetedCancel` (`structured-agent-session-background-stop.ts:52`).
  - **prompt cancel:** `respondToStructuredAgentSessionPrompt` with a cancel response (`host-mutations.ts:209`). Each prompt's display text is captured first, into `carriedPrompts`.
  - **held sends:** `holdClosedStructuredAgentSessionSends` (`structured-agent-session-conversation-lifetime.ts`).
  - **stop to rest:** `context.stopAgent(sessionId, {cause: 'evict', resting: true})`, the path rewind-by-fork uses (`structured-agent-session-rewind.ts:233`). Lease release requires exit proof (`structured-agent-session-lease-release.ts:22`).
  - **journal close and reopen:** `closeStructuredAgentSessionConversationUnderSerialize` and `openStructuredAgentSessionConversation`, with identity from the new live segment (`structured-agent-session-attach.ts:162` `journalIdentityFor`; `structured-agent-session-conversation-open.ts:204` `attachParamsForRecord`).
- `src/main/runtime/agent-session-record-store.ts:86` adds `switchLiveSegment(sessionId, plan) → record`. It is a single `mutate` that:
  - requires a released lease;
  - pushes the live top-level fields into `dormantSegments` with `endedAtFence = lease.runtimeFence` and `endedAfterItemId`;
  - removes the target from `dormantSegments` (switch-back) or founds an empty-chain segment;
  - writes the target into the top-level fields, sets `liveSegmentId` and `pendingHandoff`, and bumps `updatedAt`.
  - moves `launchArgs` with its segment: the outgoing segment keeps its own, a resumed segment restores its own, and a fresh segment has none, so the first reservation pins new ones (`agent-session-reservation-admission.ts:216`);
  - sets `lease.provenHandleLinkId = null`, as `commitConversationClearRecord` does, because the proven link belonged to the old chain.

  The fence never decreases. A record with a pending `rewind` (`agent-session-record.ts:159`) is refused with `reason: 'rewind-in-progress'`, so rewind state never crosses agents.

- `src/main/runtime/agent-session-reservation-admission.ts:195-203`: the identity lock still refuses a reservation whose `provider` or `accountHome` differs from the record. `switchLiveSegment` changes the record first, so the next reservation matches. Do not relax the lock. `assertAdoptedConversationUnowned` (`~:226`) also scans `dormantSegments` chains.
- `src/main/native-chat/agent-session-wire/structured-agent-session-provider-support.ts:38-77`: `agentDrivesSession` and `knownAgentIds` read the top-level live fields, so they are unchanged. The start eligibility for a switch-back also checks that the resumed segment's account home still resolves. If it doesn't, the host founds a fresh segment and sets `handoff.state = 'fresh-fallback'`, `reason: 'account-gone'` (SC-25).
- **Account home for a fresh segment:** `structuredAgentAccountHomeResolver` (`src/main/runtime/session-tabs/structured-session-account-home.ts`) for the target agent, with the session's location.
- **Options for a fresh segment:** the params `options`, else the last dormant segment for that agent, else the catalog default (`agent-model-catalog-service.ts`). Validate with the existing option admission (`src/main/runtime/agent-session-record-options.ts:88-126`).
- **Claude session id:** a fresh Claude segment must not reuse an earlier Claude segment's derived id. `claudeSessionIdForQuirkySession(sessionId, clearOperationId?)` (`src/main/claude/claude-structured-session-id.ts:4`) is derived from the boundary operation id. A fresh segment therefore sets `providerContextBoundary = {operationId: <new uuid>, afterFence: <fence>, clearedAt}` with an empty chain. That is the same shape `/clear` writes (`agent-session-conversation-command-record.ts:18-47`). Every agent handles an empty chain as a fresh conversation (`structuredSessionNeverStarted`).
- **Failure (SC-13, amended 2026-11-30):** the switch operation starts the target agent to live, with no dispatch, before it returns. It reuses `startStructuredAgentSessionAgent` (`structured-agent-session-agent-start.ts`). `performSend` journals a message before delivery (`structured-agent-session-turns.ts:106-170`), so a start failure on the first send couldn't keep the message out of the journal. Starting at switch time moves the failure to before anything is typed or sent. On a start failure the host:
  - stops the half-started agent;
  - runs `switchLiveSegment` back to the previous segment;
  - replaces the switch item with a `status` row carrying the error text;
  - returns `{status: 'refused', reason: 'start-failed' | 'not-signed-in' | 'not-installed', detail}`.

  The renderer shows the error row. The composer was never touched. A crash later in the new segment goes through the existing error handling, like any other session.

- **Router rebind:** after the old agent rests, `releaseAcquisition` and `acknowledgeSessionRelease` clear the router's per-session route (`structured-agent-session-adapter-router.ts`, routes keyed by `sessionId`). Then the new acquire runs. `requireAgent(input.identity)` picks the new registration from the live segment's agent. `journal-store.ts:154` (`identity.agent`) is read from the identity set at open, which is why the journal is closed and reopened instead of mutated.
- `src/main/runtime/rpc/methods/structured-agent-session-switch.ts` (new) uses `defineMethod({name: 'agentSession.switchHarness', permission: 'workspace', …})`. Model it on `STRUCTURED_AGENT_SESSION_FORK_METHODS` (`structured-agent-session-fork.ts:191`). Register it wherever the fork array is spread (`structured-agent-session.ts` or `methods/index.ts:95-98`). Add a row to `structured-agent-session-gate-classification.test-fixture.ts`.
- The session's live agent must propagate wherever a client reads it:
  - status stream: `structured-agent-session-status-stream.ts:73`
  - host tabs: `structured-agent-session-host-tabs.ts:89`
  - `host.sessionAgent`: `structured-agent-session-host.ts:199`

  All three read top-level `provider`, which the switch updates. They need a publish after the switch, not a read change.

### Engine: handoff delivery

Back-link: [The first message after a switch](logic.md#the-first-message-after-a-switch), SC-10 to SC-12, SC-14 to SC-18.

- `src/main/native-chat/harness-switch/handoff-builder.ts` (new): `buildHarnessHandoff` as in the contract above. It reuses these pieces:
  - **tool one-liners:** `nativeChatToolLineLabel` (`src/shared/native-chat-tool-line-label.ts:69`), adapting a journal tool-call item to the block shape.
  - **edit counts:** `turn-changes` items per turn.
  - **test counts:** `test-result` items by `callId`.
  - **todos:** `normalizeNativeChatTaskList` (`src/shared/native-chat-task-list.ts`).
  - **approved plan:** the newest `plan` item with `status: 'approved'`.
  - **turn counting:** `nativeChatJournalOrderTurnKeys` (`src/shared/native-chat-turn-grouping.ts:51`).
  - **token estimate:** `estimateHandoffTokens`, from its new shared home.
- `src/main/native-chat/harness-switch/handoff-transcript-file.ts` (new) writes `fullTranscript` to `<nativeChatScratchFolderFor(stateDir, sessionId)>/handoffs/<switchItemId>.md`. Use `nativeChatScratchFolderFor` (`src/main/native-chat/native-chat-scratch-folder.ts:~35`) directly, with `mkdir` and mode `0o700`. Do not use `createNativeChatVisualsDelivery`, which returns null when visuals are off. Check `native-chat-visuals-sweep.ts` and keep the sweep from deleting `handoffs/`.
- **Budget:** `contextWindowTokens` of the target model from the catalog (`src/shared/agent-session-option-catalog-types.ts:53`). When it's absent, use 128,000. The budget is 60% of the window, leaving room for the system prompt, the reply and tool output.
- `src/main/native-chat/agent-session-wire/structured-agent-session-handover.ts:86,127` (setup at `:86`, the `withStoppedHistory` attach at `:127`; `:208` is `dispatchSafely`): when the record has `pendingHandoff` and the send is conversational, build the handoff, write the transcript file, and dispatch `handoffText + '\n\n' + userText` to the adapter. The journal keeps the original body.
  - **conversational:** words, optionally with images, and not starting with a harness native command per `readCommands` / `atRestCommands`.
  - **plan draft:** when `pendingHandoff.planDraft` is set, the fresh segment's permission mode is `ask` regardless of `closestPermissionModeWithin` (SC-15).
  - **revisions on acceptance:** on dispatch `accepted` or `admitted`, revise the switch item to `handoff.state = 'sent'` and clear `pendingHandoff` in the same store transaction.
  - **retention:** on `rejected`, `unknown`, cancel or stop, `pendingHandoff` stays (SC-11). A send `admitted` first and `rejected` later, before its turn opened, puts back `pendingHandoff` and the switch item's earlier `handoff` in one transaction.
  - **stopped-history carry:** apply this hook after the stopped-history carry, and never mark the handoff as stopped history.
- **Catch-up (SC-17):** `kind: 'catch-up'` uses `sinceItemId`, the first item after the resumed segment's `endedAfterItemId`. When the catch-up exceeds the budget, or the resumed segment can't resume, fall back to `kind: 'full'` on a fresh segment, with `handoff.state = 'fresh-fallback'` (SC-18).

### Engine: rewind and fork across segments

Back-link: [Rewind and fork across a switch](logic.md#rewind-and-fork-across-a-switch), SC-19 to SC-22.

- `src/main/native-chat/agent-session-wire/structured-agent-session-rewind.ts:44,113,117` and `src/main/runtime/agent-session-rewind-completion.ts`: when the rewind target item belongs to a dormant segment, the host first runs the switch operation to that segment, with `origin: 'rewind'` and no handoff. It discards every dormant segment that started after the target segment, and every live segment after it, from the record. Then it rewinds:
  - **native:** when the target agent has `capabilities.rewind` and the segment resumes, run that agent's existing rewind (`structuredRewindCut`, `forkForRewind`). When the cut would leave out earlier history the record no longer owes, use the fallback instead: the switch item's handoff was never sent, or its `carriedBy` message is not kept.
  - **fallback:** otherwise found a fresh segment with `pendingHandoff = {kind: 'full', untilItemId: <target>}`.

  The journal truncation reuses the existing epoch machinery (`journal-epoch-replacement.ts`, `journal-context-rewind.ts`), so `switch` items after the target are removed with the other items. Files are never reverted.

- `src/main/runtime/rpc/methods/structured-agent-session-fork.ts:76-187`: `fromItemId`'s segment decides the new chat's agent.
  - **native copy:** used when that segment is live and `agentForksThroughChat` (`agent-resume-argv.ts:110`) holds for it.
  - **seeded copy:** otherwise create the new chat with that agent, the segment's options and account home, a journal opening with the existing `fork` item, and `pendingHandoff = {kind: 'full', untilItemId: fromItemId}`, built from the source journal.
  - **no `unsupported`:** `unsupported` is no longer returned for agents without a native copy.
- **Rewind eligibility:** `eligibleItemIds` for rewind (renderer `use-native-chat-rewind.ts:30-33`, host-provided) includes user messages in dormant segments.

### Engine: downgrade for older clients

Back-link: [Remote, phone and mixed versions](logic.md#remote-phone-and-mixed-versions), SC-29 and SC-30.

- `src/main/runtime/rpc/methods/structured-agent-session-switch-item-capability.ts` (new) mirrors `structured-agent-session-v1-items-capability.ts:19-84`. For a client without `AGENT_SESSION_SWITCH_ITEM_CAPABILITY`, it replaces a `switch` body with `{kind: 'status', text: 'Switched <From> → <To>', tone: 'muted'}`. It never sets the status fields `contextClear`, `turnLifecycle`, `providerFrame` or `threadGoal`.
- It is applied at the three call sites the v1 projector uses: `structured-agent-session.ts:234` (history), `:270` (subscribe), and `structured-agent-session-item.ts:33`.

### Renderer

Back-link: [Picking a harness](logic.md#picking-a-harness), SC-1 to SC-9, SC-19 to SC-26. The mock screens are cited per task.

- **Live agent:**
  - `src/renderer/src/components/chat/session/ChatSession.tsx:77,96-99` and `ChatView.tsx` read the chat's agent from the session status stream, falling back to the tab prop until the first status arrives.
  - `useStructuredAgentSession({agent})` (`src/renderer/src/components/native-chat/use-structured-agent-session.ts`), `useHostStructuredAgent`, `structuredAgentSessionSeedCatalog` and `cacheMsRemaining` (`chat/header/cache-timer.ts:12-38`) take the live agent.
- **Harness roster hook:** `src/renderer/src/runtime/use-switchable-harnesses.ts` (new) takes `(target)` and returns `{agent, state: 'available' | 'unavailable', reason: 'not-installed' | 'signed-out' | 'not-on-host' | 'check-failed' | null, capabilities}[]`. It is built from `useHostStructuredAgent` / `readHostStructuredAgents` (`host-structured-agents.ts:64-95`) and `useHostStructuredAgentAvailability` (`use-host-structured-agent-availability.ts:22-44`). Map the refusal `reason` string to the enum. Model it on `use-new-tab-agent-menu-rows.ts`, but don't reuse it: that one is bound to worktree launch.
- **Per-harness models:** `readHostModelCatalogSnapshot(target, agent)` (`src/renderer/src/runtime/host-model-catalog-snapshots.ts:23-60,136`), plus `agentSession.modelCatalog` through `src/renderer/src/components/native-chat/use-host-model-catalog-upgrade.ts:111` for a harness with no snapshot.
- **Picker (screen _Composer harness picker_: closed, open, unavailable):**
  - `src/renderer/src/components/chat/composer/SettingsChip.tsx:23-171` gains a harness section above the model group, rendered by a new `HarnessSection.tsx` beside it.
  - `settings-options.ts:79-91` `settingsSummary` prefixes the harness label.
  - Disabled harnesses use `Tooltip` for the reason.
  - Selecting a harness calls the new client function, never `setOption`.
  - Shown only when the host advertises the switch capability and more than one harness is listed (SC-4).
- **Client function:** `src/renderer/src/runtime/structured-agent-session-switch-client.ts` (new), modeled on `structured-agent-session-v1-chat-client.ts:~55-82`.
- **`/switch` (screen _slash-command_):**
  - `composer-commands.ts:48-75` adds `'switch'` to `LocalCommandName`.
  - `SuggestionList.tsx:6-100` adds an argument-aware suggestion source that lists `/switch <agent>` rows with the preselected model.
  - `Composer.tsx:256-313` handles it in `choose()`.
  - Composer.tsx is near the max-lines ratchet (485 lines). Put new logic in a new `use-composer-harness-switch.ts` hook.
- **Confirm (screen _Switch confirm_: mid-turn, background, pending):** `src/renderer/src/components/chat/session/SwitchConfirmDialog.tsx` (new), composed from `Dialog` (`components/ui/dialog.tsx`). `useConfirmationDialog` takes only a string description. It is driven by a `busy` result from the RPC, or by local state:
  - `controller.isWorking`
  - `controller.backgroundTasks` (`structuredSessionBackgroundTasksView`, `src/shared/structured-session-background-tasks-view.ts:13-92`)
  - `controller.prompts`

  The back-out action is not destructive (STYLEGUIDE `:369`).

- **Switch row (screen _Chat after a switch_: collapsed, expanded, switched-back, trimmed, failed):**
  - `src/renderer/src/components/chat/chat-turns.ts:24-37,130-323` adds a `switch` `ChatBlock` and a branch in `projectChatTurns`.
  - `turn/Turn.tsx:74-140` adds a case in `BlockView` and in `blockKey`.
  - `turn/SwitchRow.tsx` (new) uses `components/ui/collapsible.tsx` and the `ForkRow` / `ModeMarkerRow` styling.
  - The permission note reuses `modeLabel` from `ModeMarkerRow.tsx:21-43`.
  - The failed state follows `ErrorRow.tsx:8-37`.
  - The full handoff text comes from `agentSession.item` when the wire item is `shortened`.
- **Turn harness and actions (screen _Rewind or fork before the switch_: actions, confirm):**
  - `projectChatTurns` attributes each turn to a segment and agent, using the attribution rule in Data models. It already receives `sessionAgent` and ignores it (`:132`).
  - `Turn.tsx:43-69,154-166` shows a `Badge` "before switch" on turns from an earlier segment.
  - A new `turn/TurnActionsMenu.tsx` (`DropdownMenu`) holds "Rewind here", "Fork from here" and "Copy", each naming the target harness. It wraps the existing `NativeChatRewindAction` rewind request and `forkStructuredAgentSession(target, sessionId, {fromItemId})`.
  - The rewind confirm copy in `use-native-chat-rewind.ts:199-209` names the harness and the count of later turns removed, and adds the fresh-session note when the target has no native rewind.
- **Header:** `chat/header/ChatHeader.tsx:133-261` shows the live agent and model. The meters already reset per segment, because context usage and the newest turn come from the live segment.

### Phone

Back-link: SC-28 to SC-30. Screen _Phone_: picker, older-host.

- `mobile/src/session/MobileNativeChatSessionOptionPickers.tsx:43-240` adds a harness page in the `BottomDrawer` titled "Switch harness on <host>", using the existing `presentation` page navigation.
- `mobile-native-chat-session-option-labels.ts` `mobileModelPillLabel` prefixes the harness.
- A capability check modeled on `mobile/src/session/mobile-native-chat-cli-fork.ts:8-18` and `mobile/src/transport/host-status-gates.ts:148` decides between the harness page and the older-host note "Update Quirky on <host> to switch harness in this chat".
- The switch call goes through the mobile runtime client, the same way the cli-fork action calls its method.
- The switch row renders through the shared projection's system row (`MobileNativeChatMessage.tsx:177-178`).
- The phone declares `AGENT_SESSION_SWITCH_ITEM_CAPABILITY` in `mobile/src/transport/mobile-runtime-client-capabilities.ts:39`.

## DO-NOT-CHANGE fences

- `AGENT_SESSION_JOURNAL_SCHEMA_VERSION` and `journalRowSchemaVersion` (`src/shared/agent-session-journal-types.ts:31,35`). The new kind rides the open union. A row-version bump would make older hosts refuse every journal.
- `src/shared/agent-session-journal-open-union.ts` and `agent-session-journal-body-admission.ts`. These let older builds read unknown kinds. Changing them breaks mixed-version reads.
- **Existing `agentSession.*` params schemas.** They are `.strict()`, so older hosts reject unknown keys. Everything new goes through the new method.
- **Top-level record validation** in `isPersistedAgentSessionRecord` (`agent-session-record.ts:334-385`), and `AGENT_SESSION_RECORD_SCHEMA_VERSION = 2` (`:40`). Older builds must keep reading switched records as valid single-agent records. A schema bump marks every record unreadable on older builds.
- **The reservation identity lock** (`agent-session-reservation-admission.ts:195-203`). It is what stops two agents from claiming one record. The switch changes the record, not the lock.
- **`mobile/rpc-foundation/goldens/**`.** These are recorded, not hand-edited. Re-record with `pnpm --dir mobile run rpc:record` only if an existing scenario changes. The new method is additive.
- **`AGENT_SESSION_V1_CHAT_ITEMS_CAPABILITY` and `V1_CHAT_ITEM_KINDS`.** Their meaning is published as the six kinds. Adding `switch` would hand older v1-capable clients a kind they can't draw.

## Always / Ask / Never

Back-link: [Key decisions and why](logic.md#key-decisions-and-why).

**Always**

- Keep the live segment in the record's top-level fields and only dormant segments in `dormantSegments`.
- Hold the serialize lane and require exit proof before `switchLiveSegment`.
- Build handoffs from the journal (root-agent items only), never from provider session files or a model call.
- Keep the user's text as the journaled body. The handoff goes only to the adapter.
- Gate the method on the host capability, and the item on the client capability.
- Use `translate()` with catalog entries for every new string, and STYLEGUIDE tokens and primitives (`Popover`, `Dialog`, `DropdownMenu`, `Tooltip`, `Badge`, `Collapsible`).
- Consider folder workspaces. Nothing in the switch assumes a git worktree.

**Ask** (Tier 2, with the default noted)

- If a harness's adapter can't cleanly rest and re-acquire under a different agent in one process lifetime: default is to stop and surface it, not to restart the host.
- If an older client without the registered-agents capability would lose sight of a chat switched to a registered agent: default is to accept it as existing behavior for that client and log it.

**Never**

- Mirror the live segment inside `dormantSegments`.
- Add a field to an existing `agentSession.*` params schema.
- Send thinking blocks, raw tool output or provider metadata across harnesses.
- Let a switch raise the permission mode.
- Revert files on rewind.
- Run the full test suite locally, or `pnpm typecheck`. Use scoped typechecks, one at a time.

## Cross-cutting

Back-link: [Remote, phone and mixed versions](logic.md#remote-phone-and-mixed-versions), [Status & amendments](logic.md#status--amendments).

- **Mixed versions.**
  - An older host never advertises the switch capability, so no client sends it.
  - An older client gets `switch` downgraded to a status row.
  - An older build reading a switched record sees the live harness and ignores `dormantSegments`. It preserves them unless it rewrites the whole record from a typed struct, so check that `encodeAgentSessionRecord` on the current build round-trips unknown fields.
  - **Known limit:** a client without `agent-session.structured.registered-agents.v1` already can't see chats on registered agents. A chat switched to pi or an ACP agent becomes invisible to it. This is existing policy (`src/main/runtime/rpc/methods/structured-agent-session-policy.ts:~44-90`, `clientRendersStructuredAgent`).
- **Session id prefix.** A chat keeps its original `${agent}_<uuid>` id after a switch. `isStructuredAgentSessionIdFor` (`src/shared/structured-agent-session-create.ts:54`) has one caller, `refuseSessionIdForAnotherAgent` (`src/shared/rpc-contract/agent-launch-params.ts:~172-182`). That caller validates caller-minted ids on `agent.launch` for new sessions only. A switched chat is restored, resumed and switched through `agentSession.*` and the restart resume set, never through `agent.launch`, so the refinement doesn't change. Never route an existing session through `agent.launch`, and never add the prefix check to `agentSession.*` paths.
- **Remote.** The operation, the builder and the transcript file all run on the host that owns the chat. The renderer only calls the method.
- **Security.** The transcript file lives in the chat's scratch folder (mode `0o700`). The handoff carries only text the user and agents already exchanged in this chat.
- **Rollback.** A build without this feature ignores `dormantSegments` and `pendingHandoff`. A pending handoff is lost on downgrade, and the chat continues on the live harness.

## Testing strategy

Run one file at a time: `QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>`.

- `src/shared/agent-session-segment.test.ts` (new): dormant segment validation, per-segment chain rules, stored-form round trip, and older-shape reads.
- `src/shared/agent-chat-permission-mode.test.ts`: `closestPermissionModeWithin` against the SC-23 table, plus antigravity.
- `src/main/native-chat/harness-switch/handoff-builder.test.ts` (new):
  - SC-14 ordering and content
  - SC-15 draft pin
  - SC-16 trimming arithmetic and marker
  - catch-up slicing
  - `untilItemId` cut
  - subagent rows excluded
  - attachments as paths
- `src/main/native-chat/harness-switch/harness-switch-operation.test.ts` (new), on the rpc test fixture (`structured-agent-session-rpc.test-fixture.ts`):
  - SC-5 idle switch: record fields, switch item, no dispatch
  - SC-6 to SC-9 busy results and carry
  - SC-17 and SC-18 switch-back resume or fallback
  - SC-13 start failure at switch time restores the previous segment and refuses with `start-failed`
  - a pending rewind refuses with `rewind-in-progress`
  - `launchArgs` move with their segment, and `provenHandleLinkId` is cleared
  - SC-25 account gone
- `src/main/native-chat/agent-session-wire/structured-agent-session-handover.test.ts`, or a new sibling, covers handoff attached once:
  - kept pending on rejection (SC-11)
  - skipped for a leading native command (SC-12)
  - journaled body unchanged (SC-10)
- Rewind and fork across segments: extend `structured-agent-session-rewind.test.ts` and `structured-agent-session-fork.test.ts` for SC-20 to SC-22.
- `src/main/runtime/rpc/methods/structured-agent-session-switch-item-capability.test.ts` (new): downgrade text, plus pass-through for capable clients. Add a cross-version case in `tests/e2e/cross-version-wire/` beside the existing downgrade tests.
- Renderer:
  - `chat-turns.test.ts`: switch block and segment attribution.
  - `SettingsChip.test.tsx`: harness section, disabled reasons, SC-4.
  - `composer-commands.test.ts`: `/switch`.
  - A new `SwitchConfirmDialog.test.tsx` and `SwitchRow.test.tsx`.
- Mobile: a test next to the option pickers for the harness page and the older-host note.
- **Gates per task:** the scoped typecheck for the touched project (`pnpm typecheck:node`, `typecheck:web`, or `typecheck:cli` when `src/shared` is touched, one after another), `oxlint` on changed files, and `pnpm run verify:rpc-params-catalog` after regenerating with `pnpm run generate:rpc-params-catalog` for the new method.

## Non-goals

- Automatic switching on usage limits or outages.
- A CLI switch command.
- Terminal-pane agents and legacy bridge chats.
- Model-written summaries.
- Translating MCP, skills or hook config between harnesses.
- A chat-wide usage total.
- Reverting files on rewind.
- Changing which agents support native fork.
