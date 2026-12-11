# Tech spec: Task graph stage, upgraded Review stage, scoped workers

**Status:** Draft (2026-12-10) · Logic spec: [logic.md](logic.md) · Builds on [workstream pipelines tech](../2026-12-07-workstream-pipelines/tech.md)

Paths are repo-relative. `S/` = `src/shared/fork-workstreams/`, `M/` = `src/main/fork-workstreams/`, `F/` = `src/renderer/src/components/fork-workstreams/`, `P/` = `src/renderer/src/components/settings/pipelines/`.

## Architecture

Back-links: [Conceptual model](logic.md#conceptual-model), [Key decisions](logic.md#key-decisions--rationale)

Three shared engine units and two stage units, layered so the stages never import each other.

| Unit                | Kind            | Files (new unless marked)                                                                                                                                                                                                                                                                                                            | Depends on                           |
| ------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| Definition schema   | shared          | `S/pipeline-stage-kinds-types.ts`, `S/workstream-pipeline-types.ts` (mod), `S/workstream-pipeline-schema.ts` (mod), `S/pipeline-validation.ts` (mod), `S/pipeline-task-graph-validation.ts`                                                                                                                                          | —                                    |
| Gate selection      | shared, pure    | `S/pipeline-gate-selection.ts`                                                                                                                                                                                                                                                                                                       | definition schema                    |
| Scoped worker       | main engine     | `M/scoped-worker-git.ts`, `M/scoped-worker.ts`, `M/folder-snapshot.ts`                                                                                                                                                                                                                                                               | git wrapper, `launchWorker` dep      |
| Gate execution      | main engine     | `M/pipeline-gate-cache.ts`, `M/pipeline-ci-gate.ts`, `M/pipeline-gate-commands.ts`                                                                                                                                                                                                                                                   | scoped-worker-git, `runShellCommand` |
| Lens round + ledger | main engine     | `M/lens-round.ts`, `M/rulings-ledger.ts`                                                                                                                                                                                                                                                                                             | `launchWorker`, decisions            |
| Task graph stage    | main stage      | `M/task-graph-ops.ts`, `M/task-graph-scheduler.ts`, `M/task-graph-checkpoints.ts`                                                                                                                                                                                                                                                    | the three engine units               |
| Review stage        | main stage      | `M/review-stage-ops.ts`, `M/review-stage-exit.ts`                                                                                                                                                                                                                                                                                    | the three engine units               |
| Wire + CLI          | shared/main/cli | `S/workstream-rpc-contract.ts` (mod), `src/main/runtime/rpc/methods/fork-workstreams/pipelines.ts` (mod), `src/cli/fork-workstreams/specs.ts` (mod), `src/cli/fork-workstreams/stage-handlers.ts` (mod), `src/preload/api/workstreams-bridge.ts` (mod)                                                                               | stage units                          |
| Remote peer         | main            | `M/scoped-worker-peer.ts`, `pipelines.ts` (mod)                                                                                                                                                                                                                                                                                      | scoped worker                        |
| Desktop UI          | renderer        | `F/StageTaskGraphCard.tsx`, `F/StageReviewRoundCard.tsx`, `F/StageDetailSheet.tsx` (mod), `src/renderer/src/fork-workstreams/workstream-selectors.ts` (mod)                                                                                                                                                                          | wire                                 |
| Canvas UI           | renderer        | `P/StageEditorTasksTab.tsx`, `P/StageEditorCheckpointsTab.tsx`, `P/StageEditorLensesTab.tsx`, `P/StageEditorExitTab.tsx`, `P/LensListEditor.tsx`, `P/StageEditorPopover.tsx` (mod), `P/PipelineCanvas.tsx` (mod), `P/PipelineCanvasStageNode.tsx` (mod), `P/pipeline-library-draft.ts` (mod), `P/PipelinesSettingsSection.tsx` (mod) | definition schema                    |
| Mobile              | mobile          | `mobile/src/fork-workstreams/StageProgressSheet.tsx`, `WorkstreamDashboardScreen.tsx` (mod), `WorkstreamStatusSummary.tsx` (mod)                                                                                                                                                                                                     | wire                                 |
| Starters            | shared          | `S/pipeline-starters.ts` (mod)                                                                                                                                                                                                                                                                                                       | definition schema                    |

Technology: zod (strict/loose via `obj(strict, …)` at `S/workstream-pipeline-schema.ts:192`), git through `gitExecFileAsync` (`src/main/git/command-runner/git-exec-file.ts:124`), `gh`/`glab` through `ghExecFileAsync`/`glabExecFileAsync` (re-exported by `src/main/github/gh-utils.ts:11` and `src/main/gitlab/gl-utils.ts:4`; defined in `src/main/git/command-runner/gh-exec-file.ts` and `glab-exec-file.ts`), shell commands through `runShellCommand` (`M/pipeline-gate-git.ts:95`), state through `ctx.deps.workstreams.mutate` (pattern: `M/pipeline-verdict-ops.ts:~294-340`), effects after commit through `PipelineEffect[]` (`M/pipeline-context.ts:25`, `runEffects` at `M/pipeline-settlement-ops.ts:369`).

**Layering fence.** `task-graph-*.ts` must not import `review-stage-*.ts` and vice versa. Both may import `scoped-worker*.ts`, `lens-round.ts`, `rulings-ledger.ts`, `pipeline-gate-*.ts`. This is the logic spec's "the two stages never call each other" ([Conceptual model](logic.md#conceptual-model)).

## Code references

Back-links: [Data flow](logic.md#data-flow)

Existing anchors the work extends:

| Symbol                                                                      | Location                                                                                                     | Use                                                                                               |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `PipelineStage`, `StageRunState`, `PipelineRun`                             | `S/workstream-pipeline-types.ts:80`, `:229`, `:260`                                                          | add `kind`, `taskGraph`, `review`; run-state slots                                                |
| `buildDefinitionSchemas(strict)`                                            | `S/workstream-pipeline-schema.ts:208`                                                                        | add nested schemas inside it, both modes                                                          |
| `PIPELINE_VALIDATION_TAB_VALUES`                                            | `S/workstream-pipeline-schema.ts:116`                                                                        | add tabs `tasks`, `checkpoints`, `lenses`, `exit`                                                 |
| `hostUnionArms` arms                                                        | `S/workstream-pipeline-schema.ts:128-173`                                                                    | add activity and signal kinds                                                                     |
| `validatePipelineDefinition`, `validateStage`, `tabForStagePathSegment`     | `S/pipeline-validation.ts:261`, `:~92`, `:20`                                                                | kind-aware rules, new tab routing                                                                 |
| `FEATURE_STARTER_YAML`, `BUG_FIX_STARTER_YAML`                              | `S/pipeline-starters.ts:4`, `:198`                                                                           | swap Implement `:67-97` and Review `:131-170`                                                     |
| `WORKSTREAM_PIPELINES_*_CAPABILITY`                                         | `S/pipeline-capability.ts:1-3`                                                                               | add two capabilities                                                                              |
| published capabilities                                                      | `src/shared/protocol-version.ts:22-23,234-235` + `protocol-version-published-capabilities.test.ts`           | register new ones                                                                                 |
| `createEmptyStageState`                                                     | `M/pipeline-stage-helpers.ts:49`                                                                             | initialise new run-state slots                                                                    |
| `launchSession`, `planRoundAndRelaunch`                                     | `M/pipeline-launch-ops.ts:121`, `:47`                                                                        | template for scoped-worker and lens launches                                                      |
| `ctx.deps.launchWorker({…, readOnly, skillPointer, brief})`                 | `M/pipeline-launch-ops.ts:~312-360`                                                                          | the launch call scoped workers and lenses use                                                     |
| `recordVerdict`                                                             | `M/pipeline-verdict-ops.ts:137`                                                                              | unchanged for standard stages; lens reports use a new op                                          |
| `openStage`, `passAndAdvanceStage`, `finishStageGatePassed`                 | `M/pipeline-open-ops.ts:14`, `:337`; `M/pipeline-advance-ops.ts:71`                                          | open and pass the new kinds; `finishStageGatePassed` is module-private today and must be exported |
| `requestAdvance`                                                            | `M/pipeline-advance-ops.ts:373`                                                                              | refuse until the kind's pass condition holds                                                      |
| `runShellCommand`, `formatOutputTail`                                       | `M/pipeline-gate-git.ts:95`, `:57`                                                                           | acceptance and local gate commands                                                                |
| `readFolderTreeFingerprint`                                                 | `M/pipeline-gate-git.ts:278`                                                                                 | precedent for folder snapshots                                                                    |
| `MemberGateLease`                                                           | `M/pipeline-gate-local-cycle.ts:21`                                                                          | gates hold the member lease                                                                       |
| `isMemberBusy`                                                              | `M/pipeline-gate-local-cycle.ts:63`                                                                          | precondition before main-tree merges                                                              |
| `StageDecisionKind`, `optionsForStageDecision`, `applyStageDecisionOutcome` | `S/workstream-pipeline-types.ts:273`; `S/pipeline-decision-outcomes.ts:~46`, `:253`                          | add decision kinds                                                                                |
| `stageDecisionFloor`                                                        | `S/pipeline-stage-rules.ts:330`                                                                              | floor for review-cap with HIGH/CRITICAL                                                           |
| `buildStageDecisionQuestion`                                                | `M/pipeline-stage-helpers.ts:361`                                                                            | copy for new kinds                                                                                |
| `commitPipelineDecision`                                                    | `M/workstream-pipeline-decisions.ts:297`                                                                     | filing path                                                                                       |
| `emitSignal`                                                                | `M/pipeline-context.ts:184`                                                                                  | new signal kinds                                                                                  |
| `DEDUPED_PIPELINE_SIGNAL_KINDS`                                             | `M/workstream-supervisor.ts:30`                                                                              | exhaustive map, must list new kinds                                                               |
| `projectActivityForWire`                                                    | `S/workstream-activity-wire.ts`                                                                              | new activity kinds project to `milestone`                                                         |
| `resolvePipelineCaller`, `assertPeerGateCaller`                             | `src/main/runtime/rpc/methods/fork-workstreams/pipelines.ts:79`, `:91`                                       | caller identity for new methods                                                                   |
| `PIPELINE_METHODS`                                                          | `pipelines.ts:133`                                                                                           | register new methods                                                                              |
| `WORKSTREAM_PIPELINE_RPC_METHODS`                                           | `S/workstream-rpc-contract.ts:50-66`                                                                         | add method names and schemas                                                                      |
| `WORKSTREAM_STAGE_HANDLERS`, `requireStageCapabilities`                     | `src/cli/fork-workstreams/stage-handlers.ts:128`, `:25`                                                      | add verbs                                                                                         |
| stage verb specs                                                            | `src/cli/fork-workstreams/specs.ts:222-291`                                                                  | add verb specs                                                                                    |
| `callPeer`, `createPeerCapabilityPort`, `readPeerMemberState`               | `M/workstream-host-reads.ts:65`; `M/pipeline-registration.ts:~42`, `:56-80`                                  | peer pattern                                                                                      |
| `runtime.createManagedWorktree`                                             | `src/main/runtime/workspaces/workspace-creation.ts:46`                                                       | not used: scoped workers use plain `git worktree add` (see Ask)                                   |
| `StageDetailSheet`, `StageRoundsCard`                                       | `F/StageDetailSheet.tsx:189`; `F/StageDetailGateRounds.tsx:145`                                              | slot new cards after `StageRoundsCard`                                                            |
| `selectStageSummaryById`                                                    | `src/renderer/src/fork-workstreams/workstream-selectors.ts:501`                                              | feed new cards                                                                                    |
| `POPOVER_TABS`, `StagePopoverTab`                                           | `P/StageEditorPopover.tsx:30`, `:21`                                                                         | kind-filtered tabs                                                                                |
| `onAddStage`, `handleAddStage`, `createEmptyStage`, `uniqueStageId`         | `P/PipelineCanvas.tsx:19,128`; `P/PipelinesSettingsSection.tsx:235`; `P/pipeline-library-draft.ts:47`, `:35` | Add stage menu and preset                                                                         |
| `PipelineCanvasStageNode` rounds branches                                   | `P/PipelineCanvasStageNode.tsx:238`, `:295`                                                                  | new kind branches                                                                                 |
| mobile workstream fetch                                                     | `mobile/src/fork-workstreams/use-workstreams.ts:47-61`                                                       | receives new fields through the shared schema                                                     |
| pipeline locales                                                            | `F/locales-pipelines/{en,es,fr,ja,ko,zh}.json`                                                               | new keys in all six                                                                               |
| check-run readers                                                           | `src/main/github/client/check/actions-jobs-as-checks.ts:70`                                                  | not reused; CI gate reads a run, not PR checks                                                    |

## Data models / schemas

Back-links: [Submitting and amending the graph](logic.md#submitting-and-amending-the-graph), [A Review round](logic.md#a-review-round), [Decisions Locked](logic.md#decisions-locked)

All new definition and run-state types live in **`S/pipeline-stage-kinds-types.ts`** (types) and are added to `buildDefinitionSchemas` in **`S/workstream-pipeline-schema.ts`** (zod, strict and loose). `S/workstream-pipeline-types.ts` re-exports and references them. Every unit below builds against these files, so they land first.

### Definition (YAML keys are camelCase, same as fields)

SCHEMA: stage kind and configs

```
PipelineStage += {
  kind?: 'standard' | 'task-graph' | 'review'          // absent = 'standard'; loose: openEnum(…, 'standard')
  taskGraph?: TaskGraphStageConfig | null               // required iff kind === 'task-graph'
  review?: ReviewStageConfig | null                     // required iff kind === 'review'
}
Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'
LensSpec = { id: string; name: string; skill: string | null; prompt: string | null; cast: StageCast | null; idPrefix: string }  // idPrefix REGEX ^[A-Z]{1,3}$
CiGateSpec = { provider: 'github' | 'gitlab'; workflow: string; inputs: Record<string, string> }
GateCommandSpec = { command: string | null; ci: CiGateSpec | null; timeoutSeconds: number }   // exactly one of command / ci non-null
TaskGraphStageConfig = {
  width: number                       // 1..8, default 4
  requireGraphApproval: boolean       // default false
  implementerCast: StageCast | null
  gate: { build: string | null; targetedTest: string | null; testGlob: string | null;
          fullSuite: GateCommandSpec; mergeGateCi: CiGateSpec | null; timeoutSeconds: number }
  checkpoints: { enabled: boolean; maxOpen: number; lenses: LensSpec[] }   // default true, 2
}
ReviewStageConfig = {
  lenses: LensSpec[]                  // ≥1
  threshold: Severity                 // highest effective severity allowed open; default 'LOW'
  roundCap: number                    // 1..10, default 5
  closureRounds: boolean              // default true
  entryGate: GateCommandSpec
  fixers: { cast: StageCast | null; width: number }   // width 1..8, default 4
}
```

### Run state

SCHEMA: run-state additions (always loose)

```
StageRunState += { taskGraph?: TaskGraphRunState | null; review?: ReviewRunState | null }
PipelineRun   += { gateCache?: Record<string, GateCacheEntry> }   // key = `${treeHash}\u0000${command}`
Workstream    += { rulingsLedger?: LedgerEntry[] }                // survives pipeline switch; field added to `Workstream` in `S/workstream-types.ts:132`, schema in `S/workstream-schema.ts` (loose, optional), `LedgerEntry` type from `S/pipeline-stage-kinds-types.ts`
GateCacheEntry = { status: 'passed' | 'failed'; exitCode: number | null; ranAt: string; via: 'local' | 'ci'; ciRunUrl: string | null; outputTail: string | null }

TaskSpec = { id: string; title: string; contract: string; acceptance: string[]; scopeFiles: string[];
             memberKey: string; dependsOn: string[]; orderAfter: string[] }
TaskStatus = 'pending' | 'running' | 'accepted' | 'merged' | 'superseded' | 'stopped' | 'dropped'
TaskRunRecord = { status: TaskStatus; attempt: number; base: string | null; headAtDispatch: string | null;
  worktreePath: string | null; branch: string | null; sessionId: string | null; treeHash: string | null;
  commit: string | null; mergeCommit: string | null; heldBy: string[]; stopReason: string | null;
  reworkRulings: { checkpointId: string; ruling: 'merge-as-is' | 'supersede'; reason: string; by: 'quirky' | 'orchestrator' }[];
  waitingForSlotSince: string | null; degraded: 'folder' | 'remote-serial' | null }
GateRecord = { id: string; kind: 'merge' | 'fix-batch' | 'final' | 'entry'; memberKey: string; base: string;
  head: string; commands: string[]; result: 'running' | 'passed' | 'failed' | 'check-error'; via: 'local' | 'ci';
  ciRunUrl: string | null; failedCommand: string | null; outputTail: string | null; at: string }
CheckpointRecord = { id: string; base: string; head: string; covers: string[]; holds: string[];
  status: 'open' | 'reviewing' | 'fixing' | 'closed' | 'blocked'; round: LensRoundRecord | null }
TaskGraphRunState = { tasks: TaskSpec[]; revision: number; amendments: { at: string; by: string; summary: string }[];
  records: Record<string, TaskRunRecord>; greenByMember: Record<string, string>;
  integrationHeadByMember: Record<string, string>; gates: GateRecord[]; checkpoints: CheckpointRecord[];
  approval: 'not-required' | 'pending' | 'approved'; mainTreePaused: boolean }

Finding = { id: string; lensId: string; title: string; detail: string; severity: Severity;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'; category: string; location: string | null; evidence: string[] }
LensReport = { lensId: string; sessionId: string; status: 'reported' | 'not-reviewable'; findings: Finding[];
  suppressedCount: number; contestedCount: number; advisoryCount: number }
LensRoundRecord = { round: number; mode: 'full' | 'closure'; rangeBase: string; rangeHead: string;
  lenses: Record<string, { sessionId: string | null; status: 'running' | 'reported' | 'blocked'; relaunches: number; report: LensReport | null }>;
  rulingsComplete: boolean; fixPackets: FixPacketRecord[] }
Ruling = { findingId: string; decision: 'accept' | 'reject'; effectiveSeverity: Severity | null; reason: string; by: string; at: string }
LedgerEntry = { finding: Finding; ruling: Ruling | null; stageId: string; origin: 'checkpoint' | 'review';
  firstRound: number; lastSeenRound: number; seenInRounds: number[]; vetoedAt: string | null }
FixPacketSpec = { id: string; findingIds: string[]; scopeFiles: string[]; acceptance: string[]; brief: string; memberKey: string }
FixPacketRecord = FixPacketSpec & { record: TaskRunRecord }
ReviewRunState = { entryGate: GateRecord | null; rounds: LensRoundRecord[]; gates: GateRecord[];
  greenByMember: Record<string, string>; integrationHeadByMember: Record<string, string>;
  stageStartByMember: Record<string, string> }
```

### New decision, signal and activity kinds

CONFIG: union additions (types file + `hostUnionArms` + every exhaustive switch)

```
StageDecisionKind  += 'graph-approval' | 'stage-stalled'
                      // review cap reuses 'round-cap'; floor rule extended (Contracts › Decisions)
PipelineSignalKind += 'stage-graph-accepted' | 'stage-graph-rejected' | 'stage-task-returned' | 'stage-task-stopped'
                      | 'stage-task-superseded' | 'stage-merge-gate' | 'stage-checkpoint-opened' | 'stage-checkpoint-closed'
                      | 'stage-lens-reported' | 'stage-lens-blocked' | 'stage-round-ready-for-rulings'
                      | 'stage-finding-recurring' | 'stage-fix-packet-merged' | 'stage-slot-wait' | 'stage-main-tree-paused'
PipelineActivityKind += 'stage-task-merged' | 'stage-task-stopped' | 'stage-checkpoint-closed' | 'stage-review-round-closed'
```

Liaison receives none of the new signal kinds (`LIAISON_PIPELINE_SIGNAL_KINDS` at `M/pipeline-stage-helpers.ts:39` unchanged).

### Task file (orchestrator input)

SCHEMA: `quirky workstream stage tasks submit --file <path>` body; validated by `workstreamStageTasksSubmitParams` in `S/workstream-rpc-contract.ts`

```
{ tasks: TaskSpec[] }   // same TaskSpec as above; JSON or YAML file
```

### Capabilities

CONFIG: `S/pipeline-capability.ts`

```
WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY = 'workstream-pipelines-stage-kinds.v1'
WORKSTREAM_PIPELINES_PEER_TASKS_CAPABILITY  = 'workstream-pipelines-peer-tasks.v1'
```

## Contracts & interfaces

### Scoped worker (`M/scoped-worker-git.ts`, `M/scoped-worker.ts`)

Back-links: [The scheduling loop](logic.md#the-scheduling-loop), [Violations and the floor](logic.md#violations-and-the-floor)

CONTRACT: git primitives, all via `gitExecFileAsync`, all take `cwd`

```
addTaskWorktree(repoPath, worktreePath, branch, base): Promise<void>          // git worktree add -b <branch> <path> <base>
changedPaths(worktreePath, base): Promise<string[]>                           // diff --name-only -z --no-renames <base> ∪ ls-files --others --exclude-standard -z
auditedTreeHash(worktreePath, scratchIndexPath): Promise<string>              // read-tree HEAD; add -A; write-tree, all under GIT_INDEX_FILE
commitAudited(worktreePath, message, expectedTree): Promise<{ commit: string } | { error: 'tree-mismatch' | 'dirty-after-commit' }>
isClean(repoPath): Promise<boolean>; headOf(repoPath): Promise<string>
mergeNoFf(repoPath, branch): Promise<{ mergeCommit: string } | { error: 'conflict' }>   // aborts the merge on conflict
changedBetween(repoPath, from, to, paths): Promise<string[]>                  // diff --name-only <from> <to> -- <paths>
removeTaskWorktree(repoPath, worktreePath, branch | null): Promise<void>
pushBranch(repoPath, remote, branch): Promise<void>
```

CONTRACT: `ScopedWorker` (`M/scoped-worker.ts`)

```
dispatch(input: { ws, stage, memberKey, taskId, kind: 'task' | 'fix', base: string, scopeFiles, brief, cast, attempt }): Promise<TaskRunRecord>
evaluateReturn(record: TaskRunRecord, spec: { scopeFiles, acceptance, memberKey }): Promise<
  | { outcome: 'accepted'; treeHash: string; commit: string }
  | { outcome: 'head-moved' }
  | { outcome: 'scope-violation'; outside: string[] }
  | { outcome: 'acceptance-failed'; command: string; outputTail: string }
  | { outcome: 'tree-mismatch' }>
merge(record, memberKey): Promise<{ mergeCommit: string } | { error: 'main-tree-dirty' | 'main-tree-moved' | 'member-busy' | 'conflict' }>
```

- **Pre:** `base` equals the member's green commit at dispatch; no other running or accepted record holds a lock on any of `scopeFiles` (caller checks; `dispatch` re-checks and throws `scope_locked`).
- **Post (dispatch):** worktree at `<userData>/workstream-pipelines/<ws>/tasks/<taskId>-a<attempt>`, branch `quirky/<ws-short>/<taskId>-a<attempt>`, `headAtDispatch` recorded, session launched through `ctx.deps.launchWorker` with `readOnly: false`, `skillPointer` from the cast/skill, and a brief that states contract, acceptance, `scopeFiles` as a hard boundary, and "do not commit".
- **Post (evaluateReturn):** checks run strictly in the order head → scope → acceptance → commit. Acceptance commands run through `runShellCommand` in the worktree, results cached in `gateCache` keyed by the audited tree hash. A worker's text report is never written to the cache.
- **Post (merge):** precondition `headOf(main) === integrationHeadByMember[memberKey]`, `isClean(main)`, and `!isMemberBusy`; otherwise returns the error without touching the tree. On success the worktree is removed and `integrationHeadByMember` advances.
- **Invariant:** the committed tree always equals the audited tree; the main tree is never written except by `mergeNoFf`.
- **Errors:** `conflict` means a lock was violated; callers stop the record and wake the orchestrator, never resolve.

### Folder snapshot (`M/folder-snapshot.ts`)

Back-links: [Folder and remote members](logic.md#folder-and-remote-members)

CONTRACT:

```
snapshotFolder(path): Promise<Map<string, string>>       // relative path → sha256; honours a .gitignore if present, skips node_modules
diffSnapshots(before, after): string[]                    // changed, added, removed paths
```

Errors: unreadable files and broken symlinks are recorded as changed (audit fails closed); symlinks are hashed by target path, not followed; files over 50 MB are hashed by size and mtime.
Folder members: tasks run in place, one at a time per member (`degraded: 'folder'`), audited by `diffSnapshots` against `scopeFiles`; no worktree, retry or green-only merge.

### Gate execution (`M/pipeline-gate-commands.ts`, `M/pipeline-gate-cache.ts`, `M/pipeline-ci-gate.ts`, `S/pipeline-gate-selection.ts`)

Back-links: [The scheduling loop](logic.md#the-scheduling-loop), [A Review stage: entry, range and criteria](logic.md#a-review-stage-entry-range-and-criteria)

CONTRACT: selection (pure)

```
selectGate(input: { build: string | null; targetedTest: string | null; testGlob: string | null;
  acceptance: string[][]; ownedScope: string[]; changedPaths: string[]; testFilesAtHead: string[];
  grepHits: (token: string) => string[] }): { commands: string[]; unguarded: string[] }
```

Rules are SDD Step 7's `select_gate` verbatim: build; acceptance commands in task order, deduped; one `targetedTest` call with the sorted union of owned and guarded test files; tokens of a path are the path, its second component when it has ≥3, and its stem for `.ts/.tsx/.js/.mjs/.py` (except `index`, `__init__`). No test files → no targeted command, and the non-test paths go to `unguarded`.

CONTRACT: execution

```
runGateCommands(input: { repoPath, memberKey, commands: string[], ci: CiGateSpec | null, timeoutSeconds, head: string }): Promise<GateRecord>
lookupCache(run: PipelineRun, treeHash, command): GateCacheEntry | null
dispatchCiRun(input: { repoPath, remote, branch, head: string, ci: CiGateSpec, timeoutSeconds }): Promise<{ result: 'passed' | 'failed' | 'check-error'; runUrl: string | null; outputTail: string | null }>
```

- Local: each command through `runShellCommand` in the member's main tree under the member's `MemberGateLease`; exit 0 → passed, non-zero → failed, timeout/spawn error/126/127 → check-error (same mapping as `M/pipeline-gate-checks.ts:100-146`).
- CI: push the branch, then dispatch. GitHub: `COMMAND: gh workflow run <workflow> --ref <branch> -f <k>=<v>…`, then poll `COMMAND: gh run list --workflow <workflow> --branch <branch> --event workflow_dispatch --json databaseId,headSha,createdAt,status,conclusion,url` until a run with `headSha === head` created after dispatch reaches `status: completed`; `conclusion: success` → passed, `failure` → failed, anything else → check-error. GitLab: `COMMAND: glab ci run --branch <branch> --variables <k>:<v>` then `glab ci get --branch <branch> -F json` matched on `sha`. A run whose head differs from `head` is never accepted.
- Cache: every passed command records `gateCache[treeHash␀command]`; the Review entry gate and merge gates reuse a passed entry for the same committed clean tree (`git rev-parse HEAD^{tree}` with `isClean`).

### Task graph stage (`M/task-graph-ops.ts`, `M/task-graph-scheduler.ts`, `M/task-graph-checkpoints.ts`)

Back-links: [Submitting and amending the graph](logic.md#submitting-and-amending-the-graph), [The scheduling loop](logic.md#the-scheduling-loop), [Violations and the floor](logic.md#violations-and-the-floor), [Checkpoints](logic.md#checkpoints)

CONTRACT: ops (signature shape matches existing ops: `(ctx, id | undefined, params, caller: PipelineCaller)`)

```
submitTaskGraph(ctx, id, { stageId?, tasks }, caller): Promise<Workstream>
amendTaskGraph(ctx, id, { stageId?, add?: TaskSpec[], revise?: Partial<TaskSpec>[], reclassify?: { from, to, as: 'dependency' | 'ordering' }[] }, caller): Promise<Workstream>
taskAction(ctx, id, { stageId?, taskId, action: 'widen' | 'redispatch' | 'drop' | 'stop', addScope?: string[], contract?: string, reason: string }, caller): Promise<Workstream>
recordRework(ctx, id, { stageId?, checkpointId, taskId, supersede: true, reason }, caller): Promise<Workstream>
```

- **Pre:** caller is the verified orchestrator (`assertOrchestrator`); stage kind is `task-graph` and active.
- **submit:** validates with `validateTaskGraph` (`S/pipeline-task-graph-validation.ts`): non-empty unique ids; every field present; `memberKey` names a current member; no cycle over `dependsOn ∪ orderAfter`; every referenced id exists. Errors are thrown as `invalid_task_graph` with `{ taskId?, code, message }[]` (codes: `missing_field`, `unknown_member`, `cycle`, `unknown_dependency`, `duplicate_task_id`). On success: records created `pending`; `approval` is `pending` with a `graph-approval` decision when `requireGraphApproval`, else `not-required`; a dirty member blocks dispatch and wakes the orchestrator (`member_dirty_at_open`); signal `stage-graph-accepted` carries the shape summary (counts, critical path length, subjects, peak width vs width).
- **amend:** only `pending` tasks; each change appends an `amendments` entry; re-validated as above.
- **widen (the floor):** refused with `widen_locked` if any added path is in another running/accepted record's lock; refused with `widen_changed_on_green` if `changedBetween(main, record.base, greenByMember[member], addScope)` is non-empty. Otherwise scope is extended and the record returns to `pending` for redispatch from the current green commit.
- **drop:** the task and every transitive dependent become `dropped`; worktrees removed.
- **Invariant:** the four floor rules hold regardless of caller; there is no override parameter.
- **Errors (all task-graph and lens ops):** `caller_not_allowed` (not the orchestrator / bound session), `stage_not_active`, `wrong_stage_kind` (op does not apply to this stage's kind), `pipeline_run_changed` (run id changed between read and mutate), `task_not_found`, `task_not_pending` (amend of a non-pending task), plus the validation and floor codes above. Every refusal leaves state unchanged.

CONTRACT: scheduler

```
runPass(ctx, wsId, stageId): Promise<void>     // serialised per (wsId, stageId) with an in-flight set, like ctx.inFlightAdvances
```

Triggered by: session end/idle of a scoped-worker session (existing monitor events), a gate completion, a lens report, a ruling submission, a fix-packet return, a decision settlement on the stage. One pass, in order: (1) `evaluateReturn` for returned records, with one automatic retry on acceptance failure or BLOCKED/FAILED (fresh session, same worktree, failure in brief, new `headAtDispatch`); a second failure → `stopped`, signal `stage-task-stopped`; head-moved / scope-violation / tree-mismatch → `stopped` immediately and wake the orchestrator; (2) if each member's integration head equals its green commit, merge mergeable accepted records one at a time (mergeable = every dependency covered by a closed or skipped checkpoint and every rework ruling is merge-as-is); `main-tree-dirty`/`main-tree-moved` pauses dispatch and merges for the stage (`mainTreePaused: true` on `TaskGraphRunState`) and wakes the orchestrator with signal `stage-main-tree-paused`; the pause lifts on the next pass that finds the main tree clean and at its integration head, and if nothing else can run meanwhile the stall rule files `stage-stalled`; (3) one merge gate per member over the pass's merges, `selectGate` + `runGateCommands` with `mergeGateCi` when set; green advances `greenByMember`; red holds it and wakes the orchestrator; (4) open a checkpoint when the window holds a subject and fewer than `maxOpen` are open; (5) dispatch ready tasks by longest downstream path then plan order up to `width`, recording `waitingForSlotSince` for ready tasks left over; (6) if nothing is running, nothing is ready, no checkpoint is open, and tasks remain → `stage-stalled` decision. When every non-dropped task is merged and no checkpoint is open, run the final gate (build + that pass's acceptance + `fullSuite` + targeted selection over `stageStart..HEAD`); green → the stage passes through `finishStageGatePassed` and its handoff outputs include `taskContracts` (the submitted `TaskSpec[]` as JSON).

- `requestAdvance` on a task-graph stage returns `{ outcome: 'gate-failed' }` with reason `task_graph_incomplete` until that condition holds.

CONTRACT: checkpoints

```
openCheckpoint(ctx, wsId, stageId, window): Promise<void>
closeCheckpoint(ctx, wsId, stageId, checkpointId): Promise<void>
```

Subject = a task with a dependency-edge dependent. Window = previous checkpoint head (or stage start) to the green commit. Opens a lens round (`lens-round.ts`, depth `standard`) with `taskGraph.checkpoints.lenses`; adjudication and fix packets use the same ops as the Review stage's round, but executed by this module through the shared engine. At close: Quirky supersedes any held, running or accepted dependent whose `scopeFiles` intersect the fix diff (`by: 'quirky'`); orchestrator `recordRework` adds contract-based supersedes; all others get `merge-as-is`. Superseded records discard their branch and return to `pending` after close. A blocked checkpoint keeps its holds; unrelated tasks continue.

### Lens round and rulings ledger (`M/lens-round.ts`, `M/rulings-ledger.ts`)

Back-links: [A Review round](logic.md#a-review-round), [Decisions Locked](logic.md#decisions-locked)

CONTRACT:

```
startLensRound(ctx, input: { wsId, stageId, lenses: LensSpec[], round, mode, rangeBase, rangeHead, depth: 'standard' | 'deep', criteria: string, owner: 'review' | 'checkpoint', checkpointId?: string }): Promise<LensRoundRecord>
recordLensReport(ctx, id, { stageId?, report: LensReport }, caller): Promise<Workstream>
relaunchLens(ctx, id, { stageId?, lensId }, caller): Promise<Workstream>
submitRulings(ctx, id, { stageId?, rulings: Ruling[] }, caller): Promise<Workstream>
submitFixPackets(ctx, id, { stageId?, packets: FixPacketSpec[] }, caller): Promise<Workstream>
vetoRuling(ctx, id, { findingId }, caller): Promise<Workstream>       // user caller only (desktop)
dismissedFor(ws): LedgerEntry[]                                          // rejected entries, original ids
```

- Each lens launches as a read-only check session via `launchWorker({ readOnly: true, role: 'check', … })` with a brief containing: the lens prompt, depth, `idPrefix`, range `rangeBase..rangeHead`, the criteria verbatim, the dismissed list, and the closure-verification list (this lens's still-open accepted findings) in closure mode. The brief never contains implementer reports or orchestrator reasoning.
- Cast: each lens resolves `different-family` against every author of the range (existing author tracking); lenses may share a family.
- `recordLensReport` accepts only from the bound lens session (`caller.agentSessionId === lenses[lensId].sessionId`), refused with `verdict_from_author` for authors (reuse the check at `M/pipeline-verdict-ops.ts:~230`). `status: 'not-reviewable'`, `contestedCount > 0`, or `suppressedCount ≥ 0.9 × (findings + suppressed)` with `suppressedCount ≥ 3` mark the lens `blocked`.
- **Barrier:** the round is ready for rulings only when every lens is `reported`; then signal `stage-round-ready-for-rulings`. A blocked lens emits `stage-lens-blocked`; relaunches draw from `stage.limits.relaunches` and `relaunches-exhausted` follows when spent.
- `submitRulings` requires a ruling for every finding in the round; findings merge into the ledger by id (re-reports match their ledger entry and update `seenInRounds`).
- `submitFixPackets` requires every accepted finding in exactly one packet; packets with intersecting `scopeFiles` are rejected with `fix_packets_overlap`; packets dispatch as `ScopedWorker` kind `fix`, cast `fixers.cast` (review) or `implementerCast` (checkpoint), up to `fixers.width`, through the same evaluate/merge/fix-batch-gate path.
- `vetoRuling` marks the ledger entry and appends a follow-up packet request to the next batch; running work is untouched.

### Review stage (`M/review-stage-ops.ts`, `M/review-stage-exit.ts`)

Back-links: [A Review stage: entry, range and criteria](logic.md#a-review-stage-entry-range-and-criteria), [A Review stage's exit](logic.md#a-review-stages-exit)

CONTRACT:

```
openReviewStage(ctx, wsId, stageId): Promise<void>       // called from openStage for kind 'review'
evaluateReviewRound(ctx, wsId, stageId): Promise<void>   // after rulings and fix-batch gate
```

- Open: record `stageStartByMember`; round 1's range base is the merge-base of `workstream.branchBase` and HEAD per member (falls back to the stage-start commit when unresolvable — logic.md amendment 2026-12-11); run the entry gate on each changed member's clean HEAD, reusing `gateCache`; red → hold and wake the orchestrator; green → `startLensRound` round 1, `mode: 'full'`, `depth: 'deep'`, criteria = `taskContracts` input when an earlier stage produced it, else the logic/tech spec paths' contents and the previous non-skipped handoff note.
- Round exit: clean when the round was a review round, no accepted ledger entry for this stage has effective severity above `threshold` (effective = `ruling.effectiveSeverity ?? finding.severity`), and the latest gate is green → pass via `finishStageGatePassed`. A round with fix packets always opens another round.
- Closure: round ≥2 uses `rangeBase = previous round head` and `mode: 'closure'` unless any fix packet in the previous round was stopped for scope or amended, then `mode: 'full'` with `rangeBase = stageStart`.
- Recurring: a finding accepted in rounds r-2, r-1 and r (same category and location) emits `stage-finding-recurring` to the orchestrator.
- Cap: after round `roundCap` rulings, when not clean, file `round-cap`; floor applies when any open accepted entry is HIGH or CRITICAL (see Decisions).
- `requestAdvance` on a review stage returns `gate-failed` with reason `review_not_clean` until clean.

### Decisions

Back-links: [Violations and the floor](logic.md#violations-and-the-floor), [A Review stage's exit](logic.md#a-review-stages-exit)

| Kind                 | Options (flat)              | Outcome                                                                                                       | Floor                                                                                             |
| -------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `graph-approval`     | approve · stop              | approve → `approval: 'approved'`, run a pass                                                                  | required stage only                                                                               |
| `stage-stalled`      | retry · drop · stop         | retry → orchestrator re-plans (signal); drop → drop the blocking task and dependents; stop → pipeline stopped | required stage only                                                                               |
| `round-cap` (review) | more rounds · accept · stop | existing outcome mapping                                                                                      | **always** when an open accepted entry is HIGH or CRITICAL, plus the existing required-stage rule |

`stageDecisionFloor` (`S/pipeline-stage-rules.ts:330`) gains an input `openSeverity: Severity | null`; `buildStageDecisionQuestion` gains copy for the two new kinds. Findings and rulings never go into `options`; decisions carry them in `stage` meta only.

### RPC and CLI

Back-links: [What the orchestrator, the liaison and older clients see](logic.md#what-the-orchestrator-the-liaison-and-older-clients-see)

CONTRACT: methods (`S/workstream-rpc-contract.ts`, handlers in `pipelines.ts`, permission `'workspace'`)

```
workstream.stageTasksSubmit   { id?, stageId?, tasks: TaskSpec[] }                         -> { workstream }   orchestrator
workstream.stageTasksAmend    { id?, stageId?, add?, revise?, reclassify? }               -> { workstream }   orchestrator
workstream.stageTaskAction    { id?, stageId?, taskId, action, addScope?, contract?, reason } -> { workstream } orchestrator
workstream.stageRework        { id?, stageId?, checkpointId, taskId, reason }             -> { workstream }   orchestrator
workstream.stageLensReport    { id?, stageId?, report: LensReport }                       -> { workstream }   bound lens session
workstream.stageLensRelaunch  { id?, stageId?, lensId }                                   -> { workstream }   orchestrator
workstream.stageRulings       { id?, stageId?, rulings: Ruling[] }                        -> { workstream }   orchestrator
workstream.stageFixPackets    { id?, stageId?, packets: FixPacketSpec[] }                 -> { workstream }   orchestrator
workstream.stageVeto          { id, findingId }                                           -> { workstream }   user (desktop transport)
pipeline.scopedWorkerOp       { workspaceKey, op, args }                                  -> op result        peer only (assertPeerGateCaller)
```

CLI verbs (`specs.ts` + `stage-handlers.ts`), each requiring `WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY` in `requireStageCapabilities`:

COMMAND:

```
quirky workstream stage tasks submit --file <path> [--stage <id>]
quirky workstream stage tasks amend --file <path> [--stage <id>]
quirky workstream stage task <widen|redispatch|drop|stop> --task <id> --reason <text> [--add-scope <path>...] [--contract-file <path>]
quirky workstream stage rework --checkpoint <id> --task <id> --reason <text>
quirky workstream stage lens-report --file <path>
quirky workstream stage lens-relaunch --lens <id>
quirky workstream stage rulings --file <path>
quirky workstream stage fix-packets --file <path>
```

Preload: `workstreams.stageVeto(params)` and `workstreams.stageTasksApprove` is not needed (graph approval is a decision). Mobile calls nothing new.

### Remote peer (`M/scoped-worker-peer.ts`)

Back-links: [Folder and remote members](logic.md#folder-and-remote-members)

CONTRACT:

```
pipeline.scopedWorkerOp op ∈ 'fork' | 'changed-paths' | 'audited-tree' | 'run-acceptance' | 'commit' | 'merge' | 'run-gate' | 'cleanup' | 'head'
```

Each op calls the same `scoped-worker-git.ts` / `pipeline-gate-commands.ts` function on the peer with the peer's own member path, and returns its result. The workstream host probes `WORKSTREAM_PIPELINES_PEER_TASKS_CAPABILITY` (15 s cache, as `M/pipeline-gate-peer.ts:376-388`); without it, the member's tasks run serially under the orchestrator with `degraded: 'remote-serial'`: Quirky dispatches one task at a time as a terminal worker on the existing branch and records status, with no audit, merge or gate.

### Canvas, stage sheets and mobile

Back-links: [Screens](logic.md#screens)

- **Add stage menu.** `PipelineCanvas` prop `onAddStage: () => void` becomes `onAddStage: (kind: 'standard' | 'task-graph' | 'review' | 'sdd-preset') => void`; the button becomes a `DropdownMenu` (shadcn primitive in `src/renderer/src/components/ui/dropdown-menu.tsx`). `pipeline-library-draft.ts` gains `createStageOfKind(kind, stages)` and `createSddPresetStages(stages)` (Task graph then Review, review `inputs` referencing the task-graph stage's `taskContracts` output, unique ids via `uniqueStageId`).
- **Popover tabs.** `POPOVER_TABS` is filtered by kind: standard keeps today's seven; task-graph shows `instructions, tasks, checkpoints, handoff, skip, limits`; review shows `instructions, lenses, exit, handoff, skip, limits`. New tab components follow the `{ stage, issues, onChange }` controlled pattern of `StageEditorRoundsTab` (`P/StageEditorRoundsTab.tsx:96`). `LensListEditor` is shared by `StageEditorLensesTab` and `StageEditorCheckpointsTab`. The Exit tab holds threshold, round cap, closure switch and the fixers block, as in the mock's exit-tab state.
- **Canvas node.** `PipelineCanvasStageNode` adds branches for `task-graph` (subtitle: width, checkpoints on/off, final-gate CI) and `review` (lens count, threshold, cap).
- **Stage sheet.** `StageTaskGraphCard({ summary })` and `StageReviewRoundCard({ summary })` render after `StageRoundsCard` in `StageDetailSheet`. Status badges reuse the badge-config pattern in `F/StageDetailGateRounds.tsx` and STYLEGUIDE status tokens (`--agent-working` running, `--agent-question` held/waiting, `--agent-done` merged/green, `--agent-failed` stopped); degraded banner uses the `F/dashboard/PipelineCard.tsx:~382` recipe. The veto button calls `workstreams.stageVeto`.
- **Mobile.** `StageProgressSheet` (RN `Modal`, read-only) shows the task list and findings digest from `pipelineRun.stages[current]`; `WorkstreamStatusSummary` adds counts (`5 merged · 2 running · 1 held · 1 stopped` / `3 of 3 lenses reported · 1 HIGH open`). Decisions render through the existing flat-options path (`WorkstreamDashboardScreen.tsx:175`). Strings stay inline English, matching current mobile.

## DO-NOT-CHANGE fences

Back-links: [Key decisions](logic.md#key-decisions--rationale)

- `recordVerdict` (`M/pipeline-verdict-ops.ts:137`) and `planRoundAndRelaunch` (`M/pipeline-launch-ops.ts:47`) behaviour for **standard** stages. Reason: existing pipelines and their tests depend on one verdict per member per round; the new kinds use `lens-round.ts` instead of widening this path.
- `StageVerdict` shape (`S/workstream-pipeline-types.ts:152`) and `findingsSignature` (`S/pipeline-stage-rules.ts:362`). Reason: persisted in existing workstream records and compared on recovery (`M/pipeline-reconcile.ts:205`).
- Decision `options` stay flat `DecisionOption[]` (`S/workstream-decision-types.ts:47`). Reason: older desktop clients and mobile render options without a custom picker.
- `LIAISON_PIPELINE_SIGNAL_KINDS` (`M/pipeline-stage-helpers.ts:39`). Reason: the liaison receives milestones and decisions only; mid-stage task and lens noise stays with the orchestrator.
- The SDD skill under the quirk plugin. Reason: the logic spec keeps it unchanged; a task-graph stage refuses it instead.

## Always / Ask / Never

Back-links: [Decisions Locked](logic.md#decisions-locked)

**Always**

- Run every git call through `gitExecFileAsync`, every shell command through `runShellCommand`, every `gh`/`glab` call through their wrappers.
- Persist state only inside `workstreams.mutate`, re-validating run id and stage state in the draft; run side effects after commit.
- Add every new enum value to the types union, the `*_VALUES` list, `hostUnionArms` where applicable, and `DEDUPED_PIPELINE_SIGNAL_KINDS`.
- Add every new UI string to all six `locales-pipelines` files.
- Gate every new RPC and CLI verb on `WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY`, and every remote task op on `WORKSTREAM_PIPELINES_PEER_TASKS_CAPABILITY`.
- Validation: a `task-graph` or `review` stage requires its config, `rounds: null`, and `gate.kind === 'orchestrator'` (the engine owns the pass condition); it is exempt from `missing_instructions`. A `task-graph` stage whose `skill` ends in `subagent-driven-development` fails with `sdd_skill_in_task_graph`.

**Ask** (implementer's choice, note it in the PR)

- Worktree root and branch-name format beyond the stated pattern.
- Polling interval and backoff for CI runs (bounded by `timeoutSeconds`).
- Whether `StageProgressSheet` is one sheet with two sections or two sheets.

**Never**

- Let a worker commit; let any tree other than the audited one be committed; merge onto a dirty or moved main tree; resolve a merge conflict.
- Accept a CI run whose head SHA differs from the gate's head.
- Put implementer reports or orchestrator reasoning into a lens brief.
- Run tests, typechecks, lint or builds on the developer's Mac while building this; CI only (AGENTS.md).

## Cross-cutting

Back-links: [What the orchestrator, the liaison and older clients see](logic.md#what-the-orchestrator-the-liaison-and-older-clients-see), [Folder and remote members](logic.md#folder-and-remote-members)

- **Mixed versions.** Run-state additions are loose and optional, so older builds keep them on round-trip. An older client shows new activity as `milestone` (`projectActivityForWire`) and new decisions with flat options. A host without `workstream-pipelines-stage-kinds.v1` refuses to apply a pipeline containing `task-graph` or `review` kinds (`stage_kind_unsupported`).
- **Restart.** On startup `M/pipeline-reconcile.ts` marks every `running` scoped-worker record whose session is gone as returned (evaluated on the next pass) and every `running` gate as `check-error` (reason `interrupted-by-restart`).
- **Security.** Acceptance and gate commands come only from the submitted task file or the stage definition; peer ops run only those, as `pipeline.runGateCheck` does. Lens sessions are read-only.
- **Cleanup.** Task worktrees are removed on accept-and-merge, supersede, drop and pipeline stop; stopped tasks keep theirs until the stage ends.

## Testing strategy

Back-links: [Behavior & scenarios](logic.md#behavior--scenarios)

All tests run on CI (`pr.yml`), never locally. Vitest, using `createHarness` (`M/pipeline-test-harness.ts:55`) and fixtures (`M/pipeline-test-fixtures.ts`) for main; happy-dom + `createTestStore` for renderer.

| Test file                                                                 | Must cover                                                                                                                         |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `S/pipeline-task-graph-validation.test.ts`                                | each error code; cycle over mixed edges                                                                                            |
| `S/pipeline-gate-selection.test.ts`                                       | token rules, dedupe order, no-test-files → unguarded                                                                               |
| `S/workstream-pipeline-schema.test.ts` (extend)                           | strict rejects unknown keys in new configs; loose round-trips them                                                                 |
| `S/pipeline-validation.test.ts` (extend)                                  | kind rules, `sdd_skill_in_task_graph`, tab routing                                                                                 |
| `M/scoped-worker-git.test.ts`                                             | real temp repo: audited tree equals commit tree; untracked out-of-scope caught; conflict aborts                                    |
| `M/task-graph-scheduler.test.ts`                                          | SC-1 shape (dispatch order, slot wait, checkpoint hold, merge-as-is), retry once then stop, stalled decision, red gate holds green |
| `M/task-graph-ops.test.ts`                                                | SC-2 widen accepted, SC-3 widen refused (both floor reasons), drop cascade                                                         |
| `M/task-graph-checkpoints.test.ts`                                        | SC-5 supersede by overlap and by orchestrator ruling                                                                               |
| `M/lens-round.test.ts`                                                    | barrier, SC-6 blocked lens and relaunch, suppression rule, author refusal                                                          |
| `M/review-stage-exit.test.ts`                                             | threshold with effective severity, closure vs full, recurring signal, SC-7 floor cap                                               |
| `M/pipeline-ci-gate.test.ts`                                              | head-SHA matching, conclusion mapping, timeout → check-error (fake `ghExecFileAsync`)                                              |
| `M/folder-snapshot.test.ts`                                               | SC-9 out-of-scope detection                                                                                                        |
| `S/workstream-activity-wire.test.ts` (extend)                             | SC-11 new kinds project to `milestone`                                                                                             |
| `src/cli/fork-workstreams/stage-handlers.test.ts` (extend)                | each new verb maps to its method and checks the capability                                                                         |
| `F/StageTaskGraphCard.test.tsx`, `F/StageReviewRoundCard.test.tsx`        | Screens rows for Task graph and Review sheets (every state)                                                                        |
| `P/PipelinesSettingsSection.test.tsx` (extend)                            | Add stage menu kinds, SDD preset inserts two stages with wired inputs                                                              |
| `mobile/src/fork-workstreams/WorkstreamDashboardScreen.test.tsx` (extend) | SC-10 read-only lists and decision answer                                                                                          |

Acceptance bar: every Screens row in [logic.md](logic.md#screens) has a renderer test asserting its state; the parity table's Quirky-enforced rows each map to at least one main test above.

## Non-goals

Back-links: [Scope & non-goals](logic.md#scope--non-goals)

- Reusing the orchestration runtime's task DAG (`src/main/runtime/orchestration`): the task graph lives in `StageRunState` so it persists with the pipeline run and needs no second store.
- Changing `recordVerdict` for standard stages, or giving standard Review-mode stages lenses.
- Mobile i18n, mobile vetoes, mobile graph edits.
- GitLab MR or GitHub PR creation; CI gates dispatch workflows only.
- The slow-suite advisory.

## Amendments

- 2026-12-10: removed the `main-tree-contaminated` decision kind. The logic spec locks "wake the orchestrator" for main-tree writes ([Decisions Locked](logic.md#decisions-locked)); the stage now pauses merges, wakes the orchestrator, and relies on `stage-stalled` when nothing can run.
