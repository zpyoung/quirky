# One-off pipeline runs: tech spec

**Status:** Implemented 2026-12-10 on PR #916 (complexity gate: crosses main, renderer, CLI and mobile). The section "As built" at the end records where the code differs from the plan below; it wins on any disagreement.

Logic spec: [logic.md](./logic.md). Engine it builds on: [workstream pipelines tech spec](../2026-12-07-workstream-pipelines/tech.md).

Paths are relative to the repo root. Line numbers are from the tree at `a5327b40e5` and drift, so find the symbol rather than trusting the number.

## Architecture

A one-off run is a `Workstream` record carrying a `oneOff` block. Everything engine-side (stage launch, gates, monitor, reconcile, decisions, supervisor) keeps using the record unchanged. The feature is four layers around it:

1. **Shared contract** (`src/shared/fork-workstreams/`): the `oneOff` field on `Workstream` and `WorkstreamSummary`, four new RPC methods, a runtime capability, a pure guard evaluator, and the diversion exemption.
2. **Main** (`src/main/fork-workstreams/`, `src/main/runtime/rpc/methods/fork-workstreams/`): a one-off create path inside `WorkstreamLifecycle`, the four RPC handlers (open to agent callers), auto-archive on pipeline completion and on worktree removal.
3. **CLI** (`src/cli/fork-workstreams/`): `quirky pipeline run|stop|runs|wait`.
4. **Clients**: desktop renderer (menu items, Run pipeline dialog, Pipeline runs dialog, row chip, dashboard header and Stop run, archive filter, list exclusion) and mobile (list exclusion, row chip).

Hiding is presentation-only. `WorkstreamService.list` keeps returning one-offs, because the supervisor, pipeline monitor and member index all read it (`src/main/fork-workstreams/supervisor-registration.ts:304,412,445`, `pipeline-registration.ts:123,192,227`). Needs You is built from decision holds, not from workstream lists (`src/main/needs-you/**`), so one-off decisions keep appearing there with the run name as their label.

## Data models

Back-links: [Conceptual model](./logic.md#conceptual-model), [SC-16](./logic.md#ending), [SC-20](./logic.md#history).

SCHEMA: `src/shared/fork-workstreams/workstream-types.ts` (types) mirrored in `workstream-schema.ts` (zod)

```
type OneOffStarter =
  | { kind: 'user' }
  | { kind: 'agent'; agentSessionId: string; label: string | null }

type OneOffOutcome = 'finished' | 'stopped' | 'worktree-removed'

type OneOffRunInfo = {
  workspaceKey: WorkspaceKey        // the single member's key, kept after the member is dropped
  hostId: string                    // the member's execution host
  workspaceLabel: string            // branch or folder name at start, for history after deletion
  goal: string                      // the trimmed goal text ('' when only an issue was given)
  startedBy: OneOffStarter
  startedAt: string                 // ISO
  outcome: OneOffOutcome | null     // null while active; set in the same commit as archivedAt
  prUrl: string | null              // captured at archive from the draft-pr gate evidence when present
}

Workstream.oneOff?: OneOffRunInfo | null      // absent/null = ordinary workstream
WorkstreamSummary.oneOff?: OneOffRunInfo | null
```

- In `workstreamSchema` (a `z.looseObject`) add `oneOff` as `.nullable().default(null)` with nested `openEnum` for `kind` and `outcome` (`openEnum` from `../zod-salvage`), matching how `pipelineRun` and `anchorRepoId` were added.
- `workstreamSummarySchema` is a strict `z.object`: add `oneOff` there and populate it in `WorkstreamService.list` (`src/main/fork-workstreams/workstream-service.ts:98`). Without it, list consumers (mobile, archive page) cannot tell one-offs apart.
- Older clients keep the field through `looseObject` and ignore it, which is the [SC-22](./logic.md#other-clients) degrade.
- Helper `isOneOffWorkstream(w: Pick<Workstream, 'oneOff'>): boolean` lives in `src/shared/fork-workstreams/one-off-run.ts` (new). Every client filter uses it.

### RPC contract

SCHEMA: `src/shared/fork-workstreams/one-off-run-contract.ts` (new), re-exported from `workstream-rpc-contract.ts`

```
workstream.oneOffPreflight
  params: { workspaceKey: WorkspaceKey; hostId?: string }
  result: {
    workspaceLabel: string
    isFolder: boolean
    activeRun: { workstreamId: string; name: string; stageName: string | null; stageIndex: number; stageCount: number } | null
    otherWorkstream: { id: string; name: string } | null     // ordinary active workstream holding the member
    dirtyFiles: string[]                                     // repo-relative paths; [] for folders
    liveAgentSessions: { label: string }[]                   // best effort; [] when unknown
    pipelines: { id: string; name: string; available: boolean; reason: OneOffPipelineBlock | null; stageCount: number; stages: { id: string; name: string }[] }[]
  }

workstream.oneOffStart
  params: { workspaceKey: WorkspaceKey; hostId?: string; pipelineId: string; goal?: string; tracker?: TrackerRef | null;
            startStageId?: string; orchestratorAgent?: string; orchestratorModel?: string | null }
  result: { workstream: Workstream; warnings: OneOffWarning[] }
  errors: 'one_off_goal_required' | 'one_off_run_active' | 'workspace_in_other_workstream'
        | 'one_off_pipeline_unavailable' | 'pipeline_not_found' | 'one_off_orchestrator_unavailable'

workstream.oneOffStop
  params: { workstreamId: string }
  result: { workstream: Workstream }
  errors: 'not_found' | 'not_one_off' | 'already_archived'

workstream.oneOffList
  params: { workspaceKey?: WorkspaceKey; hostId?: string; all?: boolean; includeActive?: boolean }
  result: { runs: WorkstreamSummary[] }    // newest first by oneOff.startedAt; only records with oneOff set

type OneOffPipelineBlock = 'needs-git' | 'invalid'
type OneOffWarning = { kind: 'dirty-files'; count: number } | { kind: 'live-agent'; label: string }
```

- Error codes are thrown the way existing workstream methods throw (`workspace_in_other_workstream` already exists in `workstream-record-book.ts:133-155`; reuse it).
- Error messages carry the user-facing reason text from the logic spec (SC-7, SC-9, SC-10, SC-12) so the CLI can print them verbatim.
- CONFIG: runtime capability `WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY = 'workstream-one-off-runs.v1'` in `src/shared/fork-workstreams/one-off-run.ts`, advertised in `src/shared/protocol-version.ts:~215` beside `workstream-pipelines.v1`. List the four methods in a new `WORKSTREAM_ONE_OFF_RPC_METHODS` array in `workstream-rpc-contract.ts` (not in `WORKSTREAM_RPC_METHODS`, whose equality test in `workstreams.test.ts:180-190` covers `WORKSTREAM_METHODS` only). Clients check the capability before calling. Do not add them to the mobile routes (`src/main/runtime/runtime-rpc/runtime-rpc-mobile-method-routing.ts:208-215`): default deny keeps them off the phone (SC-21). The `workstream.` prefix classifies them in `method-classification.ts` automatically; add no entry.
- Regenerate `src/shared/rpc-contract/rpc-params-catalog.generated.ts`. COMMAND: `pnpm generate:rpc-params-catalog` (a code generator, not a check, so it may run locally).

### Pipeline availability

Back-link: [SC-10](./logic.md#guards), [SC-12](./logic.md#guards).

CONTRACT: `src/shared/fork-workstreams/one-off-run.ts`

```
pipelineNeedsGit(def: PipelineDefinition): boolean
oneOffPipelineBlock(entry: PipelineLibraryEntry, isFolder: boolean): OneOffPipelineBlock | null
```

- `needs-git` when any stage gate is an evidence gate of kind `fails-at-base-passes-now` or `draft-pr-open` (kinds in `src/shared/fork-workstreams/workstream-pipeline-types.ts`).
- `invalid` when the library entry failed validation (the existing `PipelineStore` list result carries validity).
- Reason text: "needs git (base-commit check)", "needs git (draft PR gate)", "Fix this pipeline in Settings › Pipelines".

## Main process

Back-links: [Data flow](./logic.md#data-flow), [SC-1](./logic.md#starting-from-the-menu), [SC-5](./logic.md#starting-from-the-cli), [Guards](./logic.md#guards).

### Create path

CONTRACT: `src/main/fork-workstreams/workstream-lifecycle.ts`

```
createOneOff(input: OneOffCreateInput): Promise<Workstream>
type OneOffCreateInput = {
  workspaceKey: WorkspaceKey; hostId: string; workspaceLabel: string
  pipelineId: string; goal: string; tracker: TrackerRef | null
  startStageId: string | null; orchestratorAgent: string; orchestratorModel: string | null
  startedBy: OneOffStarter
}
```

- Runs inside `book.serialize('create', …)` like `create` (`:56`). That key serializes every create, so the active-run check (no active record with `oneOff.workspaceKey === workspaceKey` and the same `hostId`, `one_off_run_active`) is race-free without another lock. **Do not take `claimWorkspace` in `createOneOff`:** `serialize` is not re-entrant, and `members.attach` (`workstream-members.ts:62-82`) takes `serialize(id)` then `claimWorkspace(target)` itself, where `assertNotInOtherWorkstream` throws `workspace_in_other_workstream` race-free. Also check `findOtherHolder` before insert to fail fast without a rollback.
- Differences from `createLocked` (`:60`), in this order:
  1. name = `<workspaceLabel> · <pipeline name>`
  2. brief: `seedWorkstreamDocs` with `details.description = goal` plus the tracker details when a tracker is given (`src/main/fork-workstreams/workstream-folder.ts:102`)
  3. record gets `oneOff` (outcome null) and `settings.liaisonEnabled: false`
  4. attach the single member as `ownership: 'attached'` **before** the pipeline apply, because stage launch resolves members (`pipeline-member-selection.ts:121`)
  5. `onPipelineApplyOnCreate(id, pipelineId, startStageId)`; extend the hook to accept a start stage (`pipeline-apply-ops.ts:44` already supports one through `pipelineApply`)
  6. launch the orchestrator; skip `liaison.launch`
- On any failure after insert, roll back with the existing `rollbackCreatedWorkstream`.
- **No extra worktrees.** A one-off's orchestrator may start workers only in its single member. Refuse worker starts that would create a worktree (`local-worker-start.ts:~117-125`, `federated-worker-start.ts:~130`, via `registerOwnedMember` in `worker-worktree-creation.ts:33`) or target any other workspace, when the record `isOneOffWorkstream`; the refusal reason tells the orchestrator to work in the member. Archive then never leaves owned worktrees behind.
- The home folder and its folder workspace are created as for any workstream; the existing `isWorkstreamHomeProjectGroup` hiding keeps them out of the project list.

### Archive and outcome

CONTRACT: `src/main/fork-workstreams/workstream-service.ts`

```
archiveOneOff(id: string, outcome: OneOffOutcome): Promise<Workstream>
```

- Calls `closeCommit(id, [])` (`workstream-lifecycle.ts:271`), which never removes attached members, stops workers, orchestrator and stage sessions, ends bindings and sets `archivedAt`. In the same commit: set `oneOff.outcome`; set `oneOff.prUrl` when the draft-PR gate evidence has a PR URL; and **withdraw every open decision** on the record (state `waiting-on-you` or batched and unsent), the way `withdrawForWorker` (`workstream-decisions.ts:313`) withdraws a worker's, so nothing stays live in Needs me (SC-17). `closeCommit` does not withdraw decisions today, so thread an optional `{ oneOffOutcome }` argument through it for one-offs only; ordinary close behaviour is unchanged. Archived records reject `mutate` (`requireActive`, `workstream-record-book.ts:114-119`), so a late answer cannot flip the run back to running.
- Idempotent: an already archived record returns as is.
- **Completion**: add `onPipelineCompleted?: (workstreamId: string) => void` to `PipelineRuntimeContext.deps` (wired in `pipeline-registration.ts:~198-243`) and call it after `emitSignal(… 'pipeline-complete' …)` in `advanceAfterStage` (`pipeline-open-ops.ts:313-336`). The wired callback schedules `archiveOneOff(id, 'finished')` with `void …catch(log)` when the record is a one-off, because `closeCommit` takes the record lock the advance path may hold.
- **Worktree removed**: in `WorkstreamMembers.noteWorktreeRemoved` (`workstream-members.ts:134`), after a one-off holder's commit, schedule `archiveOneOff(id, 'worktree-removed')` outside the holder's `serialize`.
- **Stop**: `workstream.oneOffStop` calls `archiveOneOff(id, 'stopped')`.

### RPC handlers

CONTRACT: `src/main/runtime/rpc/methods/fork-workstreams/one-off-runs.ts` (new) exports `WORKSTREAM_ONE_OFF_METHODS`, spread into `ALL_RPC_METHODS` in `src/main/runtime/rpc/methods/index.ts:98-109` beside `...WORKSTREAM_METHODS, ...PIPELINE_METHODS`

- `permission: 'workspace'`. **No `assertUserTransport`.** Agents may start, stop and list runs ([Key decisions](./logic.md#key-decisions-and-rationale)).
- Starter: `resolveWorkstreamCaller(context, method, params)` (`workstream-rpc-caller.ts:80`). A verified `agentSessionId` gives `{kind:'agent', agentSessionId, label}`, with the label from the session's display name when available. Otherwise `{kind:'user'}`.
- `start` resolves defaults main-side: `orchestratorAgent` from `GlobalSettings.defaultTuiAgent` (`src/shared/agent-launch-settings.ts:34`) when omitted, error `one_off_orchestrator_unavailable` when unset or `'blank'`. It validates the goal (`one_off_goal_required` when both `goal` is blank and `tracker` is null), pipeline availability and the start stage, then calls `createOneOff`.
- `preflight` reads:
  - dirty files with `getStatus(worktreePath, {includeLineStats:false})`, as `createLocalMemberEvidenceReader` does (`workstream-close.ts:111`)
  - live agent sessions from `WorkspaceActivityFactsProducer` (`src/main/runtime/sidebar-inputs/workspace-activity-facts-producer.ts:42`), excluding sessions owned by any one-off
  - `activeRun` and `otherWorkstream` from the record book
  - pipelines from `PipelineStore` with `oneOffPipelineBlock`

## CLI

Back-links: [SC-5](./logic.md#starting-from-the-cli), [SC-6](./logic.md#starting-from-the-cli), [SC-17](./logic.md#ending), [SC-20](./logic.md#history).

- `src/cli/fork-workstreams/pipeline-specs.ts` (new) is spread into `HAND_WRITTEN_COMMAND_SPECS` (`src/cli/specs/index.ts`).
- `src/cli/fork-workstreams/pipeline-handlers.ts` (new) adds a `pipeline` group in `HANDLER_GROUPS` (`src/cli/handler-group-manifest.ts:~116-147`).
- The pattern follows `stage-handlers.ts`: a capability check (`workstream-one-off-runs.v1`), then `parseParams`, `client.call` and `printResult`.

CONTRACT: commands

```
quirky pipeline run --pipeline <id> --goal <text> [--worktree <path|id>] [--issue <ref>] [--start-stage <id>] [--orchestrator <agent>] [--wait] [--json]
quirky pipeline stop <run-id> [--json]
quirky pipeline runs [--worktree <path|id>] [--all] [--json]
quirky pipeline wait <run-id> [--json]
```

- `--worktree` defaults to the current directory's worktree, resolved the same way other worktree-targeting commands resolve `.`.
- The `run` JSON output is `{runId, stage, stageIndex, stageCount, warnings}`. Warnings also go to stderr as plain lines.
- `wait` and `--wait` poll `workstream.get` every 5s (it returns archived records). Exit 3 uses `oneOffWaitingDecisionCount(w) > 0`. They exit 0 when `oneOff.outcome === 'finished'` and 1 for `stopped` or `worktree-removed`. They exit 3 when the run has an open stage decision, meaning a stage is `waiting-on-you` or any waiting decision exists (use the same predicate as the decision badge, below).
- A refused start exits 2 and prints the error message (the logic spec's reason text).

## Clients

### Diversion exemption

Back-link: [Conceptual model](./logic.md#conceptual-model) (the worktree stays in its repo group).

- `buildWorkstreamDiversion` (`src/shared/fork-workstreams/workstream-sidebar-diversion.ts:9`) skips records where `isOneOffWorkstream`: neither their member nor their home is diverted. Add `oneOff` to its `Pick<>`.
- The mobile caller maps `oneOff` through (`mobile/src/worktree/host-workspace-list.tsx:76-84`, `workspace-list-sections.ts:365-406`).
- The home stays hidden by `isWorkstreamHomeProjectGroup`.

### Desktop list exclusion

Back-link: [SC-1](./logic.md#starting-from-the-menu) (not listed under Workstreams).

- Add `selectListedWorkstreams` (active, non-one-off) and `selectActiveOneOffByWorkspace(state, hostId, key)` to `src/renderer/src/fork-workstreams/workstream-selectors.ts`. Keep `selectActiveWorkstreams` unchanged, because id lookups and session-tab sweeps use it.
- Switch these list consumers to `selectListedWorkstreams`:
  - `WorkstreamsSidebarSection.tsx:145`
  - `WorkstreamMembershipMenuItems.tsx:104` (the attach targets)
  - `AvatarEmptyState.tsx:23-25`
  - `AvatarRuleScopeChip.tsx:33-35` (the pickable list only)
  - `workstream-activity-interleave.ts:15,28`
  - `NewWorkstreamDialog.tsx:340-385` (tracker-duplicate detection)
  - `WorkstreamBreadcrumb.tsx:76-97`
- Leave id lookups alone: `ChatView`, `AppWorkspaceShell` dashboard route, the sheets, `CloseWorkstreamDialog`, `workstream-session-tabs.ts`.
- `WorkstreamMembershipMenuItems` must not offer "Add to workstream" for a worktree with an active one-off (the server would refuse with `workspace_in_other_workstream`). Show nothing there in that case.

### Context menu and dialogs

Back-links: [SC-1 to SC-4](./logic.md#starting-from-the-menu), [SC-7 to SC-12](./logic.md#guards), [SC-20](./logic.md#history). Screens: Worktree right-click menu, Run pipeline dialog, Pipeline runs dialog (`mock/mock.html`).

- `WorktreeContextMenuView.tsx`: add Run pipeline… (or the disabled variant with its reason, plus Open current run when active) and Pipeline runs… beside `WorkstreamMembershipMenuItems` (`:279`).
  - Unlike membership (`:127-129`, local only), show the items for remote hosts too, disabled with "Update Quirky on <host> to run pipelines there" when the host lacks `workstream-one-off-runs.v1`. Use a `selectWorkstreamOneOffCapable(state, hostId)` modeled on `selectWorkstreamPipelinesCapable` (`workstream-selectors.ts:485`).
  - Hide both items for multi-context selections.
- Modals: add `run-pipeline` and `pipeline-runs` to the modal union (`src/renderer/src/store/slices/ui/ui-slice-contract-contextual.ts:58-60`), the data types in `workstreams-slice.ts:32-37`, and lazy `ModalBoundary` blocks in `src/renderer/src/app-shell/AppRootSurfaces.tsx:333-347`.
- `RunPipelineDialog.tsx` (new, `src/renderer/src/components/fork-workstreams/`):
  - calls `workstream.oneOffPreflight` on open
  - reuses `PipelinePicker` (`ChangePipelineDialog.tsx:121`) without `allowNone`, with unavailable pipelines disabled with their reason
  - preselects through `resolvePipelineSelection` (`ChangePipelineDialog.tsx:32`) and the worktree's linked issue kind; with no linked issue it uses `PersistedUIState.lastOneOffPipelineId` (new key in `src/shared/persisted-ui-state-types.ts:38`, default `null` in `src/shared/constants.ts:190`), else the first available pipeline
  - the goal is a `Textarea`; Run is disabled until it is non-blank or an issue is linked
  - Options is a `Collapsible` with the start-stage `Select` (modeled on `ChangePipelineDialog.tsx:288-337,~421`) and the orchestrator picker (`useSelectableAgents`, `NewWorkstreamDialog.tsx:~247-263`)
  - shows the notes from `preflight`: dirty files, live agent, refused (active run or other workstream), race-lost error with "Open that run"
  - on success, saves `lastOneOffPipelineId` and closes. Nothing else opens.
- `PipelineRunsDialog.tsx` (new): `workstream.oneOffList({workspaceKey, hostId})` through `callOneOffRun`, newest first. Each row shows the outcome, the starter, the stages reached and the PR link. An active run's row opens the dashboard (`openWorkstreamDashboard(id)`, `workstreams-slice.ts:79`). An archived run's Open shows a read-only details view inside the dialog, built from `workstream.get` (which returns archived records): each stage's name and status from `pipelineRun`, its handoff note text, and the PR link. There is no Reopen for one-offs. The empty state comes from SC-20. A dashboard that is open when its run archives falls back as it does today (`WorkstreamDashboardPage.tsx:72-81`).
- Bridge and routing: add `oneOffPreflight`, `oneOffStart`, `oneOffStop`, `oneOffList` to `workstreams-bridge-contract.ts` and `src/preload/api/workstreams-bridge.ts` for local calls. For a worktree on a remote environment, call `callRuntimeRpc({kind:'environment', environmentId}, 'workstream.oneOff…', params)` (`src/renderer/src/runtime/runtime-rpc-client.ts:29`) with the worktree's environment, through one helper `callOneOffRun(hostTarget, method, params)` in `src/renderer/src/fork-workstreams/one-off-run-client.ts` (new). Creation is not owner-routed today (`NewWorkstreamDialog` calls the local bridge), so this helper is the routing. Remote records then reach the store through the existing per-environment hydration (`workstreams-slice.ts:392-415`). `Stop` from the dashboard uses the record's owner environment (`workstreamOwnerEnvironmentById`).

### Row chip, dashboard, archive

Back-links: [SC-13 to SC-17](./logic.md#while-it-runs), [SC-18](./logic.md#ending). Screens: Worktree row with stage chip, Run dashboard.

- `OneOffStageChip.tsx` (new, `src/renderer/src/components/sidebar/`), rendered in `worktree-card-header.tsx` next to `{reasonBadges}` (`:202`). It is not part of `reasonBadges`, which shows only in the Needs-you view.
  - Data comes from `selectActiveOneOffByWorkspace` plus `selectCurrentPipelineStage` (`workstream-selectors.ts:518`).
  - The badge count is `selectWaitingDecisionCount` (`:418`) for that workstream.
  - The error style applies when the current stage is stuck or out of attempts. Use the same predicate the pipeline card uses for its error state. The badge and the CLI share one waiting predicate: `isDecisionWaitingOnYou` (`src/shared/fork-workstreams/workstream-questions.ts:13`) over `Workstream.decisions`; wrap it as `oneOffWaitingDecisionCount(w)` in `one-off-run.ts`.
  - Click goes to `openWorkstreamDashboard(id)`.
  - `Badge` comes from `components/ui/badge.tsx`, and tokens from `docs/STYLEGUIDE.md`.
- `DashboardHeader.tsx` and `WorkstreamBreadcrumb.tsx`: for a one-off, show the header "One-off run · <workspaceLabel> · <pipeline> · started by <you | label> <relative time>". Replace Close workstream with Stop run, which opens a confirm dialog using SC-17's copy and calls `oneOffStop`. Hide the Change pipeline dropdown for one-offs.
- `WorkstreamArchivePage.tsx`: add a filter toggle (All / Workstreams / One-off runs) over `WorkstreamSummary.oneOff`, client-side, on the existing `bridge.list({archived:true})` result. Hide Reopen on one-off rows (a one-off is never reopened). The page lists local archives only, as it does for workstreams today; remote one-off history is reachable through Pipeline runs… on the worktree.

### Mobile

Back-link: [SC-21](./logic.md#other-clients).

- In `mobile/src/fork-workstreams/use-workstreams.ts`, split entries around the active filter (`:178`). The Workstreams section, `sectionCount` (`host-workspace-list.tsx:210`) and `WorkstreamStatusSummary` use non-one-off entries only.
- Add a stage chip and a decision count to the mobile worktree row. Find the row component under `mobile/src/host-screen/` or `mobile/src/worktree/` (not located yet). Reuse `formatStageStatus` and `stageDecisionBadgeLabel` (`use-workstreams.ts:411,503`).
- Tapping the chip opens the existing mobile workstream screen for that id.
- No start or stop UI on mobile.

### Localization

UI strings need catalog entries in all six languages (`en, es, fr, ja, ko, zh`), because lint runs the `verify:localization-*` scripts.

- Add new areas under `src/renderer/src/components/fork-workstreams/`: `locales-one-off-dialogs/`, `locales-one-off-row/` and `locales-one-off-archive/`. Register them in `localization-catalog.ts`. Each UI unit owns its own area folder.
- Sidebar strings use the existing `auto.components.sidebar.*` mechanism. Run `pnpm sync:localization-catalog` (a generator) to extract them.

## DO-NOT-CHANGE fences

- **`WorkstreamService.list` and the record book's active-record scans** (`workstream-service.ts:98`, `workstream-record-book.ts`). They must keep returning one-offs, because the supervisor, pipeline monitor, reconcile and member index rely on them. Filtering there stops one-off orchestrators from being supervised.
- **`assertNotInOtherWorkstream` / `findOtherHolder` semantics** (`workstream-record-book.ts:133-155`). The one-workstream-per-worktree invariant is what SC-9(b) relies on.
- **`assertUserTransport` on `pipeline.*` and `workstream.pipelineApply/Switch`** (`pipelines.ts`). One-offs get their own methods so library editing and applying pipelines to ordinary workstreams stay user-only.
- **`selectActiveWorkstreams`** keeps its meaning (all active, one-offs included). Id lookups and session-tab sweeps depend on it.
- **The `pipeline-complete` signal to the orchestrator** stays. The archive hook is additive and runs after it.

## Always / Ask / Never

- **Always:** use `isOneOffWorkstream` for every filter. Set `oneOff.outcome` in the same commit as `archivedAt`. Re-check guards inside the create lock. Route one-off mutations to the worktree's owning environment.
- **Ask** (implementer's choice; note it in the PR): the exact reuse of `DeleteWorktreeDirtyChangeHint` or `DeleteWorktreeWarningPanels` for the dialog notes, which answers the logic spec's Screens questions. How to read live agent sessions for `preflight` if `WorkspaceActivityFactsProducer` isn't reachable from the RPC context; fall back to `[]` and keep the renderer warning from its agent-status store. The CLI's `.` → worktree resolution helper.
- **Never:** run tests, typechecks, lint, builds or the app on this Mac (AGENTS.md). Add `assertUserTransport` to one-off methods. Filter one-offs out of main-process lists. Delete or reset files in the worktree on stop or archive.

## Cross-cutting

- **Mixed versions:**
  - A new client talking to an old host sees no capability, so the item is disabled with the update reason.
  - An old client sees one-offs as ordinary workstreams (`looseObject`).
  - New activity kinds: none are added. Archive uses the existing close activity.
- **Security:** agent callers can create runs, which means orchestrator sessions and spend. The pile-up guard is one active run per worktree, enforced inside the create lock.
- **Folder workspaces:** `workspaceKey` may be a folder key (`folderWorkspaceKey`). Dirty files are `[]` and `isFolder` is true.
- **Rollback:** the feature is additive. Removing the capability hides every entry point. Existing records keep a harmless `oneOff` field.

## Testing strategy

All tests run in CI only.

- `src/shared/fork-workstreams/one-off-run.test.ts`: covers `pipelineNeedsGit`, `oneOffPipelineBlock` and `isOneOffWorkstream`.
- `workstream-sidebar-diversion.test.ts`: checks that one-offs are not diverted.
- `src/main/fork-workstreams/workstream-one-off.test.ts`: uses the existing lifecycle test harness to check these behaviours:
  - create attaches the member before the pipeline apply, turns the liaison off and sets the name
  - a second start on the same worktree is refused
  - a worktree in another workstream is refused
  - completion archives with `finished`
  - stop archives with `stopped`
  - worktree removal archives with `worktree-removed`
  - attached members survive the archive
- `src/main/runtime/rpc/methods/fork-workstreams/one-off-runs.test.ts`: checks that agent callers are accepted and recorded as the starter, and that the error codes come back.
- CLI: extend the handler-group manifest test so the `pipeline` group keys exist, and cover the `wait` exit-code mapping in `pipeline-handlers.test.ts`.
- Renderer: a selector test for `selectListedWorkstreams` and `selectActiveOneOffByWorkspace`. The e2e spec is optional, and uses the CI e2e workflow if added.

## Non-goals

These are the logic spec's non-goals. Beyond them, this tech spec does not cover:

- new activity kinds
- a separate run engine
- changes to how ordinary workstreams are created

## As built

Where the shipped code differs from the plan above:

- **Main modules.** The one-off create flow, `oneOffError`, `findActiveOneOff`, PR URL extraction and outcome recording live in `src/main/fork-workstreams/workstream-one-off-create.ts`; the service's one-off methods live on `WorkstreamOneOffRuns` (`workstream-one-off-runs.ts`), exposed as `service.oneOff`. `WorkstreamLifecycle.createOneOff` is a thin delegate.
- **Create failure paths.** A launch that leaves the orchestrator `stopped` rolls the run back and throws `one_off_orchestrator_unavailable`. If the initial apply already completed the pipeline (every stage skipped), no orchestrator is launched and the archive path sets the outcome.
- **Ordinary close and reopen.** `closeCommit` without an outcome on a one-off throws `one_off_use_stop`; `reopen` on a one-off throws `one_off_not_reopenable`.
- **Worker rule.** The boundary gate has no workstream context, so the "member only, no new worktrees" rule is enforced at the worker-start entry points (`local-worker-start.ts`, `federated-worker-start.ts`) through `assertOneOffWorkerStartAllowed` / `assertOneOffWorkerStartAllowedResolving` in `workstream-boundary-gate.ts`. They look the workstream up with the non-throwing `findWorkstreamService`, so runtimes without a workstream service are unaffected. The gate may still ask the user before an entry point refuses a non-member start.
- **Remote host identity.** When the desktop routes a one-off RPC to a remote environment, `callOneOffRun` rewrites `hostId` to `local`, so the owning runtime stores and checks its own view. Desktop selectors compare a record's host through `oneOffEffectiveHostId` (owner environment mapped with `toRuntimeExecutionHostId`). SSH-hosted worktrees are not remapped (see QRK issue on SSH one-off runs).
- **Renderer modules.** One-off selectors live in `src/renderer/src/fork-workstreams/one-off-run-selectors.ts`. The Run pipeline dialog is split into `RunPipelineDialog.tsx`, `run-pipeline-options.tsx` (uses `AgentLaunchPicker`), `run-pipeline-dialog-notes.tsx` and `run-pipeline-preselection.ts`. The dirty-files note, live-agent warning and past-run row are new components; the delete-dialog ones need git status entries the preflight does not return.
- **Liaison.** One-off dashboards do not show the liaison switch.
- **CLI parity.** `pipeline` is in `CLI_COMMAND_NAMES`; `AVATAR_CLI_PARITY` has `'pipeline *': { excluded: 'user-only' }`.
- **UI state.** `lastOneOffPipelineId` is in the client UI schema (`client-ui-params.ts`) and is a desktop-global field for the WSL mover.
