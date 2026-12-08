# Workstream pipelines: tech spec

**Status:** Revised after review (2026-12-07) · Logic spec: [logic.md](logic.md) (see its 2026-12-07 amendments) · Mock: [mock/mock.html](mock/mock.html) · Builds on [#768 tech spec](../2026-12-01-workstreams/tech.md) and [liaison tech spec](../2026-12-03-workstream-liaison/tech.md)

All paths are relative to the repo root. Feature code lives in the existing `fork-workstreams` folders, with the Settings › Pipelines UI under `src/renderer/src/components/settings/pipelines/`. Line numbers are as of `f313751c2f`.

## Architecture

([logic: Conceptual model](logic.md#conceptual-model), [Data flow](logic.md#data-flow))

Workstream pipelines add a **YAML pipeline library** and a **host-owned stage state machine** on top of the existing workstream record, decision ledger, orchestration mailbox, native-chat turn observer and peer RPC layer. Nothing adds a new transport, a `MESSAGE_TYPES` value, an orchestration DB migration or a `RUNTIME_PROTOCOL_VERSION` bump.

- **Pipeline library** (`src/main/fork-workstreams/pipeline-store.ts`, `src/shared/fork-workstreams/pipeline-yaml.ts`): YAML files under `<dirname(workspaceDir)>/pipelines/*.yaml`, the same root derivation as `workstreamsRootForWorkspaceDir` (`src/main/fork-workstreams/workstream-folder.ts:29`). Uses the installed `yaml` (`^2.9.1`, `package.json:212`) `parseDocument` API so canvas edits update nodes in place without stripping comments or reordering keys. Seeds editable `feature.yaml` and `bug-fix.yaml` starters. Watches the directory with `node:fs` `watch(..., { persistent: false })`, the pattern in `src/main/ipc/runtime-environments/runtime-environment-preference.ts:60`.
- **Record** (`workstream-types.ts`, `workstream-pipeline-types.ts`, `workstream-schema.ts`): adds `pipelineRun`, `anchorRepoId`, `authorship` and `authorshipTrackedSince` to `Workstream`, all defaulted, keeping `schemaVersion: 1`. Pipeline `ActivityKind`s project onto `kind: 'milestone'` + `pipelineKind` on the wire via `projectActivityForWire` (`src/shared/fork-workstreams/workstream-activity-wire.ts:13`). Locked reproduction test contents live outside the record (see §4).
- **Stage service** (`src/main/fork-workstreams/workstream-pipelines.ts`): apply and switch, skip conditions, cast and skill resolution, stage launches, round counting, advance, verdicts, handoffs, the decision outcome table, Reopen, and restart reconciliation (`start()`). Every record transition runs through `WorkstreamService.mutate` (`src/main/fork-workstreams/workstream-service.ts:412`).
- **Gate runner** (`src/main/fork-workstreams/pipeline-gate-runner.ts`, `pipeline-test-outcome.ts`): per-member gate lease, idle and clean preconditions, latest-commit checks in the member worktree (folders in place), the base-commit half of `fails at base, passes now` in a temporary detached worktree, post-run verification and restore, test-outcome classification, `draft PR open` via `runtime.getHostedReviewForBranch` (`src/main/runtime/runtime-hosted-review-commands.ts:103`), and peer dispatch via `callPeer` (`src/main/fork-workstreams/workstream-host-reads.ts:65`).
- **Attribution** (`src/main/fork-workstreams/workstream-authorship.ts`): records authors per member on the workstream from a new listener on `StructuredAgentSessionTurnObserver` (`src/main/native-chat/agent-session-wire/structured-agent-session-turn-observer.ts:92`), fed with the attributed file list `finishTurn` already computes (`:329`) plus `editedOutside` paths before early returns. Sessions it can't attribute count as authors.
- **Decisions** (`workstream-decisions.ts`, `workstream-decision-records.ts`, `workstream-decision-ledger-edits.ts`): a host-internal filing entry for pipeline decisions, `'required-stage'` in `DecisionFloor`, settlement and Reopen hooks that run inside the same `mutate`, and a predicate-based withdrawal generalized from `WorkerDecisionWithdrawals.settleAsWithdrawn` (`workstream-decision-ledger-edits.ts:162`).
- **Monitor and signals** (`src/main/fork-workstreams/pipeline-monitor.ts`, `workstream-supervisor.ts`): per-session timers, unanswered-question promotion, hard-limit interrupt through a new host-initiated cancel, and the SC-19 re-wake.
- **Renderer and mobile:** Pipeline selector in `NewWorkstreamDialog`; `PipelineCard`, `StageDetailSheet` and `ChangePipelineDialog` on the dashboard; a `pipelines` Settings section (`PipelineCanvas`, docked 7-tab `StageEditorPopover`, Monaco YAML view); stage status strip and handoff sheet on mobile.
- **Capabilities:** `workstream-pipelines.v1` gates pipeline RPCs and UI. `workstream-pipelines-peer-gate.v1` gates the peer methods in §4.

## Code references

([logic: Scope & non-goals](logic.md#scope--non-goals), [Screens](logic.md#screens))

### Create

| Path                                                                                      | Holds                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/fork-workstreams/pipeline-capability.ts`                                      | `WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY`, `WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY`                                                                                                          |
| `src/shared/fork-workstreams/workstream-pipeline-types.ts`                                | Every type in [Data models](#data-models)                                                                                                                                                       |
| `src/shared/fork-workstreams/workstream-pipeline-schema.ts`                               | Zod schemas for the above using `openEnum` (`src/shared/zod-salvage.ts:92`) and `z.looseObject`                                                                                                 |
| `src/shared/fork-workstreams/pipeline-yaml.ts`                                            | `parsePipelineYaml`, `validatePipelineDefinition`, `validatePipelineLibrary`, `applyPipelinePatchToYaml`                                                                                        |
| `src/shared/fork-workstreams/pipeline-starters.ts`                                        | `feature.yaml` and `bug-fix.yaml` starter documents                                                                                                                                             |
| `src/shared/fork-workstreams/pipeline-model-families.ts`                                  | `resolveModelFamily`, `BUILT_IN_TIER_DEFAULTS`, `resolveTierCandidates`                                                                                                                         |
| `src/shared/fork-workstreams/pipeline-tracker-kind.ts`                                    | `inferPipelineIssueKind(tracker, quirkyKind)`                                                                                                                                                   |
| `src/shared/fork-workstreams/pipeline-stage-rules.ts`                                     | Pure rules: `evaluateSkipConditionResult`, `resolveCastFromCandidates`, `stageDecisionFloor`, `nextNonSkippedHandoff`, `findingsSignature`, `effectiveRoundCap`, `effectiveAttempts`            |
| `src/shared/fork-workstreams/pipeline-decision-outcomes.ts`                               | The decision outcome table in §6: options per `StageDecisionKind` and the transition each option makes                                                                                          |
| `src/shared/fork-workstreams/pipeline-stage-brief.ts`                                     | `buildStageBrief`: the launch brief (stage, skill pointer, prompt, inputs, previous handoff, handoff template as outline, available `quirky workstream stage` verbs), quoting via `quoteAsData` |
| `src/main/fork-workstreams/pipeline-store.ts`                                             | `PipelineStore` (§1)                                                                                                                                                                            |
| `src/main/fork-workstreams/workstream-pipelines.ts`                                       | `WorkstreamPipelines` (§3)                                                                                                                                                                      |
| `src/main/fork-workstreams/pipeline-gate-runner.ts`                                       | `PipelineGateRunner` and `MemberGateLease` (§4)                                                                                                                                                 |
| `src/main/fork-workstreams/pipeline-test-outcome.ts`                                      | `classifyTestRunnerOutcome`, `parseFailedTestCount` (§4); `parseTestCounts` stays untouched                                                                                                     |
| `src/main/fork-workstreams/pipeline-locked-tests.ts`                                      | Store and sha-verified read of locked reproduction test contents (§4)                                                                                                                           |
| `src/main/fork-workstreams/workstream-authorship.ts`                                      | `WorkstreamAuthorship` (§5)                                                                                                                                                                     |
| `src/main/fork-workstreams/workstream-agent-rows.ts`                                      | `readAgentRows`, moved from `supervisor-registration.ts:61` and exported for the gate runner's idle test                                                                                        |
| `src/main/fork-workstreams/pipeline-monitor.ts`                                           | `PipelineMonitor` (§7)                                                                                                                                                                          |
| `src/main/runtime/rpc/methods/fork-workstreams/pipelines.ts`                              | `PIPELINE_METHODS`: `pipeline.*` library RPCs, `workstream.pipeline*` and `workstream.stage*`, and the peer methods                                                                             |
| `src/renderer/src/components/fork-workstreams/dashboard/PipelineCard.tsx`                 | Stage pills, current stage, gate badge, cast line, handoff link, interactive session buttons, stuck and waiting-on-orchestrator banners, pipeline menu                                          |
| `src/renderer/src/components/fork-workstreams/StageDetailSheet.tsx`                       | Per-member gate results, rounds and agents, cast and reason, handoff note, cap decision, Skip                                                                                                   |
| `src/renderer/src/components/fork-workstreams/ChangePipelineDialog.tsx`                   | Pipeline and Start-at selects, skipped-stages note, running-sessions and open-decisions warning                                                                                                 |
| `src/renderer/src/components/settings/pipelines/PipelinesSettingsSection.tsx`             | Pipeline tabs, Form/YAML toggle, metadata, validation banner, Save, new pipeline starters                                                                                                       |
| `src/renderer/src/components/settings/pipelines/PipelineCanvas.tsx`                       | Pan/zoom q-flow canvas: stage panels, single-agent vs check/fix nodes, gate diamonds, Yes/No edges, skip arcs                                                                                   |
| `src/renderer/src/components/settings/pipelines/StageEditorPopover.tsx`                   | Docked popover (up to 600px), 7 tabs: Instructions, Gate, Rounds, Inputs & outputs, Handoff, Skip, Limits                                                                                       |
| `src/renderer/src/components/settings/pipelines/PipelineCastField.tsx`                    | Agent/model/effort or rule, plus ordered fallbacks                                                                                                                                              |
| `src/renderer/src/components/settings/pipelines/PipelineYamlEditor.tsx`                   | Monaco YAML editor with `monacoThemeFor` (`src/renderer/src/lib/monaco-graphite-theme.ts`)                                                                                                      |
| `src/renderer/src/components/fork-workstreams/locales-pipelines/{en,es,fr,ja,ko,zh}.json` | `components.fork-workstreams.pipelines.*` and `settings.pipelines.*` strings                                                                                                                    |
| `mobile/src/fork-workstreams/StageHandoffSheet.tsx`                                       | Latest non-skipped handoff note                                                                                                                                                                 |

### Modify

| Path                                                                                                                                                                                                                             | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/fork-workstreams/workstream-types.ts` (`TrackerRef` :23, `ActivityKind` :53, `ActivityEntry` :85, `Workstream` :120, `WorkstreamCreateParams` :191)                                                                  | `issueKind?` on `TrackerRef`; the `Workstream` additions in Data models; pipeline `ActivityKind`s and `pipelineKind?` on `ActivityEntry`; `pipelineId?` and `anchorRepoId?` on `WorkstreamCreateParams`                                                                                                                                                                                                                                                                      |
| `src/shared/fork-workstreams/workstream-schema.ts` (`ACTIVITY_KIND_VALUES` :38, `activityEntrySchema` :107, `workstreamSchema` :122)                                                                                             | Schemas for the above, each with a default (`null`, `{}`)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/shared/fork-workstreams/workstream-activity-wire.ts` (`projectActivityForWire` :13)                                                                                                                                         | Project pipeline kinds to `milestone` + `pipelineKind`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/shared/fork-workstreams/workstream-decision-types.ts` (`DecisionFloor` :19, `DecisionSourceKind` :21, `DecisionSettlement` :28, `Decision` :37, `LiaisonSignalKind` :80)                                                    | `'required-stage'` floor; `'pipeline'` source kind; `withdrawn?: boolean` on `DecisionSettlement`; `stage?: StageDecisionMeta \| null` on `Decision`; pipeline milestone kinds in `LiaisonSignalKind`                                                                                                                                                                                                                                                                        |
| `src/shared/fork-workstreams/workstream-decision-schema.ts` (`DECISION_FLOOR_VALUES` :14, `DECISION_SOURCE_KIND_VALUES` :16, `decisionSettlementSchema` :41, `decisionSchema` :51)                                               | Add the values; unknown floor still falls back to `'irreversible'`, unknown source kind to `'orchestrator'`; `withdrawn` defaults to `false`; `stage` defaults to `null`                                                                                                                                                                                                                                                                                                     |
| `src/shared/fork-workstreams/workstream-rpc-contract.ts` (`WORKSTREAM_RPC_METHODS` :36, `WORKSTREAM_MOBILE_RPC_METHODS` :67, `WORKSTREAM_ERROR_CODES` :75, `workstreamCreateParams` :134)                                        | Pipeline methods, the §3 error codes, `pipelineId` and `anchorRepoId` on create, Zod param/result schemas                                                                                                                                                                                                                                                                                                                                                                    |
| `src/shared/fork-workstreams/workstreams-bridge-contract.ts` (:30, :33) and `src/preload/api/workstreams-bridge.ts` (:21)                                                                                                        | `PIPELINES_CHANGED_CHANNEL = 'pipelines:changed'`; preload methods for library and workstream pipeline calls                                                                                                                                                                                                                                                                                                                                                                 |
| `src/shared/fork-workstreams/orchestrator-preamble.ts` (`quoteAsData` :5, `buildOrchestratorPreamble` :10) and `liaison-preamble.ts` (:10)                                                                                       | Export `quoteAsData`; orchestrator preamble names the stage verbs; liaison preamble names stage milestones and the `required-stage` floor                                                                                                                                                                                                                                                                                                                                    |
| `src/shared/fork-loops/loop-progress.ts` (`globToRegExp` :70)                                                                                                                                                                    | Export `globToRegExp` unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/shared/global-settings-types.ts` (:370), `src/shared/default-global-settings.ts` (:203), `src/shared/rpc-contract/client-settings-params.ts` (:92)                                                                          | `pipelineTierOverrides?`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/shared/protocol-version.ts` (`RUNTIME_CAPABILITIES` :163) and `src/shared/protocol-version-published-capabilities.test.ts`                                                                                                  | Append both capabilities; do not bump `RUNTIME_PROTOCOL_VERSION`                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/shared/rpc-contract/rpc-params-catalog.generated.ts`                                                                                                                                                                        | Regenerate with `pnpm run generate:rpc-params-catalog`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/main/native-chat/agent-session-wire/structured-agent-session-turn-observer.ts` (deps :61, class :92, `finishTurn` :258, plain-folder return :282, unchanged-tree return :291, attribution :329)                             | Optional `turnListener` dep (§5): `turnStarted` when a turn's before-snapshot starts, `turnAttributed` with `attributeTurnChanges` (:329) plus `editedOutside` extracted from `items.flatMap(editedPathsOfItem)` before both the plain-folder return (:282) and the `after.tree === before.tree` return (:291), and `turnUnattributed` on every snapshot failure, plain-folder shell writes, turn end with no recorded start, and pending turns evicted by `remember` (:153) |
| `src/main/native-chat/agent-session-wire/structured-agent-session-host-mutations.ts` (`sendStructuredAgentSessionTurn` :57, `cancelStructuredAgentSessionTurn` :125, `structuredAgentSessionMutationDelegates` :244)             | Add `hostInitiatedSessionMutations(context)` exposing `cancelTurn(sessionId, turnId)` and `sendTurn(sessionId, text)` for Quirky's own calls (§7)                                                                                                                                                                                                                                                                                                                            |
| `src/main/runtime/rpc/methods/fork-workstreams/workstreams.ts` (`assertUserTransport` :104)                                                                                                                                      | Export `assertUserTransport` for `pipelines.ts`; register `PIPELINE_METHODS`                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/main/fork-workstreams/workstream-service-ports.ts` (`WorkstreamSignalKind` :109)                                                                                                                                            | Add `PipelineSignalKind`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/main/fork-workstreams/workstream-escalation-port.ts` (`STABLE_CODE_FOR_WORKSTREAM_ERROR` :28)                                                                                                                               | Map every new error code                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/main/fork-workstreams/workstream-decisions.ts` (`start` :97, `request` :113, `file` :123, `settle` :191, `answer` :266, `reopen` :296, `settleFromUser` :505)                                                               | `fileForPipeline` (§6); stage hooks inside the existing `mutate` calls of `settle`, `settleFromUser` and `reopen`; reject reopening withdrawn or prior-run stage decisions before `reopenDecision` mutates them                                                                                                                                                                                                                                                              |
| `src/main/fork-workstreams/workstream-decision-records.ts` (`newDecision` :89, `settleByLiaison` :276, `reopenDecision` :311)                                                                                                    | Persist `stage` metadata and the `'pipeline'` source; floor enforcement at :283 is unchanged                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/main/fork-workstreams/workstream-decision-ledger-edits.ts` (`WorkerDecisionWithdrawals` :95, `settleAsWithdrawn` :162)                                                                                                      | Extract the in-draft part of `settleAsWithdrawn` into exported `withdrawDecisionsInDraft(draft, predicate, text, at)` setting `settlement.withdrawn = true`, returning the asks and notices to retire after commit; the worker path calls it unchanged                                                                                                                                                                                                                       |
| `src/main/fork-workstreams/workstream-lifecycle.ts` (`create` :42, `closeCommit` :210, `reopen` :304)                                                                                                                            | On create: persist `anchorRepoId`, set `authorshipTrackedSince`, apply `pipelineId`; on close: stop stage sessions and monitors                                                                                                                                                                                                                                                                                                                                              |
| `src/main/fork-workstreams/workstream-supervisor.ts` (`DEDUPED_SIGNAL_KINDS` :28, `signal` :127, `onWorkerNeedsInput` :176, `onWorkerTurnProgress` :258, `onSessionDeath` :263)                                                  | Pipeline kinds and dedupe subjects (§7); forward worker events to `PipelineMonitor`                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/main/fork-workstreams/supervisor-registration.ts` (`readAgentRows` :61, `NORMAL_PRIORITY_SIGNAL_KINDS` :129, `createWorkstreamSupervision` :228)                                                                            | Import `readAgentRows` from its new module; register pipeline signal priorities; expose `fenceOrchestratorMailbox(runId)`                                                                                                                                                                                                                                                                                                                                                    |
| `src/main/fork-workstreams/registration.ts` (`startWorkstreams` :488)                                                                                                                                                            | Construct the new services; call `WorkstreamPipelines.start()` after `WorkstreamDecisions.start()`; forward `pipelines:changed`                                                                                                                                                                                                                                                                                                                                              |
| `src/main/runtime/rpc/methods/index.ts`                                                                                                                                                                                          | Register `PIPELINE_METHODS`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/cli/fork-workstreams/specs.ts` (:6) and `handlers.ts` (:250)                                                                                                                                                                | `quirky workstream stage show\|launch\|advance\|skip\|verdict\|handoff`                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/renderer/src/fork-workstreams/workstreams-slice.ts` (:24, :36), `workstream-selectors.ts` (:35), `workstream-mutation-routing.ts` (:19), `wire-workstreams-ipc-events.ts` (:32)                                             | Issue kind on `NewWorkstreamModalData.quirkyIssue`; `{ kind: 'stage'; workstreamId; stageId }` sheet; library state and `pipelines:changed` listener; selectors and mutation routes                                                                                                                                                                                                                                                                                          |
| `src/renderer/src/store/slices/ui/ui-slice-contract-contextual.ts` (:58) and `src/renderer/src/app-shell/AppRootSurfaces.tsx` (:49, :319)                                                                                        | `'change-pipeline'` modal, lazy-mounted                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/renderer/src/components/fork-workstreams/NewWorkstreamDialog.tsx` (:91-170, :333, anchor repo :362)                                                                                                                         | Issue kind and labels into `TrackerSelection`; preselect via `inferPipelineIssueKind`; Pipeline select and stage preview; pass `pipelineId` and `anchorRepoId` to create                                                                                                                                                                                                                                                                                                     |
| `src/renderer/src/components/fork-workstreams/dashboard/DashboardOverviewTab.tsx` (:31), `DashboardStatusStrip.tsx` (:11), `DashboardSheets.tsx` (:9), `DashboardHeader.tsx` (:13)                                               | Mount `PipelineCard` above `DecisionsCard`; stage and gate in the strip; mount `StageDetailSheet`; pipeline menu                                                                                                                                                                                                                                                                                                                                                             |
| `src/renderer/src/components/fork-workstreams/localization-catalog.ts` (:43)                                                                                                                                                     | Append `locales-pipelines`                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/renderer/src/lib/settings-navigation-types.ts` (:16), `src/renderer/src/hooks/settings-navigation-workflow-sections.ts` (:26), `src/renderer/src/components/settings/settings-page-renderer.tsx` (`renderSettingsPage` :75) | Register the `'pipelines'` tab under workflows and render it                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `mobile/src/fork-workstreams/use-workstreams.ts` (:93, :133) and `WorkstreamDashboardScreen.tsx` (:274)                                                                                                                          | `pipelineRun` and `pipelinesCapable` on `WorkstreamEntry`; stage and gate in the strip; handoff link                                                                                                                                                                                                                                                                                                                                                                         |

`runtime-rpc-mobile-method-routing.ts` needs no change: the phone reads stage state through `workstream.get` and answers stage decisions through the existing decision methods.

## Contracts & interfaces

### 1. Pipeline library and YAML round-trip ([logic: Conceptual model](logic.md#conceptual-model), [SC-14, SC-15](logic.md#changing-pipelines-casting-stuck-sessions-compatibility))

CONTRACT:

```
PipelineStore (main, owning host):
  pipelinesDir() -> string                         // join(dirname(workspaceDir), 'pipelines')
  list() -> Promise<PipelineLibraryEntry[]>        // valid and invalid files, with issues
  get(id) -> Promise<PipelineLibraryEntry>         // pipeline_not_found
  saveYaml(id, rawYaml) -> Promise<PipelineLibraryEntry>            // pipeline_invalid {issues}; temp file + rename
  saveDefinition(id, def) -> Promise<PipelineLibraryEntry>          // patches the existing parseDocument AST
  createFromStarter({id, name, starter: 'feature'|'bug-fix'|'blank'}) -> Promise<PipelineLibraryEntry>  // pipeline_already_exists | invalid_argument
  onChanged(listener) -> () => void
```

REGEX (pipeline id): `^[a-z0-9][a-z0-9_-]{0,63}$`

- **Paths:** an id maps only to `<pipelinesDir>/<id>.yaml`.
- **Seeding:** the first `list()` creates `<pipelinesDir>` and seeds both starters only when the directory did not exist, so a deleted starter stays deleted.
- **Validation:**
  - Each stage has a unique `id`, a non-empty `name` and at least one of `skill` or `prompt`.
  - `gate.attempts` must be in `1..10` on non-rounds evidence gates, and `rounds.max` in `1..10`.
  - `limits` values are positive integers with `softMinutes < hardMinutes`, and `relaunches` is in `0..10`.
  - `gate.failedTestPattern`, when set, must compile as a JavaScript regex.
  - `inputs` must name an earlier stage's declared output.
  - An `IssueKind` in `defaultFor` is claimed by at most one file in the library. A duplicate marks both files with `duplicate_default_kind`.
  - Invalid files stay in `list()` with `valid: false` and `issues` pinned to stage, tab and field (SC-15). `apply` and `create` refuse them with `pipeline_invalid`.
- **Round-trip:** `applyPipelinePatchToYaml(existingRaw, nextDef)` sets only changed nodes through `doc.setIn` and matches sequence entries by `stage.id`, so comments and key order survive.

### 2. Cast resolution, model families, tiers and skills ([logic: Data flow](logic.md#data-flow), [SC-3, SC-12](logic.md#behavior--scenarios))

CONTRACT:

```
resolveStageCast(input: {
  cast: StageCast | null                  // null => workstream.settings.defaultWorkerAgent
  override: CastOverride | null           // from a settled cast-fallback decision; consumed by this launch
  role: 'work' | 'check' | 'fix'
  stageSkill: string | null
  allowPromptOnly: boolean                // from a settled missing-skill decision
  isRemoteMember: boolean
  authorFamilies: readonly (ModelFamily)[]    // of every author of the members under review; may include 'unknown'
  enabledAgents: readonly EnabledAgentDescriptor[]
  tierOverrides: GlobalSettings['pipelineTierOverrides']
  skillAvailability: SkillAvailabilityLookup
}) ->
  | { ok: true; agent; model; effort; family; surface: 'chat' | 'terminal'; reason: string }
  | { ok: false; kind: 'missing-skill'; skill: string }
  | { ok: false; kind: 'no-agent-fits'; tried: CastAttemptNote[]; options: DecisionOption[] }
```

- **Model family:** `ModelFamily` resolves from the explicit model string first (`claude-*`, `opus`, `sonnet`, `haiku` → `claude`; `gpt-*`, `o1*`, `o3*`, `o4*`, `codex*` → `openai`; `gemini-*` → `gemini`; `grok-*` → `grok`). Next it uses the agent's configured default model from `src/shared/agent-session-option-catalog.ts`, then the single-provider harness default (`claude`, `codex`, `gemini`, `grok`). Multi-provider harnesses (`omp`, `pi`, `opencode`, `opencode2`, `cursor`, `antigravity`) with no determinable model resolve to `'unknown'`.
- **`different-family`:** a candidate qualifies only when its family is known and differs from every entry in `authorFamilies`. An `'unknown'` author family matches every family, so the rule then has no candidate and files the no-agent-fits decision.
- **Tiers:** `BUILT_IN_TIER_DEFAULTS` maps `cheap` and `strong` to ordered `TierCandidate`s, filtered to enabled agents. `pipelineTierOverrides` replaces a tier's list when set.
- **Skills:**
  - If `stageSkill` is absent from `buildSharedSkillInventory` (`src/main/native-chat/shared-skills/shared-skill-inventory.ts:432`) and `allowPromptOnly` is false, the result is `missing-skill`.
  - Otherwise each local candidate is checked against `sharedSkillEngineView` (`shared-skill-engine-view.ts:245`). A candidate can't load the skill if it isn't in `REGISTERED_STRUCTURED_AGENTS` (`src/main/agent-launch/agent-launch-mode.ts:85`) and lacks the skill natively, or if the skill isn't shared and isn't native to that engine.
- **Check role:** a local `check` candidate must have a native-chat engine. A terminal check session can't be attributed, so it would count as an author and could never record a verdict.
- **Remote members:** `surface` is always `'terminal'` (`src/main/runtime/rpc/methods/orchestration/worker/workers.ts:92-94`). The skill must already be installed on the remote host.
- **Flat options:** `options` holds one `DecisionOption` per choice (`allow:<agent>`, `relax`, `stop`), so older clients and mobile render buttons (SC-12, SC-20).

### 3. Stage lifecycle (`WorkstreamPipelines`) ([logic: Data flow](logic.md#data-flow), [Status & amendments](logic.md#status--amendments))

CONTRACT:

```
WorkstreamPipelines (main, owning host):
  start() -> Promise<void>                                                       // restart reconciliation; after WorkstreamDecisions.start()
  apply(id, {pipelineId, startStageId?}, caller) -> Promise<Workstream>
  switchPipeline(id, {pipelineId, startStageId}, caller) -> Promise<Workstream>
  showStage(id, {stageId?}, caller) -> StageView
  launchSession(id, {stageId?, role, memberWorkspaceKey?, memberHostId?, brief, relaunch?}, caller) -> Promise<StageLaunchResult>
  writeHandoff(id, {stageId?, note, outputs?, testCommand?, testFile?}, caller) -> Promise<Workstream>
  requestAdvance(id, {stageId?}, caller) -> Promise<StageAdvanceResult>
  requestSkip(id, {stageId?, reason}, caller) -> Promise<Workstream>
  recordVerdict(id, {stageId?, verdict: 'pass'|'fail', summary, findingKeys: string[], relayedFrom?: string}, caller) -> Promise<Workstream>
  // called inside WorkstreamDecisions' mutate:
  applySettlementInDraft(draft, decision, answer, at) -> PipelineEffect[]
  applyReopenInDraft(draft, decision, previous: DecisionSettlement, corrected: UserAnswer, at) -> PipelineEffect[]
```

**Caller rules.** Callers resolve through `resolveWorkstreamCaller` (`src/main/runtime/rpc/methods/fork-workstreams/workstream-rpc-caller.ts:10`). A claim that fails verification yields `agentSessionId: null` (`:36`), and `WorkstreamService.roleFor` reads null as the user (`workstream-service.ts:161`). So pipeline methods never infer the user from a null caller:

| Method                                                                             | Allowed                                                                                                                                                                              |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pipeline.list`, `pipeline.get`, `workstream.stageShow`                            | Any caller the workstream read path allows                                                                                                                                           |
| `pipeline.saveYaml`, `saveDefinition`, `create`, `pipelineApply`, `pipelineSwitch` | `assertUserTransport` (`workstreams.ts:104`, `hasUserTransportProvenance` at `src/main/runtime/rpc/user-transport-provenance.ts:10`)                                                 |
| `stageLaunch`                                                                      | Verified session (`agentSessionId !== null`) whose role is `orchestrator`                                                                                                            |
| `stageAdvance`                                                                     | Verified orchestrator. On an interactive stage, also user transport, or the verified session bound to that stage                                                                     |
| `stageSkipRequest`                                                                 | Verified orchestrator, or user transport                                                                                                                                             |
| `stageHandoff`                                                                     | Verified orchestrator, or a verified session bound to the current stage                                                                                                              |
| `stageVerdict`                                                                     | Verified session bound as `check` to the current stage, local to this host, and not an author (§5). With `relayedFrom`, the verified orchestrator, for a remote `check` binding only |
| `pipeline.runGateCheck`, `pipeline.readMemberState` (peer)                         | `caller.kind === 'paired-device'` with a non-mobile client kind and no session claim; everything else, including `local-cli`, is refused                                             |

Any other caller gets `caller_not_allowed`, and a refused verdict also appends `stage-verdict-refused` (SC-5). Remote stage sessions can't verify on the owning host (`orchestration-session-caller.ts:297-301`). The orchestrator writes their handoff and relays a remote check's result with `stageVerdict --relayed-from <sessionId>`.

- **What a relayed verdict does:** it's stored with `relayedBy: 'orchestrator'`. It counts for rounds: it ends the check side, unlocks `fix`, and feeds `findingsSignature`.
- **What it can't do:** it never satisfies a reviewer gate. When every member under review has a `pass`, local or relayed, and at least one is relayed, advance files `stage-approval` (`degradedFrom` includes `'remote-check'`) with the relayed summaries.

**Apply and switch.**

1. Load the pipeline with `PipelineStore.get`, failing with `pipeline_invalid` if it's invalid.
2. Snapshot the definition into `pipelineRun.definition` (SC-14).
3. On a switch, in one `mutate`:
   - Withdraw unsettled stage decisions from the old run with `withdrawDecisionsInDraft` (predicate: `decision.stage?.pipelineRunId === oldRun.id`).
   - Carry over `passed` state, handoff and outputs for stages **before `startStageId`** whose `name` matches a stage that passed in the old run.
   - Mark the other stages before `startStageId` as `skipped` by `'user'`.
   - Open `startStageId`, listing missing inputs in the wake.

   After the commit, stop the old run's live sessions and retire the withdrawn asks.

**Opening a stage.**

- **Skip conditions** run unless `required`:
  - `diff-lines-lt` sums `git diff --numstat <branchBase>...HEAD` across changed git members. A remote member uses `pipeline.readMemberState`. A member it can't read means the condition doesn't fire.
  - `changed-files-match` uses `globToRegExp` (`src/shared/fork-loops/loop-progress.ts:70`), and every changed file must match.
  - `workspace-kind` checks for folder members.
  - `shell` runs on the owning host with the workstream folder as cwd, `QUIRKY_PIPELINE_MEMBERS` set to newline-separated local member paths, and a 30-second timeout. It's met only on exit 0.
- **A met condition** marks the stage `skipped` by `'condition'` with the reason and opens the next stage. The next stage inherits `nextNonSkippedHandoff` (SC-6).
- **An interactive stage** is launched by Quirky as a native chat in `workstream.home.folderPath`. Member paths (or `anchorRepoId`'s repo path when there are no members, SC-9) go in as `additionalDirectories` where the engine supports it (`src/main/claude/claude-structured-launch-args.ts`). Otherwise they're listed in the brief. The binding gets `role: 'work'`, the status becomes `waiting-on-you` (`reason: 'interactive'`), and the session's timers pause. The dashboard's interactive stage card has an Ask to advance button that calls `workstream.stageAdvance` with user transport.
- **Any other stage** becomes `open` (or `in-round` round 1), records `startingCommitByMember`, and signals `stage-opened`.

**Launching.**

- `buildStageBrief` assembles the brief: the skill pointer, the prompt, inputs as resolved paths (missing ones named), the previous handoff note, and `handoffTemplate` as the note's outline. Quirky never renders the template.
- **Continue session:** when `continueSession` is set, the previous non-skipped stage's last `work` or `fix` binding is reused if it's local and alive and its agent and model equal the resolved cast. Quirky sends the brief with `hostInitiatedSessionMutations.sendTurn` and rebinds the session. Otherwise it launches fresh.
- **Check sessions** launch with the engine's read-only permission mode where one exists (see Ask).
- **Relaunches (SC-18):** a launch is a relaunch when `relaunch: true`, or when an earlier binding for the same `(stageId, role, round, memberKey)` ended without recording its round result (a verdict, relayed verdict or, on single-agent rounds, a finished turn). A relaunch needs `relaunches < limits.relaunches + extraRelaunches` and increments `relaunches`, never `attempts`. Otherwise Quirky refuses with `relaunches_exhausted` and files `relaunches-exhausted`.
- **Gate lease:** a launch into a member whose gate lease is held fails with `member_gate_running`.

**Rounds.** Rounds count from launches, so there's no separate round-report call:

- **Check-then-fix:**
  - A `check` launch for a member that already has a verdict in the current round starts round `n+1`.
  - A launch past `effectiveRoundCap` (`rounds.max + extraRounds`) is refused with `round_cap_reached`.
  - A `fix` launch is refused with `round_check_required` until the current round has a `fail` verdict, and while a `round-cap` decision is open.
  - A round can hold one check per member, so multi-member reviews share a round.
  - **At the cap:** when a `fail` verdict lands in round `effectiveRoundCap`, Quirky files `round-cap` right away, before any fix session (SC-4).
- **Single-agent:** each `work` launch that isn't a relaunch starts the next round, with the same cap.
- **No progress**, only if `stopOnNoProgress` is set:
  - **Same findings:** when a `fail` verdict is recorded, its `findingsSignature` (sha256 of the sorted, trimmed, lowercased `findingKeys`) equals the previous round's. This is checked at once, so no fix session is spent.
  - **Nothing changed:** at the next round's launch, the tree fingerprint (`HEAD` plus a hash of `git status --porcelain`) of every member under review is unchanged since the previous round started.

  Either way, Quirky signals `stage-rounds-ended (no-progress)` and files `round-cap`, or advances when the gate is `orchestrator`.

- **Clean pass:** a `pass` verdict lets the orchestrator or check session write the handoff and advance without a fix session (SC-3).

**Advancing (`requestAdvance`).**

- **Single flight:** a second call for the same stage while one runs, or while the stage is `checking-gate`, fails with `stage_gate_in_progress`.

The steps run in order, and each returns without using an attempt unless it says so:

1. **Declared outputs** must exist. Missing ones return `missing-outputs`.
2. **Gate:**
   - `evidence`: `PipelineGateRunner.runGate` (§4) returns per-member results.
     - `commit-first`, `member-busy` and `check-error` don't use an attempt. A check error increments `consecutiveCheckErrors`, and at 3 Quirky files `check-errors`.
     - `failed` resets `consecutiveCheckErrors` and increments `attempts`. At `effectiveAttempts` (`gate.attempts + extraAttempts`) Quirky files `attempts-exhausted`.
     - `not-applicable` members (folder, older peer): only when every applicable member passed, file one `stage-approval` listing every reason in `degradedFrom`, covering those members (SC-11, SC-10); merged with handoff approval into one decision when `handoffApproval` is also set. A failed or check-errored applicable member fails/errors the gate without filing a degraded approval.
   - `reviewer`: every member under review needs a `pass` verdict, and on git members its `headByMember` must equal the member's current `HEAD` (folder members have no `HEAD`). Quirky reads `HEAD` itself when the verdict is recorded.
   - `approval`: files `stage-approval`, merged with handoff approval into one decision when both are set (SC-8).
   - `orchestrator`: passes.
3. **Handoff approval**, if set and not merged, files `handoff-approval`.
4. **All passed:** the stage becomes `passed`, `stage-passed` is signalled, and the next stage opens. After the last stage, `status = 'completed'` and `pipeline-complete` is signalled.

**Decision outcomes.** `applySettlementInDraft` looks up `(stage.kind, optionId)` in `pipeline-decision-outcomes.ts` (§6) and applies the transition to the draft. It returns effects (open next stage, stop sessions, signal) that run after the commit.

**Reopen (`applyReopenInDraft`).** `WorkstreamDecisions.reopen` rejects reopening a stage decision before `reopenDecision` (`workstream-decision-records.ts:311`) runs if `decision.settlement?.withdrawn === true` or `decision.stage.pipelineRunId !== draft.pipelineRun?.id` (`decision_state`). Precedent retirement (`decision.retired = true`, set by `retirePrecedent` at `:266`) never blocks reopening a user- or liaison-settled decision.

- **No change** in `applyReopenInDraft` when the corrected answer equals the previous one (same `optionId` and same text).
- **Otherwise**, in the same draft:
  - A `completed` run, or one this decision `stopped`, returns to `running`.
  - Stages after the decision's stage return to `waiting`, and their unsettled decisions are withdrawn.
  - The decision's stage returns to `open` or `in-round`, then the corrected option's transition applies to it (for example, `more-rounds` raises the cap, and `stop` stops the pipeline).
  - Effects stop the rolled-back stages' live sessions and signal `stage-decision-reopened`. Code and PRs are never touched (SC-4).

**Restart reconciliation (`start()`).** For each active workstream with a `running` run, `start()` works in this order:

1. **Git cleanup**, outside any `mutate` because the callback is synchronous (`workstream-service.ts:412`):
   - If `gateRun.overlay` is set, restore the file with `git checkout HEAD -- <path>` in that member.
   - Remove every path in `gateRun.tempWorktrees` with `git worktree remove --force`, then `git worktree prune`.
2. **One `mutate`:** a stage left in `checking-gate` returns to `gateRun.priorStatus` with a `check-error` result (`interrupted-by-restart`), and `gateRun` clears.
3. **Effects derived from the record**, so replaying them is harmless:
   - If the current stage is `passed` or `skipped`, the next stage opens.
   - Live sessions bound to stages that are no longer current are stopped. A `stopped` run stops all of its sessions.
   - Each filing condition is re-checked for the current stage, and a decision is filed if one holds with no unsettled decision of that kind: attempts at `effectiveAttempts`, a cap-round `fail`, `consecutiveCheckErrors >= 3`, or relaunches exhausted.
   - `PipelineMonitor` rebuilds timers from zero for live bindings.

**Errors:** `pipeline_not_found`, `pipeline_invalid`, `pipeline_already_exists`, `pipeline_not_active`, `stage_not_found`, `stage_not_open`, `stage_gate_in_progress`, `round_cap_reached`, `round_check_required`, `relaunches_exhausted`, `verdict_from_author`, `member_commit_first`, `member_busy`, `member_gate_running`, `stage_outputs_missing`, `stage_required_skip`, `caller_not_allowed`. The record is unchanged on any error.

### 4. Gate runner and peer gate ([logic: Data flow](logic.md#data-flow), [SC-2, SC-10, SC-11](logic.md#behavior--scenarios))

CONTRACT:

```
PipelineGateRunner (main):
  runGate({workstream, stage, stageRun, members}) -> Promise<MemberGateCheckResult[]>

Peer methods (host-to-host, workstream-pipelines-peer-gate.v1):
  pipeline.runGateCheck({ workspaceKey, check: PeerGateCheckSpec }) -> MemberGateCheckResult
  pipeline.readMemberState({ workspaceKey, base? }) -> { head: string; treeFingerprint: string; diffLines: number | null }
```

**Members checked.** Coding stages check every changed member. Before Simplify, Review and Draft PR, the orchestrator merges suffixed branches (`-2`, `-3`), so only the shared-branch member of each repo is checked.

**Per-member cycle (local, and the same on a peer host for its own members).** The cycle is ordered. Any precondition failure returns at once without running.

1. **Lease:** take `MemberGateLease(workspaceKey)`, or return `member-busy` if it's held.
2. **Persist intent:** in the `mutate` that sets `checking-gate`, record `gateRun = { startedAt, priorStatus, tempWorktrees, overlay: null }` with temp paths chosen up front. On a peer host, which has no workstream record, the intent goes to `<userData>/workstream-pipelines/peer-gate-runs/<sha256(workspaceKey)>.json`. The peer's own startup applies the same git cleanup from it.
3. **Snapshot:** record `HEAD`, the porcelain output, and the turn-start count from `WorkstreamAuthorship.turnsStartedIn(workspaceKey)`. This comes before the idle test, so a turn starting between the two is caught at verify.
4. **Idle:** the member is busy in either of two cases, and busy returns `member-busy`:
   - Any `readAgentRows` row (moved to `workstream-agent-rows.ts`) in the member's workspace has phase `working` or `needs-you`. This covers terminal agents.
   - Any structured session in the member projects `'working'` or `'attention'` through `projectStructuredAgentSessionStatus` (`src/shared/structured-agent-session-projection.ts:297`) over its journal rows. The rollup phase alone isn't enough, because `rollupPhaseOfAgentStatus` reads a stale status as `idle` (`src/main/fork-workstreams/workstream-rollup-port.ts:44`), and a permission prompt can wait longer than that.
5. **Clean** (git members): `git status --porcelain=v1 --untracked-files=all`, ignoring `checkWrittenPaths` entries whose sha still matches. Dirty returns `commit-first`. Folder members skip this step. A peer receives the member's `checkWrittenPaths` in the spec.
6. **Run** the check (below).
7. **Verify:** the result becomes `check-error` (`member-changed`) if any of these holds:
   - `HEAD` moved.
   - The turn-start count grew.
   - The idle test now fails, re-read from agent rows and structured status. This covers terminal agents and your own edits through their status.

   Quirky can't tell the check's own writes from anyone else's, so file changes are treated as the check's only when none of these fired. A user edit with no agent running is the one case this can't see. The restore patch in step 8 is what makes that recoverable.

8. **Restore:** this runs only when verify passed.
   - Quirky first saves `git diff -- <paths>` to `<userData>/workstream-pipelines/<workstreamId>/gate-restores/<ulid>.patch`.
   - It then restores the tracked files the check modified with `git checkout -- <paths>`.
   - New untracked paths go into `checkWrittenPaths[memberKey]` with their sha. A peer returns them as `newCheckWrittenPaths`.
   - When verify failed, nothing is restored or recorded, and the member is left as found.
9. **Release** the lease, clear `gateRun` or delete the peer intent file.

Attribution needs no exclusion window, because no turn spans the run and a later turn's before-snapshot already contains the check's files.

**Built-in checks:**

- **`test-fails-now`** runs the test declared through `stageHandoff` (`declaredTest`) in the member worktree. It passes when `classifyTestRunnerOutcome` returns `test-failed`. On pass, `pipeline-locked-tests.ts` stores the test file's contents at `<userData>/workstream-pipelines/<workstreamId>/<pipelineRunId>/<stageId>.locked-test`, and `stageRun.lockedTest` records `{ memberKey, hostId, command, testFilePath, commitOid, contentsSha256 }`. Files over 256 KB are a check error (`test-too-large`). Every later read verifies the sha, and a mismatch is a check error (`locked-test-corrupt`).
- **`fails-at-base-passes-now`** uses Reproduce's `lockedTest`, or Fix's own `declaredTest` when Reproduce was skipped (on a remote member with Reproduce skipped, `PeerGateCheckSpec.locked` is omitted and the peer reads `testFilePath` from its own latest commit).
  1. **Base half:** `git worktree add --detach <tmp> <startingCommit>` under `os.tmpdir()/quirky-pipeline-gates/<workstreamId>/`. Then link the member's ignored dependency directories into `<tmp>` at the same relative paths: those named `node_modules`, `.venv` or `venv` at any depth, found with `git ls-files --others --ignored --exclude-standard --directory`. Build outputs (`dist`, `build`, `target`, `.turbo`, `.next`) are never linked. Write the locked contents at `testFilePath`, run, and remove `<tmp>` in `finally`. The result must be `test-failed`.
  2. **Latest half:** runs in the member worktree. If the committed test file's sha differs from `contentsSha256`, Quirky sets `gateRun.overlay = { memberKey, path }` (persisted first), writes the locked contents, runs, restores with `git checkout HEAD -- <path>` in `finally`, and sets `reproTestModifiedByFix`. The diff goes to Review as an input. The result must be `passed`.
- **`tests-pass`** and **`shell`** run the stage's `command` and pass on exit 0.
- **`draft-pr-open`** calls `runtime.getHostedReviewForBranch({ repoSelector, branch, force: true })` (`runtime-hosted-review-commands.ts:103`; GitHub and GitLab via `src/main/source-control/hosted-review.ts:24`). It passes when an open draft exists. Remote members run it through `pipeline.runGateCheck`, and folder members return `not-applicable` (SC-11).

**Classifying test output (`classifyTestRunnerOutcome`).** These rules are ordered, and the first match wins:

1. A timeout, a spawn failure, or exit `126`/`127` is `check-error`.
2. Exit `0` is `passed`.
3. If the stage sets `failedTestPattern` and the output matches, it's `test-failed`.
4. If `parseFailedTestCount(output) > 0`, it's `test-failed`. Only test-level counts count, so "Test Files 1 failed" from a vitest import error and "Test Suites: 1 failed" from jest don't.
5. Anything else is `check-error`.

REGEX (test-level failure counts recognized by `parseFailedTestCount`, applied to the last 200 lines after ANSI stripping with the same `plainText` step `test-result-derivation.ts:35` uses):

```
vitest/jest:  ^\s*Tests:?\s+(?:.*?\b)?(\d+)\s+failed\b
mocha:        ^\s*(\d+)\s+failing\b
pytest:       ^=+ .*?\b(\d+)\s+failed\b.* =+$
go test:      ^\s*--- FAIL: \S+            (count of matching lines)
cargo:        ^test result: FAILED\. \d+ passed; (\d+) failed
rspec:        ^\d+ examples?, (\d+) failures?
pytest -q:    ^(\d+) failed\b.* in [\d.]+s
bun test:     ^\s*(\d+) fail\b
node:test:    ^# fail (\d+)
```

**Peer gate.**

- **Building the spec:** the owning host builds `PeerGateCheckSpec` from the run's snapshotted definition and the stage's `declaredTest` or `lockedTest`, with sha-verified contents attached. `stageAdvance` takes no command parameter, so nothing passed with the request can run.
- **Peer side:** the peer applies the caller rule in §3, validates that `workspaceKey` is an active workspace on that host, then runs the per-member cycle.
- **Capabilities:** if the peer lacks `workstream-pipelines-peer-gate.v1`, the member returns `not-applicable` (`remote-host-unsupported`) and degrades to approval (SC-10). Members on such a host also skip file-change no-progress checks and `diff-lines-lt`.
- **Timeouts:** `callPeer` runs with `timeoutMs = 2 × timeoutSeconds × 1000 + 60_000`, overriding the 15-second default (`workstream-host-reads.ts:16`). A timeout or disconnect is `check-error` (`peer-unreachable`).

### 5. Authorship and reviewers ([logic: Data flow](logic.md#data-flow), [SC-3, SC-5](logic.md#behavior--scenarios))

CONTRACT:

```
StructuredAgentSessionTurnObserverDeps += {
  turnListener?: {
    turnStarted(sessionId, turnId, directory): void
    turnAttributed(sessionId, turnId, directory, files: TurnChangesFile[], editedOutside: string[]): void   // attributeTurnChanges at :329; editedOutside extracted before :282 and :291 early returns
    turnUnattributed(sessionId, turnId, directory, reason: 'snapshot-failed' | 'shell-writes-in-folder' | 'no-start-snapshot' | 'evicted'): void
  }
}

WorkstreamAuthorship (main, owning host):
  turnsStartedIn(workspaceKey) -> number
  isAuthor(workstream, sessionId) -> boolean
  authorFamilies(workstream, memberKeys) -> ModelFamily[]
```

- **Where authorship lives:** `Workstream.authorship[memberKey]`, on the workstream rather than the run, so it survives switches and covers workers started outside stage launches.
- **Native chats:** `turnAttributed` with any file under a member (ignoring `workstream.home.folderPath`) adds the session.
- **Fail-safe authors:** a session counts as an author of its member when:
  - `turnUnattributed` fires for it: a snapshot failure (`:269`, `:287`, `:299`), a plain-folder turn with `writesBeyondEditTools`, a turn end with no recorded start (after a restart), or eviction past `MAX_OBSERVED_SESSIONS` with turns pending
  - it was launched with member paths in `additionalDirectories` and either an `editedOutside` path falls in a member (reported even when `directory` itself had no changes, before the `:282` plain-folder and `:291` unchanged-tree early returns), or that member's tree fingerprint changed between its `turnStarted` and turn end
  - it's a terminal worker in the workstream's roster, local or remote, and isn't bound as a local native `check`
  - it started before `authorshipTrackedSince`
- **Check sessions:** a `check` session that becomes an author is marked `taintedAsAuthor`, and its verdicts are refused with `verdict_from_author`.

### 6. Stage decisions ([logic: Data flow](logic.md#data-flow), [SC-4, SC-7, SC-8, SC-12, SC-16](logic.md#behavior--scenarios))

CONTRACT:

```
WorkstreamDecisions += {
  fileForPipeline(workstreamId, params: WorkstreamDecisionRequestParams & {
    stage: StageDecisionMeta; skipBatchWindow?: boolean; workerSessionId?: string
  }) -> Promise<WorkstreamDecisionResult>
  // no assertRole; source.kind = 'pipeline'; requestId = 'pipeline:' + ulid
}
```

- **Filing:** `file()` asserts the orchestrator role (`workstream-decisions.ts:128`). Pipeline decisions go through `fileForPipeline`, which shares routing and batching but skips the role check. Only main-process code calls it, and no RPC exposes it.
- **Replays:** `findReplayedRequest` matches only when a worker session id is set (`workstream-decision-records.ts:197`), so `fileForPipeline` does its own check inside the commit. If an unsettled decision with the same `(pipelineRunId, stageId, kind, round, sessionId)` exists, it returns that decision. A settled one doesn't block a new filing, because its outcome already moved the condition (for example, `extraAttempts`).
- **Floor (`stageDecisionFloor`):** on a `required` stage, every kind except `handoff-approval`, `unanswered-question` and a non-degraded `stage-approval` is filed with `floor: 'required-stage'`. `settleByLiaison` already refuses any floored decision (`workstream-decision-records.ts:283`).
- **Outcome table** (`pipeline-decision-outcomes.ts`). Two options mean the same thing on every kind:
  - `skip` marks the stage `skipped` by the settler (`'liaison'` or `'user'`) and opens the next stage.
  - `stop` sets `status: 'stopped'`, stops the run's sessions, withdraws its other decisions, and signals `pipeline-stopped`.

  | Kind                   | Options and transition                                                                                                                       |
  | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
  | `stage-approval`       | `approve`: the gate (or the degraded members it covers) passes. `send-back`: the stage returns to `open` and the orchestrator gets your text |
  | `handoff-approval`     | `approve`: the stage passes. `send-back`: the stage returns to `open`                                                                        |
  | `round-cap`            | `more-rounds`: `extraRounds += 1`. `accept`: the stage passes with `passedBy: 'accepted'`. `stop`                                            |
  | `attempts-exhausted`   | `keep-trying`: `extraAttempts += gate.attempts`. `skip`. `stop`                                                                              |
  | `check-errors`         | `retry`: `consecutiveCheckErrors = 0`. `skip`. `stop`                                                                                        |
  | `relaunches-exhausted` | `allow-more`: `extraRelaunches += limits.relaunches`. `skip`. `stop`                                                                         |
  | `stage-skip`           | `skip`: `skipped` by the settler. `keep`: no change; the orchestrator is told                                                                |
  | `cast-fallback`        | `allow:<agent>` or `relax`: stores a `CastOverride` for the role, consumed by the next launch. `stop`                                        |
  | `missing-skill`        | `retry`: no change. `prompt-only`: `allowPromptOnly = true`. `stop`                                                                          |
  | `stuck-hard-limit`     | `continue`: that session's timers reset. `relaunch`: stop the session and tell the orchestrator, which relaunches (counted). `skip`. `stop`  |
  | `unanswered-question`  | The worker's own options. The answer goes to the worker through the existing worker-escalation path, with no stage transition                |

- **One transaction:** `settle` (`:191`), `settleFromUser` (`:505`) and `reopen` (`:296`) call the stage hooks inside their existing `mutate` callback when `decision.stage` is set. Effects run after `mutate` resolves.
- **Withdrawal:** switching, rolling back and stopping withdraw stage decisions with `withdrawDecisionsInDraft` in the same draft. That's the in-draft half of `settleAsWithdrawn`, settling them as liaison-withdrawn with `settlement.withdrawn = true` and `retired = true`. The asks and notices it returns are retired after commit. `DecisionAsks.withdraw` alone would leave the decision open, so it's never used for this.
- **Unanswered question (SC-16):** `PipelineMonitor` files with `skipBatchWindow: true` and `workerSessionId`. `WorkerDecisionWithdrawals.watch` then withdraws the decision when the worker resolves its own prompt.

### 7. Signals, liaison filtering and the stuck-session monitor ([logic: Data flow](logic.md#data-flow), [SC-16..SC-19](logic.md#changing-pipelines-casting-stuck-sessions-compatibility))

CONTRACT:

```
PipelineSignalKind =
  | 'pipeline-applied' | 'pipeline-switched' | 'pipeline-complete' | 'pipeline-stopped'
  | 'stage-opened' | 'stage-skipped' | 'stage-passed'
  | 'stage-session-launched' | 'stage-session-launch-failed'
  | 'stage-round-finished' | 'stage-rounds-ended'
  | 'stage-gate-passed' | 'stage-gate-failed'
  | 'stage-decision-settled' | 'stage-decision-reopened'
  | 'stage-session-idle' | 'stage-session-no-progress'
  | 'stage-session-over-budget' | 'stage-session-ended-early'
  | 'stage-question-unanswered' | 'stage-orchestrator-unresponsive'
  | 'stage-rewake'

hostInitiatedSessionMutations(context) -> {
  cancelTurn(sessionId, turnId) -> Promise<AgentSessionMutationResult<AgentSessionCancelResult>>
  sendTurn(sessionId, text) -> Promise<AgentSessionMutationResult<...>>
}
// caller { callerKey: 'host:workstream-pipelines' }; envelope { sessionId, clientOperationId: 'pipeline:<purpose>:<turnId|ulid>',
// expectedRuntimeFence: the host's current fence, payloadFingerprint: the host's own fingerprint of params }
```

- **Dedupe subjects** (`WorkstreamSupervisor.signal`, keyed `runId|kind|subject` at `:141`):
  - `pipeline-*` signals use `pipelineRun.id`.
  - `stage-decision-*` signals use the decision id.
  - Session signals use `stageId:round:sessionId`.
  - Other stage signals use `stageId:round`.

  `stage-rewake` is never deduped. A restart loses the in-memory dedupe map, which can cost one duplicate wake per key.

- **Liaison:** only `pipeline-applied`, `pipeline-switched`, `pipeline-complete`, `pipeline-stopped`, `stage-passed`, `stage-skipped` and `stage-orchestrator-unresponsive`, plus the normal decision flow. Everything else targets only the orchestrator.
- **Timers (`PipelineMonitor`):** these are the emission rules:
  - Soft limit: `stage-session-over-budget`, once per session.
  - Idle: the session is marked working with no journal or hook activity for `idleMinutes`, or its turn ended while the stage stays open, giving `stage-session-idle`.
  - Unanswered prompt: an open question or permission prompt from `onWorkerNeedsInput` that's still open after 5 minutes. It's signalled `stage-question-unanswered`, then filed as `unanswered-question`.
  - Ticks every `TERMINAL_WAIT_POLL_MS` (15 s, `workstream-supervisor.ts:60`). It tracks each live binding's working time, last activity, last file change and `waitingOnUser`.
  - A session's timers pause while it's interactive or has an open escalated decision. Other sessions keep ticking.
  - File-change no-progress applies only to `work` and `fix` sessions. Local members use the member tree fingerprint, and remote ones use `pipeline.readMemberState` (skipped on older peers).
  - Three identical consecutive failing commands in one turn, found with `shellCommandOf` and `deriveTestResult` (`src/main/native-chat/agent-session-timeline/test-result-derivation.ts:89,131`), emit `stage-session-no-progress`.
  - At the hard limit, native chats get `hostInitiatedSessionMutations.cancelTurn`, and terminal workers get the existing stop-turn signal. Then Quirky files `stuck-hard-limit`.
- **Orchestrator not reacting (SC-19):**
  - The oldest unacknowledged stage signal comes from the unread `workstream_signal` messages in the `run:` mailbox, so it survives restarts.
  - After 10 minutes with the orchestrator not mid-turn, Quirky calls `fenceUnacknowledgedMailboxDeliveries('run:' + runId)` (`src/main/runtime/orchestration/db/messages/role-mailbox-delivery.ts:187`). That clears the outstanding delivery that holds the pointer back (`src/main/runtime/orchestration/mailbox-pointer-eligibility.ts:68`). Quirky then enqueues `stage-rewake` so the unread batch is delivered again. `pipelineRun.rewakeSentAt` records it, so the re-wake happens once even across restarts. It clears when the orchestrator acknowledges.
  - Run rebinding already fences `run:` mailboxes (`runs/run-binding.ts:167`, `runs/run-lookup.ts:181`). A late ack of a fenced delivery fails with `consumer_fenced` (`role-mailbox-delivery.ts:137-144`), and its messages stay unread and arrive in the next batch.
  - After another 10 minutes, Quirky sets `orchestratorUnresponsiveSince`, notifies you, signals the liaison, and shows _waiting on the orchestrator_. That clears when the orchestrator acknowledges a delivery or calls any `workstream.*` method.

### 8. RPC surface and CLI ([logic: Scope & non-goals](logic.md#scope--non-goals))

CONTRACT (`src/shared/fork-workstreams/workstream-rpc-contract.ts`, gated on `workstream-pipelines.v1`):

```
pipeline.list({}) -> { pipelines: PipelineLibraryEntry[] }
pipeline.get({ id }) -> { pipeline }
pipeline.saveYaml({ id, rawYaml }) -> { pipeline }
pipeline.saveDefinition({ id, definition }) -> { pipeline }
pipeline.create({ id, name, starter }) -> { pipeline }

workstream.pipelineApply({ id, pipelineId, startStageId? }) -> { workstream }
workstream.pipelineSwitch({ id, pipelineId, startStageId }) -> { workstream }
workstream.stageShow({ id?, stageId? }) -> { stage: StageView }
workstream.stageLaunch({ id?, stageId?, role, memberWorkspaceKey?, memberHostId?, brief, relaunch? }) -> StageLaunchResult
workstream.stageAdvance({ id?, stageId? }) -> StageAdvanceResult
workstream.stageSkipRequest({ id?, stageId?, reason }) -> { workstream; decision?: Decision }
workstream.stageVerdict({ id?, stageId?, verdict, summary, findingKeys, relayedFrom? }) -> { workstream }   // findingKeys non-empty on 'fail'; relayedFrom: orchestrator only
workstream.stageHandoff({ id?, stageId?, note, outputs?, testCommand?, testFile? }) -> { workstream }
```

- No `workstream.stage*` or `workstream.pipeline*` method names an external target worktree, so none parks on `workstreamBoundaryFor` (`src/main/runtime/rpc/workstream-boundary-gate.ts:83`).
- `testCommand` and `testFile` set `stageRun.declaredTest`. Only the stage's own gate runs them, and Reproduce's gate locks them.

COMMAND (`src/cli/fork-workstreams/specs.ts`):

```
quirky workstream stage show [<stageId>] [--json]
quirky workstream stage launch --role work|check|fix [--stage <stageId>] [--member <workspaceKey>] [--host <hostId>] [--relaunch] --brief <text>
quirky workstream stage advance [<stageId>] [--json]
quirky workstream stage skip --reason <text> [<stageId>]
quirky workstream stage verdict --pass|--fail --summary <text> [--finding-key <k>]... [--relayed-from <sessionId>] [<stageId>]
quirky workstream stage handoff --note <text> [--output <key>=<path>]... [--test-command <cmd>] [--test-file <path>] [<stageId>]
```

### 9. Renderer and mobile ([logic: Screens](logic.md#screens))

- **New workstream:** a Pipeline `Select` defaulted via `inferPipelineIssueKind`. Invalid pipelines are disabled with the error in a tooltip, and None is always allowed. Below it, a stage preview row of outline `Badge`s joined by `→`.
- **Dashboard:**
  - The status strip adds the stage and round or gate.
  - `PipelineCard` sits above `DecisionsCard`, and `ProgressCard` stays for todos.
  - The card shows stage pills, the current stage, a gate badge, the cast line and a handoff link. Interactive stages get Open session and Ask to advance buttons.
  - Stuck and waiting-on-orchestrator banners use the gate-failed treatment.
  - The menu offers Change pipeline… and Skip stage….
- **Stage sheet:** a `Sheet` (`ui/sheet.tsx`) laid out like `DecisionDetailSheet`, opened by `workstreamDashboardSheet.kind === 'stage'`.
- **Change pipeline:** a modal with Pipeline and Start-at `Select`s, the skipped-stages note, and a warning naming how many sessions stop and decisions are withdrawn.
- **Settings › Pipelines:**
  - `PipelineCanvas` has a minimum height of 760px, pan and zoom, graphite tokens, single-agent vs check/fix nodes, gate diamonds, Yes/No edges, skip arcs and red error outlines. There's no list view.
  - `StageEditorPopover` has the 7 tabs, with the Gate tab including `failedTestPattern`.
  - The Monaco YAML view.
- **Mobile:** the stage and gate in the status strip, stage decisions through the existing `DecisionCard`, and a Handoff note button opening `StageHandoffSheet`.

## Data models

([logic: Conceptual model](logic.md#conceptual-model), [Glossary](logic.md#glossary))

SCHEMA (`src/shared/fork-workstreams/workstream-pipeline-types.ts`; record additions in `workstream-types.ts`, `workstream-decision-types.ts`, `global-settings-types.ts`):

```
Workstream += {
  anchorRepoId?: string | null                          // default null
  pipelineRun?: PipelineRun | null                      // default null; schemaVersion stays 1
  authorship?: Record<string, AuthorRecord[]>           // memberKey -> authors; default {}
  authorshipTrackedSince?: ISO string | null            // set at create, or on first load by this build
}
TrackerRef += { issueKind?: IssueKind }
ActivityEntry += { pipelineKind?: PipelineActivityKind }
Decision += { stage?: StageDecisionMeta | null }
DecisionSettlement += { withdrawn?: boolean }           // default false; true only for withdrawn decisions
DecisionFloor = 'scope-change' | 'irreversible' | 'required-stage'
DecisionSourceKind = 'orchestrator' | 'worker-escalation' | 'pipeline'
GlobalSettings += { pipelineTierOverrides?: { cheap?: TierCandidate[]; strong?: TierCandidate[] } }

PipelineDefinition { id; name; description; defaultFor: IssueKind[]; stages: PipelineStage[] }
PipelineStage {
  id; name; skill: string | null; prompt: string | null
  interactive: boolean; cast: StageCast | null; continueSession: boolean
  gate: StageGate; rounds: StageRounds | null
  inputs: { stageId: string; output: string }[]; outputs: { key: string; path: string }[]
  handoffTemplate: string | null; handoffApproval: boolean
  skipConditions: StageSkipCondition[]; required: boolean; limits: StageLimits
}
StageCast { primary: CastSelector; fallbacks: CastSelector[] }
CastSelector = { kind: 'agent'; agent: TuiAgent; model?: string; effort?: string }
             | { kind: 'rule'; rule: 'different-family' | 'cheap-tier' | 'strong-tier' | 'any' }
StageGate =
  | { kind: 'evidence'; check: 'test-fails-now' | 'fails-at-base-passes-now' | 'tests-pass' | 'draft-pr-open' | 'shell'
      command?: string; timeoutSeconds: number /* default 600 */; attempts: number /* default 3 */; failedTestPattern?: string }
  | { kind: 'approval' } | { kind: 'reviewer' } | { kind: 'orchestrator' }
StageRounds {
  mode: 'check-then-fix' | 'single-agent'; max: number /* 3 */; stopOnNoProgress: boolean /* true */
  check?: RoundSide; fix?: RoundSide & { continueSession?: boolean }; agent?: RoundSide
}
RoundSide { cast: StageCast | null; skill: string | null; prompt: string | null }
StageSkipCondition = { kind: 'diff-lines-lt'; lines: number } | { kind: 'changed-files-match'; glob: string }
                   | { kind: 'workspace-kind'; value: 'folder' } | { kind: 'shell'; command: string }
StageLimits { softMinutes: 30; hardMinutes: 60; idleMinutes: 10; noProgressMinutes: 20; relaunches: 2 }

PipelineRun {
  id: string                                            // 'prun_' + ulid
  pipelineId: string; definition: PipelineDefinition
  status: openEnum('running', 'completed', 'stopped'; fallback 'running')
  currentStageId: string | null
  stages: Record<string, StageRunState>
  orchestratorUnresponsiveSince: ISO string | null; rewakeSentAt: ISO string | null
  appliedAt: ISO string; updatedAt: ISO string
}
StageRunState {
  stageId: string
  status: openEnum('waiting', 'open', 'in-round', 'checking-gate', 'waiting-on-you', 'passed', 'skipped'; fallback 'open')
  round: number; attempts: number; relaunches: number; consecutiveCheckErrors: number
  extraRounds: number; extraAttempts: number; extraRelaunches: number
  castOverrides: Partial<Record<'work' | 'check' | 'fix', CastOverride>>; allowPromptOnly: boolean
  startingCommitByMember: Record<string, string>
  sessions: StageSessionBinding[]
  rounds: StageRoundRecord[]
  verdicts: StageVerdict[]
  gateResults: MemberGateCheckResult[]
  gateRun: GateRunIntent | null
  checkWrittenPaths: Record<string, { path: string; sha256: string }[]>
  declaredTest: { memberKey: string; command: string; testFilePath: string } | null
  lockedTest: LockedTest | null; reproTestModifiedByFix: boolean
  outputs: Record<string, string>; handoffNote: string | null
  passedBy: openEnum('gate', 'approved', 'accepted'; fallback 'gate') | null
  skippedBy: openEnum('condition', 'liaison', 'user'; fallback 'user') | null; skipReason: string | null
  openedAt: ISO string | null; finishedAt: ISO string | null
}
StageSessionBinding {
  sessionId; role: openEnum('work', 'check', 'fix'; fallback 'work')
  memberKey: string | null; hostId: string; surface: 'chat' | 'terminal'
  agent: string; model: string | null; family: ModelFamily | null; castReason: string
  round: number | null; relaunchOf: string | null; taintedAsAuthor: boolean
  startedAt: ISO string; endedAt: ISO string | null
}
StageRoundRecord { round: number; startedAt: ISO string; treeFingerprintByMember: Record<string, string>; findingsSignature: string | null; sessionIds: string[] }
StageVerdict { bySessionId: string; relayedBy: 'orchestrator' | null; memberKey: string; round: number; status: 'pass' | 'fail'; summary: string; findingKeys: string[]; headByMember: Record<string, string>; at: ISO string }
GateRunIntent { startedAt: ISO string; priorStatus: StageRunState['status']; tempWorktrees: { memberKey: string; path: string }[]; overlay: { memberKey: string; path: string } | null }
LockedTest { memberKey: string; hostId: string; command: string; testFilePath: string; commitOid: string; contentsSha256: string }
CastOverride { selector: CastSelector | { kind: 'relax' }; decisionId: string }
StageDecisionMeta {
  kind: openEnum('stage-approval', 'handoff-approval', 'round-cap', 'attempts-exhausted', 'check-errors', 'relaunches-exhausted',
                 'stage-skip', 'cast-fallback', 'missing-skill', 'stuck-hard-limit', 'unanswered-question'; fallback 'stage-approval')
  pipelineRunId: string; stageId: string; round: number | null; sessionId: string | null; skill: string | null
  degradedFrom: ('folder' | 'remote-host-unsupported' | 'remote-check')[]
  memberKeys: string[]
}

TierCandidate { agent: TuiAgent; model?: string; effort?: string }
AuthorRecord { sessionId: string; agent: string; model: string | null; family: ModelFamily | null; attributed: boolean; recordedAt: ISO string }
MemberGateCheckResult {
  memberKey: string; hostId: string
  status: 'passed' | 'failed' | 'check-error' | 'commit-first' | 'member-busy' | 'not-applicable'
  reason?: 'member-changed' | 'interrupted-by-restart' | 'peer-unreachable' | 'test-too-large' | 'locked-test-corrupt' | 'folder-workspace' | 'remote-host-unsupported'
  summary: string; outputTail: string | null; reproTestModifiedByFix?: boolean
  lockedContents?: { utf8: string; sha256: string }    // peer result for a passing test-fails-now only
  newCheckWrittenPaths?: { path: string; sha256: string }[]   // peer result
}
PeerGateCheckSpec {
  check: 'test-fails-now' | 'fails-at-base-passes-now' | 'tests-pass' | 'shell' | 'draft-pr-open'
  command?: string; testFilePath?: string; timeoutSeconds: number; failedTestPattern?: string
  startingCommit?: string; branch?: string; locked?: { contentsUtf8: string; contentsSha256: string } // omitted on remote Fix when Reproduce was skipped (peer reads testFilePath at HEAD)
  checkWrittenPaths: { path: string; sha256: string }[]
}
PipelineValidationIssue { stageId?: string; tab?: 'instructions' | 'gate' | 'rounds' | 'io' | 'handoff' | 'skip' | 'limits' | 'meta'; field?: string; code: string; message: string }
PipelineLibraryEntry { id: string; filePath: string; rawYaml: string; valid: boolean; definition: PipelineDefinition | null; issues: PipelineValidationIssue[]; updatedAt: ISO string }
StageView { pipelineId: string; pipelineName: string; stage: PipelineStage; state: StageRunState; previousHandoff: string | null; resolvedInputs: Record<string, string | null> }
```

## DO-NOT-CHANGE fences

([logic: Scope & non-goals](logic.md#scope--non-goals), [Key decisions](logic.md#key-decisions--rationale))

- **`MESSAGE_TYPES` and the orchestration SQLite schema** (`src/main/runtime/orchestration/types.ts:3`, `db/contract-constants.ts`): a new message type needs a migration, skew probes and a federation bump. All pipeline wakes travel as `workstream_signal`.
- **`RUNTIME_PROTOCOL_VERSION`** (`src/shared/protocol-version.ts`): mixed-version hosts rely on additive capability strings.
- **`Workstream.schemaVersion: 1`** (`src/shared/fork-workstreams/workstream-types.ts:122`): bumping it quarantines records on older builds.
- **Remote worker terminal mode** (`workers.ts:92-94`, `agent-launch-mode.ts:89`): remote native-chat federation is a separate subsystem.
- **Heimdall and Loops** (`src/main/fork-heimdall*`, `src/main/fork-loops/loop-driver.ts`): running pipelines through them is a non-goal. Only `globToRegExp` is exported.
- **Liaison floor enforcement** (`workstream-decision-rules.ts:5` `precedentAllows`, `workstream-decision-records.ts:283`): keep one enforcement point. Pipelines only add a floor value.
- **`parseTestCounts`** (`test-result-derivation.ts:47`): the timeline's test cards depend on its file-and-test mixed counting. Gate classification uses its own parser.
- **Boundary gating and approval categories** (`workstream-boundary-gate.ts:54`, `src/shared/public-rpc/public-method-spec.ts:6`, `global-settings-types.ts:549`): pipelines add no `ApprovalCategory` and don't weaken non-member write gating.

## Always / Ask / Never

**Always**

- Gate every new RPC, UI surface and mobile addition on `workstream-pipelines.v1`, and peer methods on `workstream-pipelines-peer-gate.v1`.
- Keep `pipelineRun` transitions and the linked decision settlement, reopen or withdrawal in one `WorkstreamService.mutate` call.
- Persist `gateRun` before creating a temp worktree or overlaying a file, so `start()` can clean up.
- Derive post-commit effects from the record so they're safe to replay.
- Require user transport for user-only methods, and a verified non-null session for agent-only methods.
- Project pipeline activity kinds to `milestone` before returning them over RPC.
- Use `openEnum` and `z.looseObject` on new schemas, and register every error code in both `WORKSTREAM_ERROR_CODES` and `STABLE_CODE_FOR_WORKSTREAM_ERROR`.
- Derive `<pipelinesDir>` from `dirname(workspaceDir)`.
- Route UI strings through `translate()` and follow `docs/STYLEGUIDE.md`.

**Ask** (stop and report `NEEDS_CONTEXT`)

- A repo's test fails in the base-commit worktree even with dependency directories linked, for example because of absolute-path build caches.
- An engine has no launch-time read-only mode for `check` sessions.
- The command-receipt path refuses the `host:workstream-pipelines` caller key or a host-computed envelope for `cancelTurn` or `sendTurn`.
- A host-to-host call doesn't arrive as `paired-device` with a non-mobile client kind, or it triggers an approval prompt under `admitPublicCall` on the peer.
- `getHostedReviewForBranch` can resolve a remote member's repo from the owning host. If so, `draft-pr-open` doesn't need the peer route.
- A registered native-chat engine's turns never reach `finishTurn`. Its sessions would all fall back to authors, so they could never review.

**Never**

- Let the orchestrator, a `work` or `fix` session, a tainted `check`, a remote session, or a null caller record a verdict that satisfies a reviewer gate. A relayed verdict only drives rounds.
- Restore files after a gate run whose verify step failed.
- Treat `agentSessionId: null` as the user in a pipeline method.
- Let a check error pass a must-fail gate or use an attempt.
- Let a standing rule or the liaison settle a `required-stage` decision.
- Run a command passed with an advance request, locally or on a peer.
- Link build outputs into the base-commit worktree.
- Store locked test contents in the record or the workstream folder.
- Run `pnpm typecheck` or the full test suite locally.
- Add Windows or Linux branches.

## Cross-cutting

([logic: Data flow](logic.md#data-flow), [Key decisions](logic.md#key-decisions--rationale))

- **Security:**
  - The caller rules are in §3.
  - `pipeline.runGateCheck` takes only a structured spec built by the owning host from the snapshotted definition and the declared or locked test. The peer checks `workspaceKey` and bounds the run with `timeoutSeconds`.
  - Prompts, notes and stage names in briefs and preambles go through `quoteAsData`.
- **Mixed versions:**
  - Older clients ignore the new record fields and render stage decisions with flat options (SC-20).
  - Unknown floor and source values fall back through `openEnum`.
  - Older peers degrade to approval (SC-10).
- **Restart and crash:** see Restart reconciliation in §3. Timers restart from zero, and the oldest unacknowledged signal is read back from the mailbox.
- **Remote and folder:**
  - `pipelineRun` lives on the owning host.
  - Remote stage sessions are terminal workers and count as authors, and their reviewer gates degrade to approval.
  - Folder members run shell and test gates in place, and git-only gates degrade to approval (SC-11).
- **Observability:** every stage transition, cast resolution, refused verdict, check error, stuck trigger and switch appends an `ActivityEntry` and logs `workstreamId`, `stageId` and `round` at info level.
- **Migration and rollback:** there's no migration. On rollback, the new fields sit inert under the loose schemas, and stray temp worktrees under `os.tmpdir()/quirky-pipeline-gates/` are swept by `git worktree prune`.

## Testing strategy

([logic: Behavior & scenarios](logic.md#behavior--scenarios), [Screens](logic.md#screens))

Run targeted files locally per `AGENTS.md`; PR CI runs the sweep. Follow `docs/reference/test-antipatterns.md`.

| Test file                                                                                                                                                                                         | Must cover                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/fork-workstreams/pipeline-yaml.test.ts`                                                                                                                                               | SC-15 issue pinned to stage, tab and field; duplicate default kind; comment and key order preserved; starters valid; bad `failedTestPattern`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/shared/fork-workstreams/pipeline-model-families.test.ts`                                                                                                                                     | Multi-provider harnesses; `different-family` excludes unknown candidates and an unknown author blocks every candidate; tier overrides                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/shared/fork-workstreams/pipeline-tracker-kind.test.ts`                                                                                                                                       | Quirky kinds; Jira Bug; Linear, GitHub and GitLab `bug` label; others map to `task`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/shared/fork-workstreams/pipeline-stage-rules.test.ts`, `pipeline-decision-outcomes.test.ts`                                                                                                  | Floor per kind on required vs optional stages; every outcome row; `findingsSignature`; effective caps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/main/fork-workstreams/pipeline-test-outcome.test.ts`                                                                                                                                         | Each runner format in the REGEX block; vitest import error and jest suite error are check errors; `failedTestPattern`; timeout and 127                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/shared/fork-workstreams/workstream-schema.test.ts` (extend)                                                                                                                                  | Pre-pipelines record loads with defaults; unknown floor and source fall back; activity projection (SC-20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/main/fork-workstreams/pipeline-store.test.ts`                                                                                                                                                | Isolation under `dirname(workspaceDir)`; seed once; invalid file alongside valid; watcher                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/main/fork-workstreams/workstream-pipelines.test.ts`                                                                                                                                          | SC-1, SC-3 (rounds from launches, clean pass), SC-4 (rule vs floor; reopen with a different answer rolls back, same answer is a no-op), SC-5, SC-6, SC-7, SC-8, SC-9, SC-12, SC-13 (switch withdraws decisions as settled with `withdrawn: true` and preserves only pre-`startStageId` passed stages), SC-14; caps extended by decisions; single-flight advance; restart reconciliation (git cleanup, then `mutate`; re-filing with no duplicates); remote check relayed verdict unlocks fix and degrades the gate to approval; cap and same-findings decision filed at the verdict; mixed applicable-failed + `not-applicable` member does not file degraded approval; reopen after `stop` or `completed` resumes the run; reopening a withdrawn or old-run decision is refused with `decision_state`, while a precedent-retired decision still reopens |
| `src/main/fork-workstreams/pipeline-gate-runner.test.ts`                                                                                                                                          | SC-2; lease refusal; `needs-you` row is busy; HEAD move, turn start (including one between snapshot and idle test) or a busy terminal row mid-run becomes `member-changed` with nothing restored; restore patch saved; peer intent file cleanup and `checkWrittenPaths` round-trip; tracked check writes restored and untracked ones ignored by commit-first; base checkout links dependency dirs only; locked overlay restored; sha mismatch; three check errors file a decision; SC-10 (peer, older peer, peer timeout); SC-11; draft PR on GitHub and GitLab                                                                                                                                                                                                                                                                                          |
| `src/main/fork-workstreams/workstream-authorship.test.ts`                                                                                                                                         | Attributed turn; snapshot failure; plain-folder shell writes; turn end with no start; eviction; `additionalDirectories` edits and fingerprint change; terminal worker; pre-tracking session; switch keeps authors; tainted check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/main/fork-workstreams/pipeline-monitor.test.ts`                                                                                                                                              | SC-16, SC-17 (host cancel keeps session open), SC-18, SC-19 (fence then `stage-rewake` not deduped; late ack tolerated; oldest signal read from the mailbox after restart); per-session pause; no file checks on `check`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/main/runtime/rpc/methods/fork-workstreams/pipelines.test.ts`                                                                                                                                 | The caller table, including an agent claim that fails verification being refused on user-only methods, and `local-cli` refused on peer methods; boundary gate never parks; peer methods reject an unknown workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/cli/fork-workstreams/handlers.test.ts` (extend)                                                                                                                                              | `quirky workstream stage` verbs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Renderer: `NewWorkstreamDialog.test.tsx`, `dashboard/PipelineCard.test.tsx`, `StageDetailSheet.test.tsx`, `ChangePipelineDialog.test.tsx`, `settings/pipelines/PipelinesSettingsSection.test.tsx` | Every acceptance item in `logic.md#screens`, including the unmocked ones                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/shared/protocol-version-published-capabilities.test.ts`, `src/main/runtime/mobile-rpc-allowlist.test.ts`                                                                                     | Both capabilities published; mobile methods unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Acceptance bar: every SC-1..SC-20 and every amendment has an automated test asserting it, every Screens item has a renderer test, and CDP hidden-renderer screenshots match mock v6 before the PR is marked ready.

## Non-goals

- Post-PR reactions (bot comments, CI failures, human review): next spec.
- Parallel stages, or separate pipelines per repo in one workstream.
- Remote native-chat federation.
- Repo-committed or shared pipeline libraries.
- Token or cost budgets.
- Editing pipelines on mobile.
- Deleting pipelines from the app, or a `quirky pipeline` CLI. The YAML file is edited or removed directly.
- Running pipelines through Heimdall or Loops.
