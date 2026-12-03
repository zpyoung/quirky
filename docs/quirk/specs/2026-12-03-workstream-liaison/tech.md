# Workstream liaison: tech spec

**Status:** Reviewed (2026-12-03) · Logic spec: [logic.md](logic.md) · Mock: [mock/mock.html](mock/mock.html) · Builds on [#768 tech spec](../2026-12-01-workstreams/tech.md)

All paths are relative to the repo root. Feature code stays in the `fork-workstreams` folders. Line numbers are as of `9dbc4458b3`.

## Architecture

([logic: Conceptual model](logic.md#conceptual-model))

The liaison is a **second structured agent session per workstream**, launched, supervised and restarted the same way #768 handles the orchestrator. The decision ledger is **new arrays on the existing workstream record**. The protocol is **new `workstream_signal` kinds** on the existing orchestration mailbox. Nothing below adds a transport, a `MESSAGE_TYPES` value, or an orchestration DB migration.

- **Record** (`src/shared/fork-workstreams/workstream-types.ts`, `workstream-schema.ts`): adds `liaison`, `decisions`, `rules`, `settings.liaisonEnabled`. All are additive with defaults, and `schemaVersion` stays `1`.
- **Liaison session**: has its own orchestration Run whose coordinator is the liaison session. Mail to `run:<liaison.runId>` wakes the liaison through the existing coordinator pointer delivery (`supervisor-registration.ts:72-90`). The liaison Run carries **no** `workstream_id`, so `workstreamForRun` never treats it as the workstream's Run. A new hook refuses worker starts from it.
- **Ledger service** (`src/main/fork-workstreams/workstream-decisions.ts`, new): domain rules for decision requests, settlement, precedent checks, the floor, reopen, rules, and batching. It is backed by `WorkstreamRecordBook.mutate`.
- **Decision asks**: every decision waiting on you is also an ask in the existing ask registry (`src/main/fork-ask-question-tool/ask-registry.ts`), anchored to the liaison's chat pane. That is the single settlement path, as #768 escalations use. It also makes older clients and mobile see and answer decisions as ordinary asks (SC-11).
- **Supervisor** (`workstream-supervisor.ts`): death and restart handling covers both roles. It emits the new signal kinds and runs the batch window timer.
- **Renderer**: a new top-level `workstream-dashboard` view embeds the liaison's chat and the Decisions, Progress, Team and Delivery cards. It adds Decision detail and Standing rules sheets, plus a synthesized `workstream-decision-batch` chat block.
- **CLI**: adds `quirky workstream decision|report|directive|rule …`.
- **Mobile**: adds a condensed dashboard route.
- **Capability**: `workstream-liaison.v1` gates every new RPC and UI entry point.

## Code references

### Create

| Path                                                                                                                                                                                                                | Holds                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/fork-workstreams/liaison-capability.ts`                                                                                                                                                                 | `WORKSTREAM_LIAISON_RUNTIME_CAPABILITY = 'workstream-liaison.v1'`                                                                                     |
| `src/shared/fork-workstreams/workstream-decision-types.ts`                                                                                                                                                          | `Decision`, `DecisionSettlement`, `StandingRule`, `WorkstreamLiaison`, `LiaisonEnvelope` (Data models)                                                |
| `src/shared/fork-workstreams/workstream-decision-schema.ts`                                                                                                                                                         | zod schemas for the above, using `openEnum` (`src/shared/zod-salvage.ts:92`) and `z.looseObject`                                                      |
| `src/shared/fork-workstreams/workstream-decision-rules.ts`                                                                                                                                                          | Pure checks: `precedentAllows(record, decision, precedentId)`, `floorOf(decision)`, `nextDecisionNumber(record)`, `decisionsInBatch(record, batchId)` |
| `src/shared/fork-workstreams/liaison-preamble.ts`                                                                                                                                                                   | `buildLiaisonPreamble({workstreamName, folderPath, mode})`, using the same data-quoting as `orchestrator-preamble.ts:5`                               |
| `src/main/fork-workstreams/workstream-decisions.ts`                                                                                                                                                                 | `WorkstreamDecisions`: request, settle, pass, answer, reopen, rules, and the batch window (Contracts)                                                 |
| `src/main/fork-workstreams/workstream-liaison-lifecycle.ts`                                                                                                                                                         | Liaison launch, stop, enable and disable. Launch and resume reuse the in-process helpers in `registration.ts`                                         |
| `src/renderer/src/components/fork-workstreams/dashboard/WorkstreamDashboardPage.tsx`                                                                                                                                | The dashboard page (mock: _Workstream dashboard_, all four states)                                                                                    |
| `src/renderer/src/components/fork-workstreams/dashboard/` (`DashboardHeader.tsx`, `DashboardStatusStrip.tsx`, `DecisionsCard.tsx`, `ProgressCard.tsx`, `TeamCard.tsx`, `DeliveryCard.tsx`, `LiaisonDownBanner.tsx`) | Dashboard parts                                                                                                                                       |
| `src/renderer/src/components/fork-workstreams/DecisionDetailSheet.tsx`, `StandingRulesSheet.tsx`                                                                                                                    | Mock: _Decision detail_, _Standing rules_                                                                                                             |
| `src/renderer/src/components/fork-workstreams/WorkstreamDecisionBatchRow.tsx`                                                                                                                                       | Synthesized chat block: the batch of decisions waiting on you, inside the liaison chat                                                                |
| `src/renderer/src/components/fork-workstreams/locales-dashboard/{en,es,fr,ja,ko,zh}.json`                                                                                                                           | Strings under `components.fork-workstreams.dashboard.*`                                                                                               |
| `mobile/src/fork-workstreams/WorkstreamDashboardScreen.tsx`, `mobile/app/h/[hostId]/workstream/[workstreamId].tsx`                                                                                                  | Condensed mobile dashboard (mock: _Quirky Mobile dashboard_)                                                                                          |

### Modify

| Path                                                                                                                                                                                                                                                                   | Change                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/fork-workstreams/workstream-types.ts` `Workstream` (:82-100), `WorkstreamSettings` (:77), `WorkstreamActor` (:3), `ActivityKind` (:35-49)                                                                                                                  | Add `liaison`, `decisions`, `rules`, and `settings.liaisonEnabled`. Add `'liaison'` to `WorkstreamActor`. Add activity kinds `decision-requested`, `decision-settled`, `decision-reopened`, `rule-changed`, `liaison-restarted`, `liaison-toggled`                                     |
| `src/shared/fork-workstreams/workstream-schema.ts` (:31 `ACTIVITY_KIND_VALUES`, :99 `workstreamSchema`, :111 settings)                                                                                                                                                 | Schemas for the new fields: `decisions`/`rules` `.default([])`, `liaison` `.default(null)`, `liaisonEnabled` `.default(false)`. Actor `openEnum` fallback `'orchestrator'`                                                                                                             |
| `src/shared/protocol-version.ts` `RUNTIME_CAPABILITIES` (:198) and `src/shared/protocol-version-published-capabilities.test.ts`                                                                                                                                        | Append the new capability. Do **not** bump `RUNTIME_PROTOCOL_VERSION`                                                                                                                                                                                                                  |
| `src/shared/fork-workstreams/workstream-rpc-contract.ts` (:12, :36, :43)                                                                                                                                                                                               | New methods, their params/result schemas, mobile list, and error codes (Contracts → RPC)                                                                                                                                                                                               |
| `src/main/fork-workstreams/workstream-escalation-port.ts` `STABLE_CODE_FOR_WORKSTREAM_ERROR`                                                                                                                                                                           | A stable code for each new error code (tsc enforces the pair)                                                                                                                                                                                                                          |
| `src/main/runtime/rpc/methods/fork-workstreams/workstreams.ts` (:115 `WORKSTREAM_METHODS`, :58 `callerOf`, :88 `resolveMutationTarget`)                                                                                                                                | `defineMethod` per new method. `callerOf` also recognizes the liaison session                                                                                                                                                                                                          |
| `src/shared/rpc-contract/rpc-params-catalog.generated.ts`                                                                                                                                                                                                              | Regenerate with `pnpm run generate:rpc-params-catalog`. Never hand-edit                                                                                                                                                                                                                |
| `src/main/runtime/runtime-rpc/runtime-rpc-mobile-method-routing.ts` (:202-206)                                                                                                                                                                                         | Route `workstream.decisionAnswer` and `workstream.decisionReopen`                                                                                                                                                                                                                      |
| `src/shared/fork-workstreams/workstreams-bridge-contract.ts` (:24), `src/preload/api/workstreams-bridge.ts`                                                                                                                                                            | Bridge entries for the user-facing methods                                                                                                                                                                                                                                             |
| `src/main/fork-workstreams/workstream-service.ts` (:102 `resolveId`, :126 `actorFor`, :152 `updateSettings`, :311 `milestone`)                                                                                                                                         | `actorFor` returns `'liaison'` for the liaison's verified session. `updateSettings` accepts `liaisonEnabled` and calls the liaison lifecycle. `milestone` also signals the liaison when it is running                                                                                  |
| `src/main/fork-workstreams/workstream-lifecycle.ts` (:91-131 create, :156 `launchOrchestrator`, :229 close, :291 reopen)                                                                                                                                               | Create: when `liaisonEnabled` (default `true` for new workstreams), create the liaison Run and launch the liaison after the orchestrator. Close: stop the liaison. Reopen: relaunch it when enabled                                                                                    |
| `src/main/fork-workstreams/workstream-supervisor.ts` (:13 `WorkstreamSignalKind`, :21 `WorkstreamSignal`, :177 `signal`, :294 `onSessionDeath`, :320 `checkAll`, :341 `restartIfDead`, :369 `restart`, :518 `findMemberWorker`)                                        | New kinds and envelope fields. `signal` takes a target role. Death and restart cover the liaison. `findMemberWorker` never returns the liaison or the orchestrator                                                                                                                     |
| `src/main/fork-workstreams/supervisor-registration.ts` (:72-90 `createMailbox`, :110 `createOrchestratorRuntime`, :162-166 roll-up, :186-204 notify)                                                                                                                   | `enqueue` addresses either the orchestrator Run or the liaison Run, and sets `threadId` to the decision id when the envelope has one. Install `WorkstreamDecisions`. Add the batch notification                                                                                        |
| `src/main/fork-workstreams/workstream-escalation.ts` (:180 `escalate`), `workstream-types.ts` `WorkstreamEscalateParams` (:173-181), `workstream-rpc-contract.ts` escalate params, `src/cli/fork-workstreams/specs.ts` escalate                                        | Add optional `floor: 'scope-change' \| 'irreversible'` (closed request enum) and CLI `--floor`. When the liaison is enabled, `escalate` files a decision request with `source.kind = 'worker-escalation'` instead of registering an ask, so existing orchestrator prompts keep working |
| `src/main/fork-workstreams/registration.ts` (:233 `launchOrchestratorInProcess`, :274 `resumeOrchestratorInProcess`, :422 `mintOrchestratorSessionId`)                                                                                                                 | Generalize to take a role and a chat name. Do not change orchestrator behavior                                                                                                                                                                                                         |
| `src/main/runtime/orchestration/workstream-worker-hooks.ts`                                                                                                                                                                                                            | Add `isLiaisonRun(runId): boolean` (default `false`) and `onClientChatSend` (default no-op). Widen `workstreamForOrchestratorSession`'s result with `role`                                                                                                                             |
| `src/main/runtime/rpc/methods/structured-agent-session-send-compatibility.ts` (:19)                                                                                                                                                                                    | Call `onClientChatSend` after a successful client send (Step-in observer)                                                                                                                                                                                                              |
| `src/main/runtime/rpc/methods/orchestration/worker/workers.ts` (~:38-45)                                                                                                                                                                                               | Refuse a worker start whose Run is a liaison Run: `liaison_cannot_start_workers`                                                                                                                                                                                                       |
| `src/shared/fork-workstreams/orchestrator-preamble.ts` (:11)                                                                                                                                                                                                           | New input `liaison: boolean`. When true, add the decision-request, report and "never address the user" instructions                                                                                                                                                                    |
| `src/shared/notification-settings-types.ts`                                                                                                                                                                                                                            | Add the notification source `workstream-decisions`                                                                                                                                                                                                                                     |
| `src/shared/top-level-view.ts` (:16), `src/renderer/src/app-shell/AppWorkspaceShell.tsx` (:93), `src/renderer/src/store/right-sidebar-route.ts`, `src/shared/rpc-contract/client-ui-params.ts`, `src/main/persistence/applying-settings/ui-selection-normalization.ts` | Add the view id `workstream-dashboard` with a `workstreamId` selection, routed like `workstreams-archive`                                                                                                                                                                              |
| `src/renderer/src/components/fork-workstreams/WorkstreamsSidebarSection.tsx` (:65-68 `openOrchestrator`) and `workstream-sidebar-rows.tsx` (:174, :245)                                                                                                                | When liaison-capable and `liaisonEnabled`, the header row opens the dashboard. The orchestrator row stays as the step-in entry                                                                                                                                                         |
| `src/renderer/src/components/chat/chat-turns.ts` (:43), `chat/turn/Turn.tsx` (:184-185), `src/renderer/src/components/chat/ChatView.tsx` (:122-131)                                                                                                                    | Add the synthesized block `workstream-decision-batch`, interleaved into the **liaison's** chat the way `interleaveWorkstreamActivity` interleaves into the orchestrator's                                                                                                              |
| `src/renderer/src/components/fork-workstreams/workstream-activity-interleave.ts` (:9)                                                                                                                                                                                  | Add `workstreamForLiaisonSession` beside `workstreamForOrchestratorSession`                                                                                                                                                                                                            |
| `src/renderer/src/fork-workstreams/workstream-selectors.ts`, `workstreams-slice.ts` (:92-116 sweep)                                                                                                                                                                    | Selectors for decisions, batches, rules and liaison state. The sweep also covers superseded liaison tabs                                                                                                                                                                               |
| `src/renderer/src/components/fork-workstreams/localization-catalog.ts`, `src/renderer/src/i18n/fork-localization-catalogs.ts` (:76)                                                                                                                                    | Register `locales-dashboard`                                                                                                                                                                                                                                                           |
| `src/cli/fork-workstreams/specs.ts` (:6), `handlers.ts` (:140), `format.ts`                                                                                                                                                                                            | New commands (Contracts → CLI)                                                                                                                                                                                                                                                         |
| `mobile/src/fork-workstreams/use-workstreams.ts` (:104 `useWorkstreams`, :57 `WorkstreamEntry`, :161 `workstreamSessionHref`), `WorkstreamListSection.tsx` (:48)                                                                                                       | Keep `decisions`, `rules` and `liaison` from `workstream.get`. A list row opens the dashboard route when the host is liaison-capable and the liaison is enabled                                                                                                                        |

## Contracts & interfaces

### Roles and callers ([logic: Key decisions](logic.md#key-decisions--rationale))

- **Liaison caller.** A caller is the liaison when its **verified** session (`orchestration-caller-identity.ts:20`) equals `workstream.liaison.agentSessionId`. Never trust a self-declared hint.
- **Who may call what.** A disallowed caller gets `caller_not_allowed {role}`.

  | Method                                        | Allowed callers                                                 |
  | --------------------------------------------- | --------------------------------------------------------------- |
  | `decisionRequest`, `report`                   | orchestrator                                                    |
  | `decisionSettle`, `decisionPass`, `directive` | liaison                                                         |
  | `decisionAnswer`, `decisionReopen`            | user only; any agent caller is refused, like `escalationAnswer` |
  | `ruleAdd`, `ruleRemove`                       | user or liaison                                                 |
  | `setLiaisonEnabled`                           | user                                                            |

- **Liaison write limits.**
  - The liaison is launched with the same agent-side permission scoping as the orchestrator (#768 tech §Boundary, agent-side limit).
  - The hook becomes `workstreamForOrchestratorSession(agentSessionId): {workstreamId: string; role: 'orchestrator' | 'liaison'} | null`, resolving both sessions. Its existing callers keep working unchanged because they read only `workstreamId`: `public-contract-gate.ts:155,291`, `orchestration-session-caller.ts:138` and `workstream-boundary-gate.ts:91`.
  - The boundary rule therefore applies to the liaison exactly as to the orchestrator. Its Quirky mutations against a non-member ask you.
  - The new `workstream.*` methods behave as #768's orchestrator-facing `workstream.*` mutations already do for the orchestrator (`todoAdd`, `log`, `escalate`). They resolve no target worktree outside the workstream, so `decisionSettle`, `directive` and the rest never park on approval. A test asserts that (Testing strategy).
- **No workers.** `workers.ts` refuses a start whose Run satisfies `isLiaisonRun`, with `liaison_cannot_start_workers`. No worktree, terminal or row is created.

### WorkstreamDecisions ([logic: Data flow](logic.md#data-flow))

CONTRACT:

```
request(id, {question, options: {id,label,description?}[], refs: {todoIds: string[]; workerSessionIds: string[]},
             floor: 'scope-change'|'irreversible'|null, source: {kind: 'orchestrator'|'worker-escalation'; workerSessionId?: string; requestId?: string}}) -> Decision
settle(id, decisionId, {optionId?: string; text?: string; precedentId: string}) -> Decision        // liaison only
pass(id, decisionId, {question?: string; options?: Option[]}) -> Decision                           // liaison only; rewrite optional
answer(id, decisionId, {optionId?: string; text?: string}) -> Decision                               // user only
reopen(id, decisionId, {optionId?: string; text?: string}) -> Decision                              // user only
addRule(id, {text, fromDecisionId?: string}) -> StandingRule
removeRule(id, ruleId) -> void
```

- **request.**
  1. Assigns `number` with `nextDecisionNumber` (1-based per workstream, never reused) and sets `state: 'awaiting-liaison'`.
  2. Appends a `decision-requested` activity entry.
  3. If the liaison is running, signals it `decision-requested`. Otherwise the decision goes straight to the fallback (below).
  4. Returns at once. The orchestrator is never blocked by the call.
- **settle.**
  1. Refused unless `state === 'awaiting-liaison'`.
  2. Refused with `decision_on_floor` when `floor !== null`.
  3. Refused with `precedent_not_allowed` unless `precedentAllows` holds.
  4. On success: `state: 'settled'`, `settlement: {by: 'liaison', precedentId, …}`, a `decision-settled` activity entry, and a `decision-answered` signal to the orchestrator. No notification.
- **precedentAllows(record, decision, precedentId).** True only when `precedentId` names one of these:
  - a `Decision` in the **same record** with `settlement.by === 'user'`, `retired === false`, and `floor === null`;
  - or a `StandingRule` in the same record with `removedAt === null`.
    It is false for a liaison-settled decision, and false for an id from any other record.
- **pass.** Moves `awaiting-liaison → waiting-on-you`. It stores any rewrite in `presented`, registers the decision's ask (below), and adds the decision to the open batch.
- **answer.** Settles a `waiting-on-you` decision through the registry: `registry.answer(askId, …)`, then `onAskChanged → settle`. That gives one path whether you answer on the dashboard, mobile, an AskCard, or an older client. It signals `decision-answered` to the orchestrator and to the liaison.
- **reopen.**
  1. Allowed only on a `settled` decision.
  2. Pushes the current settlement onto `history` and sets `settlement: {by: 'user', reopened: true, …}`.
  3. If the replaced settlement cited a precedent, marks that precedent retired: `Decision.retired = true`, or `StandingRule.removedAt = now`.
  4. Appends `decision-reopened` and signals `decision-corrected` to the orchestrator.
- **Rules.**
  - `addRule` appends a rule and signals `rule-changed` to the liaison when the caller is the user.
  - `removeRule` sets `removedAt`; it never deletes, so precedent history stays readable.
  - Both append `rule-changed`.
- **Who declares the floor.** Quirky enforces that a decision with a floor is never settled by the liaison and always reaches you. Quirky can't infer _which_ decisions are scope changes or irreversible from their text. The orchestrator declares those with `--floor`, and the preamble requires it to. `workstream.escalate` gains an optional, closed `floor` param, so a worker escalation can carry the classification the orchestrator gives it. This is an accepted limit: a mis-declared floor is visible in Decision detail and correctable with Reopen.
- **The floor's first category.** Actions outside the workstream that Quirky asks you to approve never become decisions: they still go through the #768 approval gate, which always asks you. The ledger's `floor` covers the other two categories.
- **Errors.** `decision_not_found`, `decision_state` `{state}`, `decision_on_floor`, `precedent_not_allowed`, `rule_not_found`, `caller_not_allowed`, `liaison_not_enabled`, plus every #768 common error. The record is unchanged when any is raised.

### Decision asks and batches ([logic: SC-1, SC-2, SC-9, SC-11](logic.md#behavior--scenarios))

- **One ask per decision.**
  - Each `waiting-on-you` decision registers one ask (request id `workstream-decision:<workstreamId>:<decisionId>`), anchored to the liaison's pane: `structuredAgentSessionPaneKey(structuredAgentSessionTabId(liaisonSessionId), liaisonSessionId)`.
  - The ask's question uses `presented` when set, else the original.
  - A select with options, or text when there are none.
- **Batches.** The first decision that goes `waiting-on-you` while no batch is open opens one: `batchId`, `openedAt`.
  - The batch sends when `DECISION_BATCH_WINDOW_MS` (`180_000`) has elapsed since it opened, or at once when the workstream can't move. "Can't move" means the server-side roll-up (`workstream-rollup-port.ts`) reports `working === 0` and the orchestrator session isn't working.
  - On send, it stamps `sentAt` on each decision and dispatches **one** notification: source `workstream-decisions`, `notificationId: workstream-decisions:<workstreamId>:<batchId>`. Its title is "N decisions need you" and its target is the dashboard.
  - The notification is dismissed when the batch's last decision settles.
  - Decisions arriving after `sentAt` open the next batch.
- **Floor decisions.** A decision with `floor !== null` skips the liaison. `request` moves it straight to `waiting-on-you` with its `floor` recorded.
- **Listener.** `WorkstreamDecisions` takes the ask registry as a dependency and installs its own `onAskChanged` listener. The listener handles only request ids with the `workstream-decision:` prefix, so it never double-handles #768 escalation asks. It ignores cancellations carrying the re-anchor marker.
- **Notifications.** The registry never notifies on its own. Notifications are raised by the caller, as `WorkstreamEscalations` does at `workstream-escalation.ts:222`. Decision asks on the liaison pane raise none per ask.
- **Restoration.** On startup, open decision asks are restored the way escalations are (`workstream-escalation.ts` `start(restored)`), keyed by the request-id prefix.

### Decision routing by liaison state

| Liaison                             | `request` (no floor)                                               | `request` (floor)                      | Where a waiting decision's ask lives | Notification                     |
| ----------------------------------- | ------------------------------------------------------------------ | -------------------------------------- | ------------------------------------ | -------------------------------- |
| Enabled, running                    | `awaiting-liaison`, signal the liaison                             | `waiting-on-you`, joins the open batch | Liaison pane                         | One per batch                    |
| Enabled, `starting` or `restarting` | `awaiting-liaison`; the liaison reads `decision list` once running | `waiting-on-you`, joins the open batch | Liaison pane                         | One per batch                    |
| Enabled, `stopped`                  | `waiting-on-you` at once                                           | `waiting-on-you` at once               | Orchestrator pane                    | One per decision (`pending-ask`) |
| Disabled                            | `waiting-on-you` at once                                           | `waiting-on-you` at once               | Orchestrator pane                    | One per decision (`pending-ask`) |

### Fallback when the liaison isn't running ([logic: SC-7, SC-10](logic.md#behavior--scenarios))

- **When it applies.** The liaison is "not running" when `settings.liaisonEnabled === false`, or when `liaison.state` is `'stopped'`.
- **What happens to decisions.** In that case `request` moves the decision to `waiting-on-you` and registers its ask on the **orchestrator's** pane, the same pane #768 escalations use. Each ask raises its own `pending-ask` notification, as `workstream-escalation.ts:222` does. No batching applies.
- **Disabling or a dead liaison.** When you turn the liaison off, or its restart budget runs out:
  - Every `awaiting-liaison` decision moves to the fallback.
  - Every `waiting-on-you` decision's ask is **re-anchored** to the orchestrator's pane. `registry.cancel(askId, 'agent')` is called with a re-anchor marker, so `onAskChanged` does not settle the decision. The ask is then re-registered on the new pane with a **generation-suffixed request id** (`workstream-decision:<workstreamId>:<decisionId>:r<n>`), because the ask registry is idempotent on request id (`ON CONFLICT(request_id) DO NOTHING`) and would hand back the cancelled row. The decision records the new `askId`, and each re-anchored ask raises its own `pending-ask` notification. The open batch's notification is dismissed.
  - That is what puts a waiting decision on an escalation card in the orchestrator chat (SC-7, SC-10).
- **Re-enabling or a liaison restart.** Decisions already on the orchestrator pane stay there until they are answered. New decisions follow the running-liaison path.
- **Worker escalations.** `workstream.escalate` behaves exactly as in #768 while the liaison is not running.

### Liaison lifecycle ([logic: Data flow → Starting, Failure and restart, Turning it off](logic.md#data-flow))

- **Create.**
  1. After the orchestrator launches, create a second Run with `coordinatorSessionId` = the minted liaison session id and **no** `workstreamId`.
  2. Record `liaison.runId`.
  3. Launch through the generalized in-process launcher with `buildLiaisonPreamble` plus the brief. Chat name: `"<workstream name> · Liaison"`.
  4. Persist the record before the launch, as #768 does. A launch failure leaves `liaison.state = 'stopped'` and the fallback applies.
- **Supervision.** The supervisor applies the #768 orchestrator rules to the liaison: death evidence, a 2 s settle, resume first and then a fresh launch with `mode: 'restart'`, a budget of 3 restarts per 10 minutes, and `rebindCoordinator` on the liaison Run. A restarted liaison's preamble tells it to read the ledger (`quirky workstream decision list`) and the docs before acting.
- **Enable and disable.**
  - `setLiaisonEnabled(true)` on a workstream without a liaison runs the create steps above, then signals the orchestrator `liaison-changed {enabled: true}`.
  - `setLiaisonEnabled(false)` stops the liaison session, keeps the ledger, applies the fallback, and signals `liaison-changed {enabled: false}`.
  - Existing records load with `liaisonEnabled: false` (schema default). New workstreams are created with `true`.
- **Close and reopen.** Close stops the liaison. Reopen relaunches it when enabled.

### Protocol: signals ([logic: Conceptual model → liaison protocol](logic.md#conceptual-model))

All messages are `type: 'workstream_signal'` rows. The envelope is the JSON `payload`, and `thread_id` is the decision id when one applies. `WorkstreamSignal` gains a target and an envelope:

CONTRACT:

```
signal(workstreamId, target: 'orchestrator'|'liaison', s: {kind, subject, summary, by?, answer?, envelope?: LiaisonEnvelope}) -> void
```

| Kind                         | To                                          | Sent when                                                        |
| ---------------------------- | ------------------------------------------- | ---------------------------------------------------------------- |
| `decision-requested`         | liaison                                     | `request` with the liaison running                               |
| `decision-answered`          | orchestrator, and liaison when `by: 'user'` | `settle` or `answer`                                             |
| `decision-corrected`         | orchestrator                                | `reopen`                                                         |
| `liaison-directive`          | orchestrator                                | `directive`                                                      |
| `orchestrator-report`        | liaison                                     | `report` or `milestone` with the liaison running                 |
| `user-messaged-orchestrator` | liaison                                     | You send a message in the orchestrator's chat (Step-in observer) |
| `rule-changed`               | liaison                                     | You add or remove a rule                                         |
| `liaison-changed`            | orchestrator                                | The liaison is enabled or disabled                               |

- **Dedupe.** The #768 `(kind, subject)` dedupe stays for the existing kinds. For the new kinds, `subject` is the decision id, or a fresh ulid for directives and reports, so distinct messages never collapse.
- **Priority.** `decision-requested`, `decision-corrected` and `liaison-directive` are `high`. The rest are `normal`.
- **Summary.** It stays one line, ids plus a short text, and never a transcript. The full text lives in the envelope's `body`, capped at 2,000 characters.

### Step-in observer ([logic: SC-8](logic.md#behavior--scenarios))

- **Hook point.** `sendStructuredAgentSessionForClient` (`src/main/runtime/rpc/methods/structured-agent-session-send-compatibility.ts:19`, the `agentSession.send` handler) calls a new port, `onClientChatSend({sessionId, text})`, after a successful send.
- **Who triggers it.** Only calls without a verified orchestration session caller count: a renderer or mobile client, meaning you. Agent-to-agent sends never trigger it.
- **What it sends.** The port lives in `src/main/runtime/orchestration/workstream-worker-hooks.ts`, with a no-op default. Its workstream implementation signals `user-messaged-orchestrator` to the liaison when `sessionId` is the orchestrator of a workstream whose liaison is running. The envelope `body` is the first 2,000 characters of the text.

### RPC surface (`workstream-rpc-contract.ts`)

CONTRACT:

```
workstream.decisionRequest({id?, question, options, refs?, floor?, workerSessionId?, requestId?}) -> {decision}     // orchestrator
workstream.decisionSettle({id?, decisionId, optionId?, text?, precedentId}) -> {decision}                            // liaison
workstream.decisionPass({id?, decisionId, question?, options?}) -> {decision}                                        // liaison
workstream.decisionAnswer({id, decisionId, optionId?, text?}) -> {decision}                                          // user; mobile
workstream.decisionReopen({id, decisionId, optionId?, text?}) -> {decision}                                          // user; mobile
workstream.decisionList({id?, state?}) -> {decisions: Decision[]; rules: StandingRule[]}                             // read
workstream.report({id?, text, milestone?: boolean, refs?}) -> void                                                    // orchestrator
workstream.directive({id?, text, refs?}) -> void                                                                      // liaison
workstream.ruleAdd({id?, text, fromDecisionId?}) -> {rule}                                                            // user or liaison
workstream.ruleRemove({id?, ruleId}) -> void                                                                          // user or liaison
workstream.setLiaisonEnabled({id, enabled}) -> {workstream}                                                           // user
```

- `id?` resolves from the verified caller, as the #768 orchestrator-facing calls do.
- `report` with `milestone: true` also raises the #768 milestone notification.
- Every method is gated on `workstream-liaison.v1`. A desktop or mobile client treats `method_not_found` or `forbidden` as "no liaison" and keeps the #768 UI.
- Request-param enums (`floor`, `state`) are closed. Record and result enums use `openEnum`.

### CLI ([logic: Data flow](logic.md#data-flow))

COMMAND:

```
quirky workstream decision request --question <q> --option <id>=<label>... [--todo <id>]... [--worker <session>]... [--floor scope-change|irreversible] [--request <id>]
quirky workstream decision settle <decisionId> (--option <id> | --text <t>) --precedent <decisionId|ruleId>
quirky workstream decision pass <decisionId> [--question <q>] [--option <id>=<label>]...
quirky workstream decision list [--state awaiting-liaison|waiting-on-you|settled] [--json]
quirky workstream report "<text>" [--milestone] [--todo <id>]...
quirky workstream directive "<text>" [--todo <id>]...
quirky workstream rule add "<text>" [--from <decisionId>]
quirky workstream rule remove <ruleId>
```

The orchestrator preamble (with `liaison: true`) names `decision request`, `report` and `milestone`, and tells it never to address the user. It must pass `--floor scope-change` for changes to scope or acceptance criteria, and `--floor irreversible` when a worker's question says the action is irreversible. The liaison preamble names `decision list|settle|pass`, `directive` and `rule add`. It says a settle must cite a precedent id, that new or uncertain decisions are passed, and that "from now on…" statements from you become rules.

### Renderer

- **Dashboard route.** View `workstream-dashboard` with `workstreamId`. The page renders the mock's _Workstream dashboard_ states:
  - default
  - needs you: some decision is `waiting-on-you`
  - liaison down: `liaisonEnabled && liaison.state === 'stopped'`
  - empty: no todos, no members, and no decisions
- **Embedded chat.** The liaison chat is the existing `ChatSession` (`src/renderer/src/components/chat/session/ChatSession.tsx:94`; props at :69). Its `tabId` is the liaison's own tab, `structuredAgentSessionTabId(liaison.agentSessionId)`. The launcher creates that tab in the home workspace, which `useNativeChatTabOwnerWorktreeId(tabId)` needs (see Ask). The decision asks anchored to that tab's pane key therefore render in the dashboard's chat.
- **Cards.**
  - Decisions lists `waiting-on-you` first, then the 20 most recent settled. Each settled row shows the settler, the precedent, and Reopen.
  - Progress is `WorkstreamTodos` (`WorkstreamTodos.tsx:180`).
  - Team is the orchestrator plus `selectWorkstreamMemberSessions` with `AgentStateDot`.
  - Delivery is one row per member with branch and `WorkspaceReviewChecksIndicator` (`src/renderer/src/components/sidebar/WorkspaceReviewChecksIndicator.tsx:25`).
- **Decision batch row.** In the liaison chat, one `workstream-decision-batch` block per sent batch. It shows each decision's presented question and options and answers through `decisionAnswer`.
- **Sheets.** `Sheet` (`ui/sheet.tsx`) for _Decision detail_ (states: settled by liaison, reopened, floor) and _Standing rules_ (default, empty).
- **Step-in hint.** The orchestrator's composer shows the mock's hint when the liaison is enabled, using the #768 member composer-hint mechanism.
- **Degradation.** With the capability missing or `liaisonEnabled === false`, the sidebar and home behave exactly as #768.

### Mobile

- **Route.** `mobile/app/h/[hostId]/workstream/[workstreamId].tsx` shows the condensed dashboard in this order:
  1. the status summary;
  2. decisions waiting on you, one card at a time, answered with `workstream.decisionAnswer`;
  3. the liaison chat, embedded with `MobileNativeChatView` (`mobile/src/session/MobileNativeChatView.tsx:173`), fed by the same data hooks `MobileSessionSurface` uses for a session.

  If those hooks can't be reused outside the session screen, stop and report it (Ask). Don't fall back to a link, because the Screens acceptance item requires the chat on the dashboard.

- **Refresh.** `useWorkstreams` keeps its 15 s poll.
- **Older hosts.** A host without the capability gets the #768 list behavior.

## Data models

([logic: Glossary](logic.md#glossary))

SCHEMA (`src/shared/fork-workstreams/workstream-decision-types.ts`; record additions in `workstream-types.ts`):

```
Workstream += {
  settings.liaisonEnabled: boolean               // schema default false; new workstreams true
  liaison: WorkstreamLiaison | null              // default null
  decisions: Decision[]                          // default []; capped at 500, oldest settled dropped first
  rules: StandingRule[]                          // default []
}
WorkstreamLiaison { agent: string; model: string | null; agentSessionId: string | null; providerSessionId: string | null;
                    runId: string; state: openEnum('starting','running','restarting','stopped' ; fallback 'stopped'); restarts: ISO string[] }
Decision { id: string /* 'dec_' + ulid */; number: number; question: string; options: {id: string; label: string; description?: string}[];
           presented: {question: string; options: {id,label,description?}[]} | null;
           refs: {todoIds: string[]; workerSessionIds: string[]};
           floor: openEnum('scope-change','irreversible' ; fallback 'irreversible') | null;
           source: {kind: openEnum('orchestrator','worker-escalation'; fallback 'orchestrator'); workerSessionId: string | null; requestId: string | null};
           state: openEnum('awaiting-liaison','waiting-on-you','settled' ; fallback 'waiting-on-you');
           askId: string | null; batchId: string | null; sentAt: ISO string | null;
           settlement: DecisionSettlement | null; history: DecisionSettlement[]; retired: boolean;
           createdAt, updatedAt: ISO string }
DecisionSettlement { by: openEnum('user','liaison' ; fallback 'user'); optionId: string | null; text: string | null;
                     precedentId: string | null; reopened: boolean; at: ISO string }
StandingRule { id: string /* 'rule_' + ulid */; text: string; createdBy: openEnum('user','liaison' ; fallback 'user');
               fromDecisionId: string | null; createdAt: ISO string; removedAt: ISO string | null }
LiaisonEnvelope { kind: string; threadId: string | null; refs: {todoIds: string[]; workerSessionIds: string[]; decisionIds: string[]}; body: string }
```

- An unknown `floor` falls back to `'irreversible'`, so a newer floor kind still reaches you.
- An unknown `state` falls back to `'waiting-on-you'`, so it stays visible.
- The decision cap never drops a decision that is unsettled, or that is cited as an active precedent.

## DO-NOT-CHANGE fences

([logic: Scope & non-goals](logic.md#scope--non-goals))

- **The orchestrator ↔ worker protocol and `buildDispatchPreamble`** (`src/main/runtime/orchestration/preamble.ts`). Logic non-goal: only the liaison link changes.
- **`MESSAGE_TYPES` and the orchestration DB schema** (`src/main/runtime/orchestration/types.ts:3`, `db/contract-constants.ts`). A new type needs a migration, a skew probe, and federation changes (`federation-control-message.ts:5`). `workstream_signal` payloads carry everything this needs.
- **`RUNTIME_PROTOCOL_VERSION`.** Capability-gating keeps mixed versions working, as in #768.
- **`schemaVersion: 1` on the record.** A bump quarantines records on older builds. Additive fields with defaults only.
- **#768 escalation behavior while the liaison is not running** (`workstream-escalation.ts`). SC-7, SC-10 and SC-11 depend on it.
- **`agentApprovalPolicy` defaults and the #768 boundary rule semantics.** The liaison joins the rule and doesn't change it.
- **The orchestrator's Run binding** (`rebindCoordinator`, `db/runs/run-create.ts:9`). The liaison has its own Run and must never become the workstream Run's coordinator.

## Always / Ask / Never

**Always**

- Gate every new RPC and UI entry point on `workstream-liaison.v1`.
- Settle every decision through the ask registry event (`onAskChanged`), whatever surface answered it.
- Check `precedentAllows` and the floor in `WorkstreamDecisions`, never in a prompt or the renderer.
- Write the record before side effects, and add an activity entry for each decision state change.
- Use `openEnum` and `z.looseObject` for every new record shape. Put every new error code in both `WORKSTREAM_ERROR_CODES` and `STABLE_CODE_FOR_WORKSTREAM_ERROR`.
- Route strings through `translate()` with the `locales-dashboard` catalog. Use shadcn primitives and tokens per `docs/STYLEGUIDE.md`.

**Ask** (implementer stops and reports `NEEDS_CONTEXT`)

- `ChatSession` misbehaves when mounted on the dashboard while the same tab is also mounted in the home workspace's tab strip, for example a double composer or duplicate subscriptions.
- `sendStructuredAgentSessionForClient` can't tell a client send from an agent's `agentSession.send` call through the verified caller.
- A new `workstream.*` method from the liaison parks on approval through `isBoundaryMutation` (`workstream-boundary-gate.ts:53`) despite the above.

- `MobileSessionSurface`'s session data hooks can't be reused outside the session screen to feed `MobileNativeChatView` on the mobile dashboard.

**Never**

- Let the liaison settle a decision with `floor !== null`, or cite a precedent from another workstream or a liaison-settled decision.
- Let the liaison start workers, or bind it as the workstream Run's coordinator.
- Add a `MESSAGE_TYPES` value or an orchestration migration for this feature.
- Run `pnpm typecheck` or any test suite locally. This run's gates are the scoped typecheck and changed-file lint, and PR CI runs tests.
- Add Windows or Linux branches.

## Cross-cutting

- **Security.**
  - All authority checks run server-side, keyed on the verified session.
  - Text from the orchestrator or a worker reaches the liaison as data. The liaison preamble quotes it as data, as `orchestrator-preamble.ts` does with names.
  - A settlement records the exact `precedentId` it relied on, which keeps "approved A, ran A′" visible in Decision detail.
- **Mixed versions.**
  - An older client ignores the new fields (loose schemas) and shows decision asks as ordinary asks in the liaison's chat tab.
  - An older host lacks the capability, so new clients fall back to #768.
  - The new signal kinds are host-local and never cross federation.
- **Remote.** The ledger is part of the record on `ownerHostId`. Remote and mobile clients use the RPCs.
- **Observability.** Every decision transition writes an activity entry. Liaison restarts log at info level with the workstream id.
- **Migration and rollback.** No migration. Rolling back leaves inert record fields that older builds keep and ignore.

## Testing strategy

([logic: Behavior & scenarios](logic.md#behavior--scenarios), [Screens](logic.md#screens))

Tests are written now and run on PR CI. Avoid the anti-patterns in `docs/reference/test-antipatterns.md`.

| Test file                                                                                                             | Must cover                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/fork-workstreams/workstream-decision-rules.test.ts`                                                       | `precedentAllows`: same-record user settlement yes; liaison settlement no; retired no; floor no; other record no; active rule yes; removed rule no. Numbering never reuses                                                              |
| `src/shared/fork-workstreams/workstream-schema.test.ts` (extend)                                                      | A #768 record without the new fields loads with defaults. Unknown floor and state values fall back as specified. Unknown fields survive                                                                                                 |
| `src/main/fork-workstreams/workstream-decisions.test.ts`                                                              | SC-1 (batch window, one notification), SC-2 (immediate when stuck), SC-3 (settle with precedent, no notification), SC-4 (floor refusal), SC-5 (reopen retires the precedent and signals a correction), SC-6 (rule add from the liaison) |
| `src/main/fork-workstreams/workstream-supervisor.test.ts` (extend)                                                    | Liaison death: resume, then fresh restart with budget. The orchestrator is untouched. `findMemberWorker` ignores the liaison                                                                                                            |
| `src/main/fork-workstreams/workstream-liaison-lifecycle.test.ts`                                                      | Create launches the liaison on its own Run with no `workstream_id`. Disable applies the fallback (SC-10). A launch failure leaves `stopped` plus the fallback (SC-7)                                                                    |
| `src/main/fork-workstreams/workstream-escalation.test.ts` (extend)                                                    | Liaison running: `escalate` files a decision. Not running: unchanged #768 behavior                                                                                                                                                      |
| `src/main/runtime/rpc/methods/fork-workstreams/workstreams.test.ts` (or nearest existing)                             | Caller matrix: each method refuses the wrong role. `decisionAnswer` refuses agent callers                                                                                                                                               |
| `src/main/runtime/rpc/public-contract-gate.test.ts` (extend)                                                          | The liaison's `workstream.decisionSettle` and `directive` aren't forced to approval. A liaison mutation against a non-member is                                                                                                         |
| `src/main/runtime/rpc/methods/orchestration/worker/workstream-worker-cap.test.ts` (extend)                            | A worker start from a liaison Run is refused with no side effects                                                                                                                                                                       |
| `src/cli/fork-workstreams/handlers.test.ts` (extend)                                                                  | New commands parse into the shared schemas                                                                                                                                                                                              |
| Renderer: `dashboard/WorkstreamDashboardPage.test.tsx`, `DecisionDetailSheet.test.tsx`, `StandingRulesSheet.test.tsx` | Each Screens state renders its distinguishing elements (happy-dom pattern from `src/renderer/src/components/sidebar/SidebarNav.test.tsx`)                                                                                               |
| `src/shared/protocol-version-published-capabilities.test.ts`, `src/main/runtime/mobile-rpc-allowlist.test.ts`         | Capability present. Mobile calls allowed                                                                                                                                                                                                |

The acceptance bar: every SC has a test asserting its Then, and each Screens acceptance item has a renderer test. A CDP screenshot of a hidden renderer is compared against the mock before the PR is marked ready.

## Non-goals

- A new message type, transport or protocol version.
- Changing how workers report to the orchestrator.
- Cross-workstream precedent, a configurable floor, or other team roles (logic non-goals).
- Migrating existing workstreams to the liaison automatically.
- Mobile creation, closing or rule editing.
