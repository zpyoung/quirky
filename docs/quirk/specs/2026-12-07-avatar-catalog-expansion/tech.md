# Tech spec: avatar catalog expansion

**Status:** Reviewed (2026-12-07). Logic spec: [logic.md](logic.md) (Approved).

Paths are repo-relative. `S/` = `src/shared/avatar/`, `M/` = `src/main/avatar/`, `R/` = `src/renderer/src/components/avatar/`, `MOB/` = `mobile/src/avatar/`.

## Architecture

The avatar's one MCP tool (`M/avatar-tool.ts`) sends `{verb, args, host?}` to `AvatarGate.invoke` (`M/avatar-gate.ts:121`). Verbs are data in `S/avatar-verbs.ts` (`AVATAR_VERBS`, `:412`) built by `rpcVerb` / `inHostVerb` (`S/avatar-verb-definition.ts:78,120`). The gate resolves the target, applies action rules (`S/avatar-rules.ts` `actionRuleVerdict:148`), computes floor reasons (`M/avatar-gate.ts:179-212`), and holds through an ask card (`M/avatar-floor-hold.ts` `holdForYou:85`). Rules persist in `M/avatar-rule-store.ts`, parsed by `S/avatar-schema.ts` `avatarRuleSchema` (looseObject + `openEnum` fallbacks).

This work adds:

1. **Verb modules** split by area, each exporting a verb array that `S/avatar-verbs.ts` concatenates. ([Catalog](logic.md#the-catalog))
2. **Intent verbs that route to several RPC methods** through a new `routes` field on the RPC verb. ([Conceptual model](logic.md#conceptual-model))
3. **Two tiers**, `verbs.find`, and a tool whose schema lists core verbs and accepts any catalog verb. ([Conceptual model](logic.md#conceptual-model))
4. **Gate changes:** new floor reasons, a floor-lifting rule effect with patterns and conditions, run-time rechecks, verified-request binding, and agent-read tracking. ([When a check fails](logic.md#when-a-check-fails), [Creating rules](logic.md#creating-rules))
5. **Host methods** a remote host must expose for the agent verbs, behind a new capability. ([Surfaces and versions](logic.md#behavior--scenarios))
6. **Client work:** a verified hold card and its capability, focus reports, avatar attribution on desktop transcripts, and the rule fields on rule cards. Desktop and mobile both get this.
7. **The CLI parity list** and its test, plus the weekly pass-through aggregation.

## Code references

**Catalog and tool**

- `S/avatar-verb-definition.ts`:
  - `AvatarVerbCommon:34` gains `tier: 'core' | 'found'` and `keywords?: readonly string[]` for `verbs.find`.
  - `RpcVerbSpec:64` gains optional `routes` (see Contracts).
  - `PreparedAvatarCall:18` gains `method: string`, the route chosen, and `requestDigest: string`.
- `S/avatar-verbs.ts:412`: `AVATAR_VERBS` adds new module arrays. `findAvatarVerb:427` is unchanged.
- New modules:
  - `S/avatar-agent-verbs.ts`
  - `S/avatar-answer-verbs.ts`
  - `S/avatar-coordinate-verbs.ts`
  - `S/avatar-housekeeping-verbs.ts`
  - New reads are appended to `S/avatar-read-verbs.ts:18`.
- `M/avatar-tool.ts:21-35`:
  - `verb` stays a `z.enum` of every catalog name.
  - `args` becomes a union of core verbs' arg schemas plus a catch-all `z.record(z.string(), z.unknown())`. The gate's `prepare` remains the validator.
  - `describeCatalog` lists core verbs only, plus one line pointing to `verbs.find`.
- `S/avatar-seed.ts:96`: list core verbs only, plus the `verbs.find` instruction.

**Gate**

- `M/avatar-floor-hold.ts:12-25`:
  - `AVATAR_FLOOR_REASON_VALUES` and `REASON_TEXT` gain five reasons: `no-rule`, `approved-action`, `user-talking`, `settings`, `unsolicited`.
  - `holdForYou:85` and `describeHold:62` gain the verified-request block.
- `M/avatar-gate.ts`:
  - `invokeRpc:150`: route selection, new reasons, floor-lifting rules, and a recheck after approval and before `dispatch`.
  - `runRead:310`: record agent reads.
  - `invokeInHost:232`: new in-host verbs.
- `M/avatar-target-resolution.ts`:
  - `readAvatarTargetState:358` adds the state that new verbs need.
  - `resolveAvatarTarget:258` adds target kinds `agent` and `run`.
- `M/avatar-turn-scope.ts`: `TurnScopeCache:318` keeps a per-turn `agentReadTargets` set.
- `M/avatar-gate-contract.ts:10`: `AVATAR_GATE_ERROR_CODES` adds `avatar_state_changed`, `client_cannot_verify` and `not_on_host`.

**Rules**

- `S/avatar-types.ts`:
  - `ACTION_RULE_EFFECT_VALUES:51` adds `allowFloor`.
  - `ActionRuleSpec:178` adds `pattern?` and `condition?`.
  - `INBOX_ITEM_KIND_VALUES:59` is unchanged.
  - New `AVATAR_QUESTION_SOURCE_KINDS` lists `ask`, `heimdall-question`, `heimdall-escalation`, `orchestration-gate` and `agent-tool-request`.
  - `AvatarRule.coversKinds` accepts `INBOX_ITEM_KIND_VALUES` ∪ {`orchestration-gate`, `agent-tool-request`}.
- `S/avatar-schema.ts:83-100`:
  - `actionRuleSpecSchema` gains `pattern` and `condition` as optional loose fields.
  - `coversKinds` keeps `salvagingArray` over the widened enum.
- `S/avatar-rules.ts`:
  - `newAvatarRuleState:99`: `allowFloor` grants authority, so an avatar-made `allowFloor` rule starts proposed.
  - `effectiveActionRule:114` is unchanged. A new `floorLiftingRule(rules, verb, context, call)` handles `allowFloor`.
  - `ruleCoversItem:215` covers the new kinds.
- `S/avatar-verbs.ts:352` (`avatar_rule_add` args and refinements) accepts `pattern` and `condition` with the validity table under Contracts.
- `M/avatar-settle.ts`:
  - `addRule:243` stores `pattern` and `condition` and generates the rule text suffix.
  - `confirmRule:412` refuses to widen `pattern` or `condition`.

**Host methods the agent verbs call**

| Verb                       | Methods                                                                                                                                                                           | Registration                                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `agent.list`               | `agentSession.subscribeStatus` (first frame), `terminal.list`                                                                                                                     | `src/main/runtime/rpc/methods/structured-agent-session-status-stream.ts:48`, `terminal/terminal-query-methods.ts:20`                 |
| `agent.read`               | `agentSession.history`, `terminal.read`, `orchestration.workerRead`                                                                                                               | `structured-agent-session.ts:247`, `terminal/terminal-query-methods.ts:86`, `orchestration/worker/worker-control.ts:82`              |
| `agent.message` (chat)     | local: `sendAgentTurn` with avatar source, as `M/avatar-liaison-message.ts` does; remote: new `avatarAgent.message`                                                               | `src/main/runtime/orchestration/send-agent-turn.ts`                                                                                  |
| `agent.message` (terminal) | `terminal.send` with `requireAgentStatus: 'sendable'`, text then Enter                                                                                                            | `terminal/terminal-send-method.ts:25`, guard `src/main/runtime/rpc/terminal-agent-send-guard.ts`                                     |
| `agent.message` (worker)   | `orchestration.send`                                                                                                                                                              | `orchestration/messaging/send-methods.ts:34`                                                                                         |
| `agent.interrupt`          | `agentSession.cancel`                                                                                                                                                             | `structured-agent-session.ts:167`                                                                                                    |
| `approval.respond`         | `agentSession.currentRequests`, `agentSession.respondToApproval`; Heimdall: `heimdall:command` `approve`                                                                          | `structured-agent-session-current-requests.ts:19`, `structured-agent-session-prompt-response.ts:15`, `fork-heimdall/heimdall.ts:106` |
| `question.answer`          | `ask.answer` (through `avatar_settle` for inbox items), `heimdall:command` `answer-question` / `answer-escalation`, `orchestration.gateResolve`, `agentSession.respondToQuestion` | `fork-ask-question-tool/ask.ts:167`, `orchestration/gates/gates.ts:135`, `structured-agent-session-prompt-response.ts:25`            |
| `ask.cancel`               | `ask.cancel`                                                                                                                                                                      | `fork-ask-question-tool/ask.ts:246`                                                                                                  |

**Coordination, housekeeping and read verbs** ([The catalog](logic.md#the-catalog)). Arg schemas are the method's params schema (named below; `src/shared/rpc-contract/` unless a path is given), narrowed with `.strict()`, minus caller-identity, owner-fence and host fields. The route is chosen by the `op` discriminator in the verb's args. Tier is `found` unless marked.

| Verb                                            | `op` → method                                                                                                                                                                                                                                                          | Params schema                                                                                                                                                                                                                                                                                                                                                                    | Effect, authority                                                                                                                                |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workstream.update`                             | `todo-add` → `workstream.todoAdd`; `todo-update` → `workstream.todoUpdate`; `todo-reorder` → `workstream.todoReorder`; `milestone` → `workstream.milestone`; `summary` → `workstream.summarySet`; `directive` → `workstream.directive`; `report` → `workstream.report` | `src/shared/fork-workstreams/workstream-rpc-contract.ts` `workstreamTodoAddParams:163`, `workstreamTodoUpdateParams:165`, `workstreamTodoReorderParams:173`, `workstreamMilestoneParams:181`, `workstreamSummarySetParams:316`, `workstreamDirectiveParams:293`, `workstreamReportParams:285`                                                                                    | mutate, scoped                                                                                                                                   |
| `workstream.rule`                               | `add` → `workstream.ruleAdd`; `remove` → `workstream.ruleRemove`                                                                                                                                                                                                       | `workstreamRuleAddParams:300`, `workstreamRuleRemoveParams:307`                                                                                                                                                                                                                                                                                                                  | mutate, scoped                                                                                                                                   |
| `workstream.decision`                           | `request` → `workstream.decisionRequest`; `pass` → `workstream.decisionPass`; `escalate` → `workstream.escalate`                                                                                                                                                       | `workstreamDecisionRequestParams:235`, `workstreamDecisionPassParams:255`, `workstreamEscalateParams:184`                                                                                                                                                                                                                                                                        | mutate, scoped. Never routes to `decisionSettle`, `decisionAnswer` or `escalationAnswer`                                                         |
| `workstream.log`                                | → `workstream.log`                                                                                                                                                                                                                                                     | `workstreamLogParams:179`                                                                                                                                                                                                                                                                                                                                                        | mutate, scoped (it appends to the log)                                                                                                           |
| `orchestration.read`                            | `runs` → `orchestration.runList`; `run` → `orchestration.runShow`; `tasks` → `orchestration.taskList`; `gates` → `orchestration.gateList`; `workers` → `orchestration.workerList`                                                                                      | `orchestration-runs-params.ts` `RunListParams:18`, `RunShowParams:23`; `orchestration-params.ts` `TaskListParams:88`; `orchestration-gates-params.ts` `GateListParams:29`; `orchestration-worker-release-schemas-params.ts` `WorkerListParams:18`                                                                                                                                | read                                                                                                                                             |
| `orchestration.run`                             | `task-create` → `orchestration.taskCreate`; `task-update` → `orchestration.taskUpdate`; `dispatch` → `orchestration.dispatch`; `gate-create` → `orchestration.gateCreate`; `worker-start` → `orchestration.workerStart`; `worker-stop` → `orchestration.workerStop`    | `TaskCreateParams` (`orchestration-params.ts:78`), `TaskUpdateParams` (`src/main/runtime/rpc/methods/orchestration/schemas.ts:128`), `DispatchParams` (`orchestration-params.ts:97`), `GateCreateParams` (`orchestration-gates-params.ts:14`), `WorkerStartParams` (`orchestration-worker-start-params.ts:12`), `WorkerDispatchParams` (`orchestration-worker-stop-params.ts:4`) | mutate, scoped. `worker-start` and `dispatch` are `startsWork`; target = the repo or worktree the worker starts in. `worker-stop` is `stopsWork` |
| `orchestration.abandon`                         | → `orchestration.workerAbandon`                                                                                                                                                                                                                                        | `WorkerDispatchParams`                                                                                                                                                                                                                                                                                                                                                           | mutate, scoped, removal                                                                                                                          |
| `heimdall.remove`                               | → `heimdall:command` with `command.kind: 'delete'`                                                                                                                                                                                                                     | `WatcherCommandRequestSchema` (`src/shared/fork-heimdall/fleet-types.ts:152`)                                                                                                                                                                                                                                                                                                    | mutate, scoped, removal                                                                                                                          |
| `automation.remove`                             | → `automation.delete`                                                                                                                                                                                                                                                  | `AutomationId` (`automation-params.ts:188`)                                                                                                                                                                                                                                                                                                                                      | mutate, scoped, removal                                                                                                                          |
| `automation.runs`                               | → `automation.runs`                                                                                                                                                                                                                                                    | `AutomationRuns` (`automation-params.ts:193`)                                                                                                                                                                                                                                                                                                                                    | read                                                                                                                                             |
| `issue.file` / `issue.comment` / `issue.update` | → `issues.create` / `issues.comment` / `issues.update`                                                                                                                                                                                                                 | `issues-params.ts` `IssueCreateInputSchema:132`, `IssueCommentInputSchema:161`, `IssueUpdateInputSchema:145`                                                                                                                                                                                                                                                                     | mutate, free                                                                                                                                     |
| `issue.list` / `issue.show`                     | → `issues.list` / `issues.get`                                                                                                                                                                                                                                         | `IssueListQuerySchema:112`, `IssueRefSchema:126`                                                                                                                                                                                                                                                                                                                                 | read                                                                                                                                             |
| `worktree.set`                                  | → `worktree.set` (display name, comment, tags, links only)                                                                                                                                                                                                             | `WorktreeSet` (`worktree-params.ts:118`), with `workspaceStatus`, `unread`, `archived`, `parentWorktree` stripped                                                                                                                                                                                                                                                                | mutate, free                                                                                                                                     |
| `tag.create` / `tag.list`                       | → `worktreeTag.create` / `worktreeTag.list`                                                                                                                                                                                                                            | `WorktreeTagCreate` (`worktree-tag-params.ts:6`) / none                                                                                                                                                                                                                                                                                                                          | mutate, free / read                                                                                                                              |
| `notification.list` / `notification.dismiss`    | → `notifications.getMissedSince` / `notifications.dismiss`                                                                                                                                                                                                             | `NotificationGetMissedSinceParams` (`notifications-params.ts:22`) / `NotificationDismissParams` (`src/shared/public-rpc/public-methods/admin.ts:20`)                                                                                                                                                                                                                             | read / mutate, free                                                                                                                              |
| `session.search`                                | → `aiVault.searchSessions`                                                                                                                                                                                                                                             | `AiVaultSearchRequestSchema` (`src/shared/ai-vault-search-contract.ts:18`)                                                                                                                                                                                                                                                                                                       | read                                                                                                                                             |
| `settings.get` / `settings.set`                 | → `settings.get` / `settings.update`                                                                                                                                                                                                                                   | none / `SettingsUpdate` (`client-settings-params.ts:89`)                                                                                                                                                                                                                                                                                                                         | read / mutate, always holds (`settings`)                                                                                                         |
| `tracker.read`                                  | `jira-issue` → `jira.getIssue`; `jira-list` → `jira.listIssues`; `jira-search` → `jira.searchIssues`; `linear-issue` → `linear.issueContext`; `linear-list` → `linear.agentIssueList`; `linear-search` → `linear.agentSearchIssues`                                    | `jira-params.ts` `IssueKey:48`, `ListIssues:38`, `SearchIssues:31`; `linear-agent-access-params.ts` `AgentIssueContext:70`, `LinearIssueList:31`, `AgentSearchIssues:14`                                                                                                                                                                                                         | read                                                                                                                                             |

`heimdall:command` (existing steer verb): `AVATAR_HEIMDALL_COMMAND_KINDS` (`S/avatar-verb-arg-schemas.ts:114`) gains `disarm`, and nothing else. `disarm` is not `stopsWork`, and it is a removal (see Floor computation). `question.answer` and `approval.respond` build `heimdall:command` params through their own `routes` (`answer-question`, `answer-escalation`, `approve`), so they never pass through the steer verb's `constrain`. Owner fences (`expectedOwner`) are filled by the gate from `resolveAvatarTarget`, reusing `AvatarWatcherOwnerFenceArgs` (`S/avatar-verb-arg-schemas.ts`). Watcher args use the existing field name `watcherId`.

**Clients**

- `src/main/runtime/rpc/methods/fork-ask-question-tool/ask.ts:205,270` (`avatar-floor` answer and cancel): add the verified-hold capability check.
- `src/shared/protocol-version.ts:165` (`RUNTIME_CAPABILITIES`): add `AVATAR_AGENT_CAPABILITY`. Client lists add `AVATAR_VERIFIED_HOLD_CAPABILITY`:
  - `mobile/src/transport/mobile-runtime-client-capabilities.ts`
  - `src/shared/electron-remote-runtime-client-capabilities.ts`
- Desktop:
  - `R/blocks/AvatarItemAnswerControls.tsx`: render the verified-request block on floor-hold ask cards.
  - `R/blocks/AvatarRuleConfirm.tsx` and `R/AvatarRulesView.tsx`: render pattern, condition and the fixed limit.
  - `src/renderer/src/components/chat/turn/Turn.tsx:83`: `UserMessage` renders `message.from` attribution.
- Mobile:
  - `MOB/AvatarFloorHoldCard.tsx`: render the verified block.
  - `MOB/AvatarRulesScreen.tsx`: render the rule fields.
- Focus reports come from:
  - desktop: `src/renderer/src/components/native-chat/StructuredAgentSessionAttentionBridge.tsx`, which already knows when you are viewing a session (it acknowledges attention at `:133`), through a new hook `src/renderer/src/components/native-chat/use-report-agent-focus.ts`
  - mobile: `mobile/src/session/MobileSessionActiveContent.tsx` (structured chat tabs only), through a new hook `mobile/src/session/use-report-agent-focus.ts`

**Parity and metric**

- New `S/avatar-cli-parity.ts`, with its test in `src/cli/avatar-cli-parity.test.ts`. The test reads the CLI command specs through `buildAgentContext` (`src/cli/agent-context.ts:30`), so hidden specs are excluded.
- New `M/avatar-pass-through.ts` (`AvatarPassThrough.weekly(weeks)`, `recordBaselineOnce()`), over the log table. `src/main/runtime/rpc/methods/avatar.ts:207` (`avatar.state`) includes it, and `quirky avatar state` prints it (`src/cli/handlers/avatar.ts`).

## Contracts & interfaces

### Intent routing (`S/avatar-verb-definition.ts`)

CONTRACT:

```
RpcVerbSpec<N, A, P> += {
  routes?: (args: A) => { method: string; params: P }   // replaces method+toParams when present
  methods: readonly string[]                            // every method routes may return; for the registry test
  requestDigest?: (params: P) => string                 // stable digest of what the user would approve
  destructive?: true                                    // adds the gate's `destructive` reason; removal verbs
  authority?: 'scoped' | 'free'                         // default 'scoped'; 'free' skips out-of-scope and no-authority
}
PreparedAvatarCall += { method: string; requestDigest: string }
```

- `routes` must return one of `methods`. `prepare` refuses any other method with `invalid_args`.
- Verbs without `routes` keep `method` and `toParams`. `methods` defaults to `[method]`.
- `S/avatar-verbs.test.ts` iterates `methods`, so every route must name a registered method.
- `requestDigest` defaults to a canonical JSON digest of `{method, params}`. It must not include volatile fields such as timestamps or nonces.

### Tiers and `verbs.find`

Back-link: [Conceptual model](logic.md#conceptual-model).

- `verbs.find` is an in-host read verb, with tier `core`.

CONTRACT:

```
verbs.find(args: { need: string; limit?: number /* default 8, max 15 */ })
  -> { verbs: Array<{ name; summary; tier; args: JSONSchema; floor: string; hosts?: never }> }
```

- Matching is deterministic: tokens of `need` are scored against `name`, `summary` and `keywords`, with ties broken by catalog order. No model calls are made.
- `floor` is a one-line, human-readable description of when the verb holds, taken from the area table in the logic spec.
- `args` is the verb's zod schema converted with `z.toJSONSchema`.
- Any catalog verb is callable at any time. The tier controls only what the tool lists, and is not an authorization boundary.
- The core set is the verbs tagged `tier: 'core'`, between 20 and 28 of them (28 as built). It includes every existing start, steer and in-host verb except `automation.create`, `automation.runNow`, `automation.update`, `loops:edit`, `heimdall:enroll`, `worktree.rm`, `hostedReview.merge` and `avatar_rule_remove`, which are found verbs. It also includes `status.get`, `worktree.list`, `worktree.show`, `workstream.list`, `workstream.get`, `ask.snapshot`, `agent.list`, `agent.read`, `agent.message`, `question.answer`, `approval.respond`, `avatar.rules`, `avatar.check` and `verbs.find`. A test pins the count range.

### New verbs (arg shapes)

Back-link: [The catalog](logic.md#the-catalog). Shared shapes live in the new `S/avatar-agent-contract.ts` (see Data models).

SCHEMA:

```
AgentTarget = { kind: 'chat', sessionId } | { kind: 'terminal', handle } | { kind: 'worker', runId, workerId }
agent.list      { worktree?: string }                                read
agent.read      { target: AgentTarget; limit?: number }              read, records agent read
agent.message   { target: AgentTarget; text: string(1..4000) }       mutate
agent.interrupt { target: { kind: 'chat', sessionId } }              mutate, stopsWork
question.answer { source: QuestionSource; answer: { optionId?; text? }; ruleId?: string }   mutate
QuestionSource  = { kind: 'inbox-item', itemId } | { kind: 'heimdall-question', watcherId, messageId }
                | { kind: 'heimdall-escalation', watcherId, escalationId } | { kind: 'orchestration-gate', gateId }
                | { kind: 'agent-question', sessionId, requestId }
approval.respond { request: { kind: 'chat', sessionId, requestId } | { kind: 'heimdall', watcherId };
                   decision: 'approve' | 'deny' }                    mutate
ask.cancel      { askId }                                            mutate, stopsWork
avatar.rules    { scope?: RuleScope; verb?: string; kind?: AvatarRuleKind }   read (in-host)
avatar.check    { verb: string; args: unknown; host?: string }       read (in-host; dry-run of the gate)
```

- `watcherId` matches the existing `WatcherArgs` in `S/avatar-verb-arg-schemas.ts:27`.
- `question.answer` with an `inbox-item` source and a `ruleId` calls `AvatarSettlement.settle` (`M/avatar-settle.ts:178`) directly, so it inherits `settleRefusal`. The existing `avatar_use_settle` refusal is unchanged: it still stops steer verbs that bypass an open item.
- Every verb accepts the tool's top-level `host`. No verb takes a host field in its own args.
- `question.answer` refuses a workstream-decision source with `avatar_verb_refused`. Those decisions stay with the liaison ([Changes to the entry-point spec](logic.md#changes-to-the-entry-point-spec)).
- Coordination and housekeeping verbs take the matching CLI's RPC params, narrowed with `.strict()`, minus caller-identity, owner-fence and host fields. Owner fences that the RPC requires (`expectedOwner` on `automation.delete` and `heimdall:command`) are filled by the gate from `resolveAvatarTarget`. This reuses the existing `AvatarWatcherOwnerFenceArgs` pattern.

### Floor computation (`M/avatar-gate.ts`)

Back-links: [How the floor treats each area](logic.md#the-catalog), [When a check fails](logic.md#when-a-check-fails), [Creating rules](logic.md#creating-rules).

**Authority classes.** Each mutate verb declares `authority`:

- `free`: housekeeping writes (`issue.file`, `issue.comment`, `issue.update`, `worktree.set`, `tag.create`, `notification.dismiss`) and `agent.message`. A `free` verb skips `out-of-scope`, `unsolicited` and the no-authority hold. `agent.message` still holds on `user-talking`.
- `scoped`: everything else, the default. Gets the existing scope checks plus the no-authority hold below.

For every new mutate verb, the reasons are computed in this order, after the existing ones:

| Reason            | When                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `no-rule`         | `question.answer` with no `ruleId`, or the rule fails `settleRefusal` / `ruleCoversItem` for the source kind                                                                                                                                                                                                                                                                         |
| `approved-action` | `approval.respond` `approve` where the approved request, judged as its own call, would hold: a shell command not in `AVATAR_READ_ONLY_COMMANDS`, a write tool, a destructive pattern, or a Heimdall plan approval (always)                                                                                                                                                           |
| `user-talking`    | `agent.message` where the target's last person input is within 5 min (`AVATAR_USER_TALKING_WINDOW_MS = 300_000`), or a client reported the target focused within the focus TTL                                                                                                                                                                                                       |
| `settings`        | `settings.set`, always                                                                                                                                                                                                                                                                                                                                                               |
| `unsolicited`     | replaces the `out-of-scope` label when the turn's `agentReadTargets` is non-empty. The condition is the same as out-of-scope; this changes the card text only, and the reason still holds                                                                                                                                                                                            |
| `destructive`     | `deps.isDestructive(method, params)` as today, OR the verb declares `destructive: true`. The removal verbs (`heimdall.remove`, `automation.remove`, `orchestration.abandon`) and `heimdall:command` with `disarm` declare it. Do not change `METHOD_CLASSIFICATION` in `src/shared/public-rpc/method-classification.ts`, because it governs every public caller, not just the avatar |

- **No authority.** A `scoped` mutation whose resolved target is null, and that isn't `stopsWork`, holds as `out-of-scope`. This extends the existing `startsWork`-only branch at `:195` to every new `scoped` verb. Pause, stop and interrupt stay exempt through `stopsWork`. `free` verbs are exempt.
- **Floor-lifting rules.** `floorLiftingRule(rules, verb.name, context, call, targetState)` returns a confirmed, active `allowFloor` rule that applies, or null. A matching rule removes only the reasons in `LIFTABLE[verb]`:
  - `worktree.rm`: `destructive`, and `irreversible` only when `targetState.unmergedCommitCount === 0`, with `condition` checked against fresh state
  - `heimdall.remove`, `automation.remove`, `orchestration.abandon`, `heimdall:command` `disarm`: `destructive`, with `condition` checked
  - `approval.respond`: `approved-action` and `runs-command`, only when `pattern` matches and the script digest matches
  - No rule lifts `settings`, `user-talking`, `unsolicited`, `out-of-scope`, `scope-change`, `uncapped-loop`, `inbox-starts-work`, `busy-folder` or `rule-removal`.
- **Recheck after approval.** After `floor()` returns approved, and before `dispatch`, the gate:
  - calls `prepare` again on the original args and re-reads target state
  - refuses `avatar_state_changed` if `requestDigest` differs, if a lifted condition no longer holds, or if unknown state now appears
  - for `agent.message` to a terminal, re-runs the agent check through the `requireAgentStatus` guard, so the send itself fails on a bare shell
  - for `approval.respond`, re-reads `agentSession.currentRequests` and requires the same `requestId` and the same tool input digest
  - if any fact it needs can't be read (for example `currentRequests` fails), it refuses `avatar_state_changed`. Unknown never runs.
  - logs the refusal as `refused`.

### Verified holds (`M/avatar-floor-hold.ts`, `ask.ts`)

Back-links: [When a check fails](logic.md#when-a-check-fails), SC-15 under [Behavior & scenarios](logic.md#behavior--scenarios).

CONTRACT:

```
holdForYou(registry, input & { verified?: { display: string[] } }, signal)
AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX = 'avatar-floor-verified-'   // S/avatar-types.ts; still starts with AVATAR_FLOOR_REQUEST_ID_PREFIX
```

- **Marking.** A hold with `verified` registers its ask with a request id starting `avatar-floor-verified-`. The ask spec schema (`src/shared/fork-ask-question-tool/ask-question-schema.ts`) is unchanged. Because the new prefix still starts with `avatar-floor-`, every existing user-provenance check in `ask.ts` keeps applying.
- `verified` is set for `approval.respond`, every removal verb and `settings.set`.
- **Card text.** `describeHold` appends the `display` lines verbatim, then `AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE` ("Approve this from an updated Quirky.") as the last line. `display` lines are host-built from the fresh request: the command line, the tool name with its input, or the target name. New desktop and mobile clients strip that exact last line when it is the question's final line. Ask events don't carry the request id to clients, and only verified holds end with that line, so clients match the line itself; the host still enforces who may approve. Old clients show it (amendment 2026-12-07, tech-spec feasibility).
- **Answer check** (`ask.ts`, the avatar-floor answer path near `:205`). For a request id with the verified prefix, the answer is accepted only when:
  - `ctx.clientKind === undefined` (in-process, this build), or
  - `ctx.clientCapabilities` includes `AVATAR_VERIFIED_HOLD_CAPABILITY = 'avatar-verified-hold.v1'`.
  - Otherwise it throws `client_cannot_verify`, and the message repeats the old-client line. This follows the model of `readsTurnItems` (`structured-agent-session-turn-item-capability.ts:23`). The existing user-provenance check runs first.
- **Binding.** The gate keeps the `requestDigest` of the held call in the call frame. After approval, the recheck compares it with a fresh `prepare` (see Floor computation). A mismatch is refused `avatar_state_changed`.
- If the host can't read the request to build `display` (for example `currentRequests` fails), it doesn't register a hold. The call is refused `avatar_state_changed`.

### Remote agent verbs (`AVATAR_AGENT_CAPABILITY = 'avatar-agent.v1'`)

Back-link: Surfaces and versions under [Behavior & scenarios](logic.md#behavior--scenarios). Both capabilities are exported from `S/avatar-capability.ts`, next to `AVATAR_RUNTIME_CAPABILITY`. `avatar-agent.v1` is added to the host's runtime capabilities unconditionally, not only when the avatar runs, because a remote host serves these methods without running its own avatar.

Two new methods (named `avatarAgent.*`, not `avatar.*`, because `AVATAR_RUNTIME_CAPABILITY` gates every `avatar.*` method and these must work on hosts that don't run an avatar), registered in the new `src/main/runtime/rpc/methods/avatar-agent.ts` and added to `methods/index.ts`, on every host:

CONTRACT:

```
avatarAgent.message  { sessionId; text; operationId }   -> { queued: true }
avatarAgent.presence { target: AgentTarget }            -> { lastPersonInputAt: number|null; focused: boolean }
```

- **Caller rule.** Callers must have `hasRuntimePairedProvenance` (`src/main/runtime/rpc/user-transport-provenance.ts`), so only a paired runtime host reaches them. Local callers use the in-process functions instead.
- **`avatarAgent.message`** sends with the avatar source, as `createAvatarLiaisonMessenger` (`M/avatar-liaison-message.ts`) does, and the text is prefixed with `AVATAR_MESSAGE_HEADER`.
- **No fallback to older hosts.** The gate checks the target host's runtime capabilities before every remote agent verb. A host without `avatar-agent.v1` gets `not_on_host` with its `status.appVersion` ([SC-9](logic.md#behavior--scenarios)). The gate never falls back to `agentSession.send`, because that send can't carry attribution.
- **`lastPersonInputAt`** comes from two sources:
  - Chats: the newest journal message or submission that `personSentTurn` would count (`M/avatar-turn-reading.ts:91`).
  - Terminals: `readLastInputAt(ptyId)` (`src/main/runtime/terminal-run-facts.ts:121`), excluding the avatar's own writes, recorded by operation id the way `src/main/fork-loops/input-attribution.ts` does.

### Focus reports

Back-link: [Data flow](logic.md#data-flow).

CONTRACT:

```
client.reportFocus { target: AgentTarget | null }   // called by desktop windows and the phone on focus change
```

- Registered in the new `src/main/runtime/rpc/methods/client-focus.ts`. The store is the new `M/avatar-focus-store.ts` (`AvatarFocusStore.report(connectionId, target)`, `.isFocused(target)`), keyed by the RPC connection. Callers must have user-transport provenance (`hasUserTransportProvenance`), so agents can't fake focus.
- The host keeps the latest report per client connection, in memory only, with a TTL of 120 s (`AVATAR_FOCUS_TTL_MS`). Clients re-report every 60 s while focused, and the report is dropped on disconnect.
- **Missing reports.** A missing report means not focused. The 5-minute input check still applies. Focus is a courtesy check, not one of the failure rules in [When a check fails](logic.md#when-a-check-fails).

### Attribution

Back-link: [Key decisions & rationale](logic.md#key-decisions--rationale) (messages are labeled).

- Avatar messages into chats use `AgentMessageSource` with kind `agent` and one sender named `AVATAR_HOME_NAME` (the existing liaison precedent). Older clients that don't know the field show it as "Message from Avatar" on mobile.
- The text starts with `AVATAR_MESSAGE_HEADER` (new, in `S/avatar-agent-contract.ts`; the exact line is "From your avatar:"), so clients that ignore `from` still show the label.
- Terminal messages get the same one-line header before the text.
- Desktop `Turn.tsx` `UserMessage` renders `from` attribution like mobile's `agentMessageAttribution` (`mobile/src/session/mobile-agent-message-attribution.ts`).

### Command patterns and script digests (new `M/avatar-command-pattern.ts`)

Back-link: [Creating rules](logic.md#creating-rules).

CONTRACT:

```
parseApprovedCommand(input: string) -> { argv: string[] } | { compound: true }
matchesPattern(pattern: { kind: 'command'|'tool'; value: string }, request) -> boolean
scriptDigest(worktreePath, argv) -> { digest: string; source: string } | null
```

- **Compound commands never match.** Anything containing `;`, `&&`, `||`, `|`, `$(`, a backtick, a redirection, or a newline is compound.
- **Command matching.**
  - A command pattern matches when the pattern's argv is a prefix of the request's argv, token for token.
  - Wrappers (`env`, `npx`, `pnpm exec`, `bunx`, `sudo`, `sh -c`) are not unwrapped, so a wrapped command doesn't match a bare pattern.
- **Tool matching.** A tool pattern matches the structured tool name exactly. A matching file tool must also have its path inside the rule's scope worktree.
- **What gets digested.** `scriptDigest` covers the repo-defined code a command runs:
  - `npm`, `pnpm`, `yarn` and `bun` with `test`, `run <x>` or a bare script name: the sha256 of the matching `scripts` entry in the worktree's `package.json`
  - `make <target>`: the Makefile
  - a repo-relative executable path (`./x`, `scripts/x.sh`): that file
  - anything else: null, meaning no indirection
- **When the digest is taken and checked.**
  - At confirmation, `confirmRule` stores `pattern.scriptDigest` when one applies.
  - At approval, a different digest, or a digest that can't be computed, means the rule doesn't lift, and the card shows the new script ([SC-12](logic.md#behavior--scenarios)).
- **Read-only commands.** `AVATAR_READ_ONLY_COMMANDS` (exported from `M/avatar-command-pattern.ts`; distinct from `READ_ONLY_COMMANDS` in `brainstorm-read-only-policy.ts`) is a fixed list of argv prefixes that don't trip `approved-action`:
  - `git status`, `git log`, `git diff`, `git show`, `git branch --list`
  - `ls`, `cat`, `head`, `tail`, `wc`, `rg`, `grep`, `find` without `-exec` or `-delete`, `pwd`
  - Read, Grep, Glob and LS tool names.

### Rules: what's valid (`avatar_rule_add` refinements)

Back-link: [Creating rules](logic.md#creating-rules). `LIFTABLE` and the condition table live in the new `S/avatar-floor-lifting.ts`, which both the refinements and `floorLiftingRule` import.

| Field                      | Allowed on                                                | Rule                                                                                                                                                    |
| -------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effect: 'allowFloor'`     | verbs in `LIFTABLE` only                                  | otherwise refused                                                                                                                                       |
| `pattern`                  | `approval.respond` with `allowFloor` only; required there | `{kind:'command'\|'tool', value}`; compound values refused                                                                                              |
| `condition`                | removal verbs with `allowFloor`                           | `worktree.rm`: `merged`; `automation.remove`: `finished` or `disabled`; `heimdall.remove`: `disarmed` or `finished`; `orchestration.abandon`: `stopped` |
| any rule on `settings.set` | never                                                     | refused                                                                                                                                                 |

- Generated rule text appends the pattern, the condition and, for `worktree.rm`, "never removes unmerged work". So clients that don't render the new fields still read the limits.
- **Judgment coverage of agent tool requests.** A judgment rule may cover `agent-tool-request`, which lets the avatar settle by denying or answering. Approving still needs a matching `allowFloor` pattern rule, because judgment coverage never lifts `approved-action` ([Creating rules](logic.md#creating-rules)).
- **Older builds.** An older build reads `allowFloor` through `openEnum` as `addIrreversible`, so the rule adds a hold for its verb and scope ([SC-14](logic.md#behavior--scenarios)). The proposal card shows the exact permission and scope, plus the source when known: the newest agent read in the turn, as "proposed after reading ⟨agent⟩".

### Pass-through aggregation

Back-link: the pass-through measure under [Behavior & scenarios](logic.md#behavior--scenarios).

CONTRACT:

```
AvatarPassThrough.weekly(weeks: number) -> Array<{ weekStart: string /* ISO date, Monday */; passed: number; settled: number; share: number | null }>
```

- **Counts.** `passed` counts the items in `passed` log rows (`M/avatar-pass.ts:74`). `settled` counts `settled-for-you` rows. `share = passed / (passed + settled)`, or `null` when both are 0.
- **Baseline.** On the first start of a build that has this code, the host computes the share over the 2 complete weeks before that start, from the retained log rows, and stores it once in the avatar database, in an `avatar_meta` table created outside the versioned schema so an older build stays writable, as `passThroughBaseline {weeks, passed, settled, share, recordedAt}`. Later starts never overwrite it. `avatar.state` returns the baseline next to the weekly series, and the 25% target is checked against it. Log retention is 30 days (`M/avatar-log-store.ts:113`), so the stored baseline survives pruning.

## Data models / schemas

SCHEMA (`S/avatar-types.ts`, persisted inside `avatar_rules.json`):

```
ActionRuleSpec = {
  verb: string
  effect: 'allow' | 'refuse' | 'addIrreversible' | 'allowFloor'
  pattern?: { kind: 'command' | 'tool'; value: string; scriptDigest?: string; scriptSource?: string }
  condition?: 'merged' | 'finished' | 'disabled' | 'disarmed' | 'stopped'
}
```

SCHEMA (new `S/avatar-agent-contract.ts`, shared by the verb modules, the gate, the host methods and the clients):

```
AgentTargetSchema, QuestionSourceSchema           // zod, the shapes under New verbs
AVATAR_USER_TALKING_WINDOW_MS = 300_000
AVATAR_FOCUS_TTL_MS = 120_000
AVATAR_MESSAGE_HEADER = 'From your avatar:'
AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE = 'Approve this from an updated Quirky.'
```

SCHEMA (new `S/avatar-floor-lifting.ts`): `LIFTABLE: Record<verbName, readonly AvatarFloorReason[]>` and `REMOVAL_CONDITIONS: Record<verbName, readonly condition[]>`, per the tables under Contracts.

Verified holds carry no new ask-spec field; they are marked by `AVATAR_FLOOR_VERIFIED_REQUEST_ID_PREFIX`.

SCHEMA (`S/avatar-cli-parity.ts`):

```
AVATAR_CLI_PARITY: Record<string /* 'chat send' or 'browser *' */, { verb: AvatarVerbName } | { excluded: 'spawns-process' | 'files' | 'gui' | 'tracker-write' | 'account' | 'user-only' | 'local-admin' | 'avatar-self' }>
```

Group wildcards (`'<top> *'`) are allowed only with `excluded`.

## DO-NOT-CHANGE fences

- **`S/avatar-schema.ts` fallbacks:** `openEnum` fallbacks for `effect` (`addIrreversible`), `kind`, `state` and `createdBy`. Shipped builds depend on unknown values degrading to "holds". Change a fallback and an older build could read a new rule as an allow.
- **`M/avatar-gate.ts:121-148` caller check:** only the bound avatar session may invoke. This is the boundary that nothing outside main can cross to act as the avatar.
- **`src/main/runtime/rpc/avatar-input-boundary.ts`:** the boundary that keeps others from writing into the avatar's own chat. The new methods target other sessions and must not loosen it.
- **`ask.ts` user-provenance checks (`:180-206`, `:262-273`):** approvals, workstream decisions and avatar-floor answers stay user-only. The new capability check is added after them, never instead of them.
- **`workstream.decisionAnswer` / `decisionReopen` user-only refusals (`fork-workstreams/workstreams.ts:415,424`):** workstream decisions stay with the liaison and you.
- **`S/avatar-verbs.ts:305`, the `worktree.rm` `irreversible: state.unmergedCommitCount !== 0` check:** unknown counts as irreversible. Floor-lifting rules lift it only at exactly 0.
- **`terminal.send` guard semantics (`terminal-agent-send-guard.ts`):** the agent-only send relies on it failing closed on a bare shell.

## Always / Ask / Never

**Always**

- Make every new floor-lifting path fail closed when its input is unknown.
- Route every avatar action through `AvatarGate.invoke`.
- Build card `display` lines from host-read state, never from the avatar's text.

**Ask** (stop and raise it)

- Any change to an existing verb's behavior beyond adding `tier`.
- Any new reason a rule could lift.
- Adding an `INBOX_ITEM_KIND_VALUES` member, because older clients coerce unknown kinds to `ask`.

**Never**

- Pass a client-supplied `from` through `agentSession.send`.
- Fall back to an unattributed send on an older host.
- Unwrap command wrappers when matching patterns.
- Run the full test suite locally.

## Cross-cutting

- **Security:** see the provenance tracking (`agentReadTargets`, the `unsolicited` label), verified holds, recheck after approval, and patterns.
- **Observability:** every refusal, hold and recheck failure writes a log row with its code. `avatar_state_changed` includes which fact changed.
- **Migration:** none. New rule fields are optional, and old rows parse unchanged.
- **Rollback:** a downgraded build degrades `allowFloor` rules to holds (SC-14). Older remote hosts answer `not_on_host`.
- **Mixed versions:** host capability `avatar-agent.v1` (remote agent verbs); client capability `avatar-verified-hold.v1` (approving verified holds).
- **Mobile:** verified card, rule fields, focus reports.
- **Folder workspaces:** agent verbs resolve sessions and terminals by id, so they don't need a worktree. `worktree.set` link fields refuse with a "folder workspace has no branch" error, mirroring `quirky review`.

## Testing strategy

Run one file at a time with `QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>`. The full suite runs on PR CI.

| File                                                            | Must cover                                                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `S/avatar-verbs.test.ts`                                        | every route names a registered method; core count in range; new verbs avoid streaming and user-only methods                                            |
| `S/avatar-rules.test.ts`                                        | `allowFloor` starts proposed; `floorLiftingRule` lifts only `LIFTABLE` reasons; an older-schema parse of `allowFloor` yields `addIrreversible` (SC-14) |
| `S/avatar-verb-args.test.ts`                                    | `avatar_rule_add` refinements per the validity table                                                                                                   |
| `M/avatar-command-pattern.test.ts` (new)                        | compound refusal; prefix matching; wrappers don't match; script digest changes (SC-12)                                                                 |
| `M/avatar-gate-floor.test.ts`                                   | the five new reasons; SC-4, SC-5 (the host holds a worker start traced to agent output), SC-6, SC-7, SC-11, SC-13; no-authority hold                   |
| `M/avatar-gate.test.ts`                                         | recheck: changed digest, agent exited (SC-16), merge state changed; `not_on_host` for an older remote host (SC-9)                                      |
| `M/avatar-settle.test.ts`                                       | `question.answer` under a rule (SC-2), without one (SC-3), refusing workstream decisions; `confirmRule` refuses widening a pattern                     |
| `src/main/runtime/rpc/methods/fork-ask-question-tool/ask` tests | verified hold refused without the client capability, accepted in-process and with it (SC-15)                                                           |
| `M/avatar-tool.test.ts`                                         | the tool lists core verbs, and accepts and routes a found verb                                                                                         |
| `src/cli/avatar-cli-parity.test.ts` (new)                       | every non-hidden command path has an entry                                                                                                             |
| `M/avatar-log-store` test (new)                                 | `passThroughWeekly` buckets and the null share                                                                                                         |
| Desktop `R/` and mobile `MOB/` component tests                  | verified block renders; rule fields render; Turn shows avatar attribution                                                                              |

## Non-goals

- Approving permission prompts of terminal agents. `approval.respond` covers structured chats and Heimdall only.
- Model-based matching in `verbs.find`.
- Persisting focus reports.
- Any change to liaison messaging, workstream decision answering, or the avatar's own chat boundary.
- The verbs the logic spec lists as out of reach.
