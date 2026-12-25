# Issue workflows: tech spec

**Status:** Draft 2026-12-11, revised the same day after a peer review (Astra), the owner's decisions, and the tech-spec reviewer's 13 issues. Complexity gate: crosses main, renderer, CLI and mobile, and the owner asked for a tech spec.

Logic spec: [logic.md](./logic.md). Mock: [mock/screens.md](./mock/screens.md). Launcher it builds on: [one-off pipeline runs tech spec](../2026-12-09-one-off-pipeline-runs/tech.md).

Paths are relative to the repo root. Line numbers are from the tree at `3cc3a8d775` and drift, so find the symbol rather than trusting the number.

The owner's 2026-12-11 amendments to the logic spec are the contract here: a stuck pipeline shows as Needs attention and keeps its slot, a skipped match does not use up the automatic run, workflows can be archived, every CLI caller is treated as an agent, and the launcher choices listed under [Launching and reconciling](#launching-and-reconciling) are accepted. The last three questions were settled the same day (see [Open questions for the logic spec](#open-questions-for-the-logic-spec)).

## Decisions on the deferred items

Back-link: [Deferred Ideas](./logic.md#deferred-ideas). Each row is settled in the section it names.

| #   | Item                        | Decision                                                                                                                                                                                                                                                                                                 | Section                                                                             |
| --- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1   | Recording issue changes     | Extend the write scope. Detection runs inside the issue write's own transaction, so no outbox and no cursor. A change that cannot be detected inline is logged with its full before and after facts and replayed in order.                                                                               | [Recording changes and detecting matches](#recording-changes-and-detecting-matches) |
| 2   | Merge tracking              | A `workflow_branch_guards` row per held run, built from `filedBy` (repo, branch, commit), probed by the engine through the hosted-review lookup and a bounded `merge-base --is-ancestor`. Worktree links and the PR linker are not used.                                                                 | [Branch guard](#branch-guard)                                                       |
| 3   | Launch reconciliation       | Intent, effect, acknowledge. Each launcher stores the step key on what it creates and enforces it inside its own lock, so a repeated launch returns the same resource. A launch whose effect is unknown stays `reconciling` and keeps its slot. Issue actions commit with their step in one transaction. | [Launching and reconciling](#launching-and-reconciling)                             |
| 4   | Waking waits and completion | Push where a multi-listener event exists (`WorkstreamService.onChanged`, the PR refresh observer, a new bot item-closed listener), and the tick polls the same state as the fallback.                                                                                                                    | [Waits, completion and the tick](#waits-completion-and-the-tick)                    |
| 5   | Workflow file storage       | Revisions live in `issues.db`. The YAML file under `<profile>/issues/workflows/<project-dir>/` is the editable copy of the live revision. Enabled state and order are not in the file.                                                                                                                   | [Workflow files and revisions](#workflow-files-and-revisions)                       |
| 6   | CLI                         | `quirky issue workflow …` as nested specs. Every CLI caller is an agent for the review rule; a person is a caller whose transport proves it (`hasUserTransportProvenance`).                                                                                                                              | [CLI](#cli)                                                                         |
| 7   | Shared components           | Extract the viewport, pill, node box, inspector shell and YAML editor into `components/flow-canvas/`. Layout and nodes stay per feature, because the pipeline layout is a single row.                                                                                                                    | [Renderer](#renderer)                                                               |

## Architecture

Back-links: [Conceptual model](./logic.md#conceptual-model), [Data flow](./logic.md#data-flow).

The engine is a set of modules under `src/main/issues/workflows/` that share the issues database and its write transaction. Six layers:

1. **Shared contract** (`src/shared/issues/workflows/`, `src/shared/rpc-contract/issue-workflows-params.ts`): the workflow definition and YAML codec, validation, the trigger matcher, run and step wire types, the capability constant and RPC schemas.
2. **Store** (`src/main/issues/`): schema version 2, the extended write scope, and two new issue columns the time conditions need.
3. **Engine** (`src/main/issues/workflows/`): detection, the run interpreter, start-work gates, launch reconciliation, waits, the branch guard, the tick, and the file store.
4. **Launchers** (`src/main/fork-workstreams/`, `src/main/bots/`, `src/main/runtime/workspaces/`): each gains an origin field and a lookup. The engine reaches them through ports, so it stays Electron-free like `IssuesService` (`src/main/issues/issues-service.ts:92`).
5. **RPC and CLI** (`src/main/runtime/rpc/methods/issue-workflows.ts`, `src/cli/specs/issue-workflow.ts`, `src/cli/handlers/issue-workflow.ts`).
6. **Clients**: the desktop Automation view, editor, run view and banner, and the mobile Needs you section.

The engine starts in two steps, because the issues service is built in the runtime constructor and the launchers much later:

- **Core, with the service.** `QuirkyRuntimeWithIssues` builds `IssuesService` in its constructor (`src/main/runtime/quirky-runtime-issues.ts:41-54`). The engine core is built there too and registers the detection hook, so no issue write is ever missed.
- **Ports and tick, at startup.** `startIssueWorkflows(runtime, store, { isServeMode })` runs in `initializeMainProcessRuntime` (`src/main/startup/main-process-runtime-service.ts:68`) after `startBots` (`:177-181`). That function runs for the desktop app and for `quirky serve` alike; serve is the same process with `state.isServeMode` set (`src/main/startup/main-process-preflight.ts:156`). It binds the launcher ports, runs the first tick and stops on `app.once('will-quit', …)`, as `startNeedsYouSources` does (`:170-171`).

Until the ports are bound, runs are created but do not advance.

Key libraries: `node:sqlite` through `src/main/sqlite/sync-database` (WAL, `scoped-sqlite-database.ts:141`), `yaml` ^2.9.1 (`package.json:220`), zod, `@monaco-editor/react` (`package.json:236`), `@dnd-kit/sortable` (`package.json:231`).

## Code references

### Files to create

| Path                                                                                                                                                          | Holds                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `src/shared/issues/workflows/workflow-types.ts`                                                                                                               | `WorkflowDefinition` and step types        |
| `src/shared/issues/workflows/workflow-yaml.ts`                                                                                                                | parse, serialize, comment-preserving patch |
| `src/shared/issues/workflows/workflow-validation.ts`                                                                                                          | graph and reference checks                 |
| `src/shared/issues/workflows/workflow-trigger-match.ts`                                                                                                       | `matchesCriteria`, `matchesTrigger`        |
| `src/shared/issues/workflows/workflow-location-glob.ts`                                                                                                       | the location glob matcher                  |
| `src/shared/issues/workflows/workflow-run-types.ts`                                                                                                           | run, step, plan, event wire types          |
| `src/shared/issues/workflows/workflow-starters.ts`                                                                                                            | the three starter templates                |
| `src/shared/issues/workflows/workflow-capability.ts`                                                                                                          | the capability constant                    |
| `src/shared/rpc-contract/issue-workflows-params.ts`                                                                                                           | method names and zod schemas               |
| `src/main/issues/workflows/workflow-engine.ts`                                                                                                                | `IssueWorkflowEngine` facade, pump         |
| `src/main/issues/workflows/workflow-detection.ts`                                                                                                             | the after-write hook                       |
| `src/main/issues/workflows/workflow-run-store.ts`                                                                                                             | SQL for runs, steps, events                |
| `src/main/issues/workflows/workflow-run-advance.ts`                                                                                                           | the step interpreter                       |
| `src/main/issues/workflows/workflow-start-gates.ts`                                                                                                           | approval, caps, re-check                   |
| `src/main/issues/workflows/workflow-plan.ts`                                                                                                                  | plan resolution, pipeline snapshots        |
| `src/main/issues/workflows/workflow-launch-ports.ts`                                                                                                          | launcher port types                        |
| `src/main/issues/workflows/workflow-launch-reconcile.ts`                                                                                                      | intent, lookup, adopt                      |
| `src/main/issues/workflows/workflow-waits.ts`                                                                                                                 | wait evaluation                            |
| `src/main/issues/workflows/workflow-branch-guard.ts`                                                                                                          | guard rows and probes                      |
| `src/main/issues/workflows/workflow-tick.ts`                                                                                                                  | the periodic tick                          |
| `src/main/issues/workflows/workflow-revisions.ts`                                                                                                             | revision rows, review                      |
| `src/main/issues/workflows/workflow-file-store.ts`                                                                                                            | files and `fs.watch`                       |
| `src/main/issues/workflows/workflow-dry-run.ts`                                                                                                               | Test workflow                              |
| `src/main/issues/workflows/workflow-attention.ts`                                                                                                             | Needs you items and Notify                 |
| `src/main/issues/workflows/workflow-registration.ts`                                                                                                          | `startIssueWorkflows`, runtime ports       |
| `src/main/runtime/rpc/methods/issue-workflows.ts`                                                                                                             | `ISSUE_WORKFLOW_METHODS`                   |
| `src/cli/specs/issue-workflow.ts`, `src/cli/handlers/issue-workflow.ts`, `src/cli/handlers/issue-workflow-format.ts`                                          | CLI                                        |
| `src/renderer/src/components/flow-canvas/*`                                                                                                                   | shared editor parts                        |
| `src/renderer/src/components/issues/workflows/*`                                                                                                              | Automation view, editor, run view, banner  |
| `src/renderer/src/store/slices/issue-workflows.ts`, `src/renderer/src/runtime/runtime-issue-workflows-client.ts`, `src/preload/api/issue-workflows-bridge.ts` | renderer state and transport               |
| `mobile/src/needs-you/NeedsYouWorkflowApprovals.tsx`                                                                                                          | the mobile section                         |

### Files to modify

| Path                                                                                                                                                                                | Symbol                                                          | Change                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `src/main/issues/issue-store-schema.ts:3,131`                                                                                                                                       | `ISSUES_DATABASE_SCHEMA_VERSION`, `ISSUES_DATABASE_MIGRATIONS`  | version 2, one appended SQL string                                     |
| `src/main/issues/issue-store.ts:13-17,65`                                                                                                                                           | `IssueWriteScope`, `IssueStore.write`                           | origin, `noteIssue`, after-write hook                                  |
| `src/main/issues/issues-service.ts:376`                                                                                                                                             | `commit`                                                        | pass origin; pump the engine after listeners                           |
| `src/main/issues/issues-writes.ts:64,96,140`                                                                                                                                        | `insertIssueRow`, `patchIssueRow`, `touchIssueRow`              | call `noteIssue`; maintain the two new columns                         |
| `src/main/issues/issues-labels-views.ts:54`                                                                                                                                         | `replaceIssueLabels`                                            | call `noteIssue`                                                       |
| `src/main/issues/issues-claim.ts:22,43,72`                                                                                                                                          | `beginWork`, `claimNextReady`, `startWorkOnIssue`               | take or consume the issue work reservation                             |
| `src/renderer/src/components/issues/issue-start-work-actions.ts:55-140`                                                                                                             | the three start functions                                       | reserve before launching, release on failure                           |
| `src/shared/rpc-contract/issues-params.ts:16,185`                                                                                                                                   | `ISSUES_RPC_METHOD`, `IssueStartWorkInputSchema`                | `issues.reserveStart`, `issues.releaseStart`; optional `reservationId` |
| `src/main/issues/issues-projects.ts:226`                                                                                                                                            | `REKEYED_TABLES`                                                | add `workflows`, `workflow_runs`, `workflow_events`                    |
| `src/main/issues/issues-activity.ts:82`                                                                                                                                             | `readActivity`                                                  | merge `workflow_events` rows as `type: 'workflow'`                     |
| `src/main/issues/issues-triage.ts:144`                                                                                                                                              | `buildSummary`                                                  | add `workflowPendingCount`                                             |
| `src/shared/issues/issue-types.ts:123-132,204`                                                                                                                                      | `IssueActivity['type']`, `IssueSummary`                         | add `'workflow'`; add the count                                        |
| `src/main/runtime/quirky-runtime-issues.ts:41-54,142`                                                                                                                               | constructor, `observeIssuePullRequest`                          | build the engine core; forward PR observations                         |
| `src/main/startup/main-process-runtime-service.ts:177-181`                                                                                                                          | after `startBots`                                               | call `startIssueWorkflows`                                             |
| `src/shared/protocol-version.ts:217`                                                                                                                                                | `RUNTIME_CAPABILITIES`                                          | add the capability after `'issues.v1'`                                 |
| `src/main/fork-workstreams/workstream-one-off-create.ts:32,143`                                                                                                                     | `OneOffCreateInput`, `createOneOffRun`                          | `origin`, `pinnedDefinition`                                           |
| `src/main/fork-workstreams/workstream-lifecycle.ts:69,88`                                                                                                                           | `create`, `createLocked`                                        | `origin`, `pinnedDefinition`                                           |
| `src/main/fork-workstreams/pipeline-apply-ops.ts:43`                                                                                                                                | `applyPipeline`                                                 | accept a pinned definition from internal callers                       |
| `src/main/fork-workstreams/workstream-service.ts:387`                                                                                                                               | `addTodo`                                                       | `origin`                                                               |
| `src/main/fork-workstreams/workstream-one-off-runs.ts`                                                                                                                              | `WorkstreamOneOffRuns`                                          | `findByOrigin`, `resumeCreate`                                         |
| `src/main/fork-workstreams/pipeline-registration.ts:288-301`                                                                                                                        | `validatePipelineBeforeCreate`, `onPipelineApplyOnCreate`       | validate and apply a pinned definition when one is given               |
| `src/shared/fork-workstreams/workstream-types.ts:46,132,155,255` and `workstream-schema.ts:110,136`                                                                                 | `Todo`, `OneOffStarter`, `Workstream`, `WorkstreamCreateParams` | `origin` fields; starter kind `'workflow'`                             |
| `src/main/bots/bot-runtime.ts:127`, `bot-store.ts:224`, `bot-database.ts:8`                                                                                                         | `closeItem`, `openItem`, schema version                         | host-opened items with an external key; close listener; bots schema 4  |
| `src/main/runtime/rpc/methods/needs-you.ts:306-318`                                                                                                                                 | `needsYou.answer`                                               | route workflow approvals to the engine                                 |
| `src/shared/avatar/avatar-hold-keys.ts:4,68,141`                                                                                                                                    | `ParsedHoldKey`, `parseHoldKey`, `holdKeyOf`                    | kind `'issue-workflow'`                                                |
| `src/main/runtime/rpc/methods/index.ts:78,112`                                                                                                                                      | registry                                                        | add `ISSUE_WORKFLOW_METHODS`                                           |
| `src/cli/specs/index.ts:31,92`, `src/cli/handler-group-manifest.ts:164-175`                                                                                                         | spec list, `issue` group keys                                   | add the workflow specs and keys                                        |
| `src/renderer/src/components/settings/pipelines/PipelineCanvas.tsx`, `PipelineCanvasStageNode.tsx`, `PipelineYamlEditor.tsx`, `StageEditorPopover.tsx`, `pipeline-canvas-layout.ts` | see [Renderer](#renderer)                                       | move generic parts out; behaviour unchanged                            |
| `src/renderer/src/components/issues/IssuesViewsSidebar.tsx:146-150`                                                                                                                 | view rows                                                       | Automation row after Decisions                                         |
| `src/renderer/src/store/slices/issues.ts:31`                                                                                                                                        | `IssuesMainView`                                                | add `'automation'`                                                     |
| `src/renderer/src/components/issues/IssuesWorkspace.tsx:82-86,167,179,239-248`                                                                                                      | main-view branches                                              | render the Automation view                                             |
| `src/renderer/src/components/issues/IssueSidePane.tsx:94-96`                                                                                                                        | after `</header>`                                               | mount the banner                                                       |
| `src/renderer/src/components/issues/IssuePropertiesRail.tsx:271`                                                                                                                    | beside Start work                                               | Run workflow…                                                          |
| `src/renderer/src/components/issues/IssueActivityFeed.tsx:25`                                                                                                                       | `changeText`                                                    | case `'workflow'`                                                      |
| `mobile/src/needs-you/NeedsYouSections.tsx`, `needs-you-view.ts:36-68`                                                                                                              | sections, `NeedsYouView`                                        | Workflow approvals section                                             |
| `skills/quirky-issues/SKILL.md`                                                                                                                                                     | CLI guide                                                       | document the commands, then regenerate the bundled guide               |

## Data models

### Workflow definition and YAML

Back-links: [Workflows and editor](./logic.md#workflows-and-editor), [Rule criteria and triggers](./logic.md#rule-criteria-and-triggers), [SC-38](./logic.md#editing-workflows), [SC-39](./logic.md#editing-workflows).

SCHEMA: `src/shared/issues/workflows/workflow-types.ts`

```
type StepRef = string                      // a step id, or the reserved word 'end'
type Approval = 'ask' | 'auto'

type IssueCriteria = {
  kind?: IssueKind[]
  priority?: IssuePriority[]
  status?: IssueStatus[]
  labelsAny?: string[]
  labelsAll?: string[]
  labelsNone?: string[]
  filedBy?: ('human' | 'agent')[]          // 'agent' covers kind 'agent' and 'unknown-agent'
  location?: string                        // glob over IssueLocation.path
}

type WorkflowTrigger = {
  type: 'issue'                            // the only value v1 accepts; the field is what later triggers extend
  match: IssueCriteria
  untouchedDays?: number                   // 1..365
  inStatusDays?: number                    // 1..365
  acceptAutomationFiled: boolean           // default false
}

type StartWorkStep =
  | { type: 'action'; action: 'worktree_run'; pipeline?: string; repo?: string; base?: string
      orchestrator?: string; approval?: Approval; done: StepRef; failed?: StepRef }
  | { type: 'action'; action: 'new_workstream'; pipeline?: string; repo?: string; base?: string
      orchestrator?: string; approval?: Approval; done: StepRef; failed?: StepRef }
  | { type: 'action'; action: 'feed_workstream'; workstream: string; done: StepRef; failed?: StepRef }
  | { type: 'action'; action: 'hand_to_bot'; bot: string; approval?: Approval; done: StepRef; failed?: StepRef }

type WorkflowStep =
  | { type: 'condition'; when: IssueCriteria; yes: StepRef; no: StepRef }
  | StartWorkStep
  | { type: 'wait'; for: 'pr_merged' | 'branch_merged' | 'approval' | 'days'; days?: number
      timeout: string; met: StepRef; notMet?: StepRef }       // timeout '<n>d' or '<n>h', default '7d'
  | { type: 'issue_action'; comment?: string
      set?: { status?: IssueStatus; priority?: IssuePriority; kind?: IssueKind; addLabels?: string[]; removeLabels?: string[] }
      file?: { kind: IssueKind; title: string; description?: string; priority?: IssuePriority; labels?: string[] }
      relate?: { relation: IssueRelationKind; to: 'filed' }    // relates the issue to the one this step filed
      next: StepRef; failed?: StepRef }
  | { type: 'notify'; to: ('desktop' | 'mobile')[]; text?: string; next: StepRef }

type WorkflowDefinition = {
  id: string                               // slug; equals the file name without .yaml
  name: string
  claimsIssue: boolean                     // false is "also runs"
  approval: Approval                       // default 'ask'
  maxActive: number                        // 1..20, default 1
  trigger: WorkflowTrigger
  start: StepRef
  steps: Record<string, WorkflowStep>
}
```

- YAML keys are the snake_case forms the mock shows: `claims_issue`, `max_active`, `accept_automation_filed`, `untouched_days`, `in_status_days`, `labels_any`, `not_met`. A step's kind is the one key it has among `condition`, `action`, `wait`, `issue_action`, `notify`.
- `feed_workstream` has no `approval` field, because feeding a workstream always asks ([What the action creates](./logic.md#what-the-action-creates)). The workflow's `approval: auto` does not apply to it.
- `pipeline` omitted means the default pipeline for the issue's kind, resolved the way `resolvePipelineSelection` does for the Run pipeline dialog (`src/renderer/src/components/fork-workstreams/ChangePipelineDialog.tsx:32`). Move that function to `src/shared/fork-workstreams/` so main can call it.
- `repo` and `base` omitted is valid when the project has one source repo (`Project.sourceRepoIds`, `src/shared/project-types.ts:17`). The base then comes from `resolveDefaultBaseRefViaExec` (`src/shared/git-default-base-ref.ts:13`).
- **Folder projects are the exception.** A folder project has no source repos (`projectIdentityFor` returns `sourceRepoIds: []` for a folder, `src/main/issues/issue-project-resolution.ts:34-45`). There `repo` and `base` must be omitted on `worktree_run`, and setting either is a `schema` problem ("A folder project has no repo or base"). `repo_required` is never raised for a folder project's `worktree_run`. `new_workstream` in a folder project still needs an explicit `repo`, because a workstream creates worktrees.

REGEX: slug, the same pattern pipelines use (`src/shared/fork-workstreams/pipeline-yaml.ts:66-79`)

```
^[a-z0-9][a-z0-9_-]{0,63}$
```

REGEX: template tokens allowed in `comment`, `file.title`, `file.description` and `notify.text`; any other `{{…}}` is a validation problem

```
\{\{\s*(issue\.(id|title|kind|priority)|run\.pr|step\.error|workflow\.name)\s*\}\}
```

CONTRACT: `src/shared/issues/workflows/workflow-yaml.ts`

```
parseWorkflowYaml(id: string, rawYaml: string): { definition: WorkflowDefinition | null; problems: WorkflowProblem[] }
serializeWorkflow(definition: WorkflowDefinition): string
applyWorkflowPatchToYaml(existingRaw: string, next: WorkflowDefinition): string   // keeps comments, as applyPipelinePatchToYaml does (pipeline-yaml.ts:262)

type WorkflowProblem = { code: WorkflowProblemCode; message: string; stepId?: string; field?: string; line?: number; column?: number }
type WorkflowProblemCode =
  | 'invalid_id' | 'yaml_syntax' | 'yaml_not_mapping' | 'schema'
  | 'unknown_step' | 'unknown_action' | 'cycle' | 'no_path_to_end' | 'unreachable_step'
  | 'also_runs_starts_work' | 'pipeline_not_found' | 'pipeline_invalid' | 'pipeline_needs_git'
  | 'repo_required' | 'repo_not_found' | 'workstream_not_found' | 'bot_not_found' | 'bots_unavailable'
  | 'unknown_template_token'
```

- Preconditions: none. `parseWorkflowYaml` never throws.
- Postconditions: `definition` is non-null exactly when no problem has a code in the first row (the structural ones) or `unknown_action`, which has no step shape to carry. `line` and `column` are set from the YAML node range whenever the problem maps to a node.
- `validateWorkflow(definition, context)` in `workflow-validation.ts` adds the graph and reference problems. `context` is `{ isFolderProject, pipelines: PipelineLibraryEntry[], repoIds, workstreams, bots, botsAvailable }`, so the function stays pure and the renderer can run it live with what it already holds.
  - `cycle`: any step reachable from itself.
  - `no_path_to_end`: any output that cannot reach `end`. A missing `failed` or `not_met` output is not a problem; it ends the run ([SC-31](./logic.md#while-a-run-is-in-progress)).
  - `also_runs_starts_work`: `claimsIssue === false` and any `action` step. Message from [SC-10](./logic.md#choosing-the-workflow).
  - `pipeline_needs_git`: a folder project and `pipelineNeedsGit(def)` (`src/shared/fork-workstreams/one-off-run.ts:28`). Message from [SC-28](./logic.md#starting-work).
  - `bots_unavailable`: a `hand_to_bot` step on a host where bots do not run (see [Hand to bot](#hand-to-bot)).
  - `unknown_action` carries a "did you mean" suggestion when one known action is within edit distance 2.

### Database: schema version 2

Back-links: [Data flow](./logic.md#data-flow) step 2, [Firing once and guardrails](./logic.md#firing-once-and-guardrails).

Migrations are SQL strings applied in order inside one `BEGIN IMMEDIATE` (`src/main/fork-heimdall/scoped-sqlite-database.ts:152-184`), so version 2 is one string appended to `ISSUES_DATABASE_MIGRATIONS` with no JS step. A build that meets a newer `user_version` opens the database read-only (`scoped-sqlite-database.ts:50-58`).

SCHEMA: `src/main/issues/issue-store-schema.ts`, `ISSUES_SCHEMA_V2_SQL`

```
ALTER TABLE issues ADD COLUMN last_external_touch_at INTEGER;
ALTER TABLE issues ADD COLUMN status_changed_at INTEGER;
ALTER TABLE issues ADD COLUMN automation_depth INTEGER NOT NULL DEFAULT 0;
ALTER TABLE issues ADD COLUMN automation_origin_run_id TEXT;
ALTER TABLE issues ADD COLUMN automation_origin_step_id TEXT;
UPDATE issues SET last_external_touch_at = last_touched_at;
UPDATE issues SET status_changed_at = COALESCE(
  (SELECT MAX(at) FROM activity WHERE subject_uid = issues.uid AND type IN ('status', 'claim', 'undo')),
  created_at);

CREATE TABLE workflows (
  uid TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  slug TEXT NOT NULL,
  position INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  paused_reason TEXT,                      -- NULL | 'failures'
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  live_rev INTEGER,                        -- NULL until the first accepted revision
  armed_at INTEGER,                        -- when the live trigger last became enabled or changed
  archived_at INTEGER,                     -- set by Archive; an archived workflow is never matched
  file_state TEXT NOT NULL DEFAULT 'ok',   -- 'ok' | 'invalid' | 'missing'
  file_problems_json TEXT,
  materialized_hash TEXT,                  -- sha256 of the text Quirky last wrote to the file
  archived_after_uid TEXT,                 -- the workflow listed just above this one when it was archived; NULL = it was first
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_key, slug)
);

CREATE TABLE workflow_revisions (
  workflow_uid TEXT NOT NULL,
  rev INTEGER NOT NULL,
  status TEXT NOT NULL,                    -- 'live' | 'superseded' | 'proposed' | 'rejected'
  yaml TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,              -- sha256 of yaml
  source TEXT NOT NULL,                    -- 'editor' | 'cli' | 'file' | 'template'
  author_json TEXT NOT NULL,               -- IssueActor
  proposes_enable INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by_json TEXT,
  PRIMARY KEY (workflow_uid, rev)
);

CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,                     -- 'wfr_' + ulid
  workflow_uid TEXT NOT NULL,
  workflow_rev INTEGER NOT NULL,
  project_key TEXT NOT NULL,
  issue_uid TEXT NOT NULL,
  origin TEXT NOT NULL,                    -- 'automatic' | 'manual'
  claiming INTEGER NOT NULL,
  state TEXT NOT NULL,                     -- WorkflowRunState
  state_reason TEXT,
  failure_json TEXT,                       -- { stepId, reason } once any step took its failed output
  cursor_step_id TEXT,
  preapproved_step_id TEXT,
  preapproved_plan_json TEXT,
  started_by_json TEXT NOT NULL,           -- IssueActor
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE UNIQUE INDEX workflow_runs_one_automatic
  ON workflow_runs (workflow_uid, issue_uid) WHERE origin = 'automatic';
CREATE UNIQUE INDEX workflow_runs_one_claim
  ON workflow_runs (issue_uid)
  WHERE claiming = 1 AND state IN ('held', 'advancing', 'pending', 'queued', 'launching', 'active', 'waiting');
CREATE INDEX workflow_runs_project_state ON workflow_runs (project_key, state);
CREATE INDEX workflow_runs_issue ON workflow_runs (issue_uid);

CREATE TABLE workflow_run_holds (
  run_id TEXT NOT NULL,
  reason TEXT NOT NULL,                    -- WorkflowHoldReason
  detail TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, reason)
);

CREATE TABLE workflow_offers (
  id TEXT PRIMARY KEY,                     -- 'wfo_' + ulid; immutable once written
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  kind TEXT NOT NULL,                      -- 'start-work' | 'wait'
  workflow_rev INTEGER NOT NULL,
  plan_json TEXT,                          -- PinnedPlan; NULL for kind 'wait'
  plan_hash TEXT,
  status TEXT NOT NULL,                    -- 'open' | 'approved' | 'dismissed' | 'superseded' | 'ended'
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by_json TEXT
);
CREATE UNIQUE INDEX workflow_offers_one_open ON workflow_offers (run_id, step_id) WHERE status = 'open';

CREATE TABLE issue_work_reservations (
  issue_uid TEXT PRIMARY KEY,
  holder TEXT NOT NULL,                    -- 'manual' | 'workflow'
  holder_ref TEXT NOT NULL,                -- reservation id for manual; run id for workflow
  actor_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER                       -- manual only
);

CREATE TABLE workflow_steps (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  kind TEXT NOT NULL,                      -- 'condition' | 'worktree_run' | 'new_workstream' | 'feed_workstream' | 'hand_to_bot' | 'wait' | 'issue_action' | 'notify'
  state TEXT NOT NULL,                     -- WorkflowStepState
  output TEXT,                             -- 'next' | 'yes' | 'no' | 'done' | 'failed' | 'met' | 'not_met'
  output_reason TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,      -- raised only by Retry, in the Retry transaction
  plan_json TEXT,                          -- PinnedPlan, copied from the approved offer
  offer_id TEXT,                           -- the open or last-decided offer
  needs_attention TEXT,                    -- NULL, or why: 'stuck-pipeline' | 'launch-uncertain'
  approved_by_json TEXT,
  approved_at INTEGER,
  queued_at INTEGER,
  launch_intent_json TEXT,
  resource_json TEXT,                      -- StepResource
  result_json TEXT,                        -- { prUrl?, filedIssueUid?, error? }
  detached INTEGER NOT NULL DEFAULT 0,     -- 1 when the run was canceled while this step's work kept running
  wait_until INTEGER,
  entered_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (run_id, step_id)
);
CREATE INDEX workflow_steps_state ON workflow_steps (state);

CREATE TABLE workflow_step_attempts (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  outcome TEXT,
  reason TEXT,
  resource_json TEXT,
  PRIMARY KEY (run_id, step_id, attempt)
);

CREATE TABLE workflow_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  issue_uid TEXT,                          -- NULL for workflow-level events
  run_id TEXT,
  workflow_uid TEXT,
  step_id TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,                      -- WorkflowEventKind
  actor_json TEXT NOT NULL,
  summary TEXT NOT NULL,                   -- the sentence shown in activity, Timeline and Recent
  data_json TEXT
);
CREATE INDEX workflow_events_issue ON workflow_events (issue_uid);
CREATE INDEX workflow_events_run ON workflow_events (run_id);
CREATE INDEX workflow_events_workflow ON workflow_events (workflow_uid);

CREATE TABLE workflow_branch_guards (
  run_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  branch TEXT NOT NULL,
  head_commit TEXT,
  base_ref TEXT,
  review_provider TEXT,                    -- 'github' | 'gitlab'; with the two below, the review's identity
  review_repo TEXT,                        -- owner/repo or GitLab project path
  review_number INTEGER,
  status TEXT NOT NULL,                    -- 'unchecked' | 'open' | 'merged' | 'abandoned' | 'unknown'
  status_reason TEXT,
  checked_at INTEGER
);

CREATE TABLE workflow_time_crossings (
  workflow_uid TEXT NOT NULL,
  issue_uid TEXT NOT NULL,
  condition TEXT NOT NULL,                 -- 'untouched' | 'in_status'
  basis_at INTEGER NOT NULL,               -- the last_external_touch_at or status_changed_at the crossing counts from
  consumed_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,                   -- 'run' | 'skipped' | 'not-applicable' | 'existing-run'
  PRIMARY KEY (workflow_uid, issue_uid, condition, basis_at)
);

CREATE TABLE workflow_pipeline_snapshots (
  pipeline_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (pipeline_id, rev),
  UNIQUE (pipeline_id, content_hash)
);

CREATE TABLE workflow_change_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,    -- the event identity and the replay order
  issue_uid TEXT NOT NULL,
  project_key TEXT NOT NULL,
  before_json TEXT,                        -- IssueMatchFacts, NULL on create
  after_json TEXT NOT NULL,                -- IssueMatchFacts as of this commit
  origin_json TEXT NOT NULL,               -- IssueWriteOrigin
  effective_json TEXT NOT NULL,            -- [{ workflowUid, rev, position }] live and enabled at this commit
  at INTEGER NOT NULL
);

INSERT INTO meta (key, value) VALUES ('workflows.paused', '0');
INSERT INTO meta (key, value) VALUES ('workflows.host_max_active', '4');
```

- The two unique indexes are the "never a duplicate run" guarantee. They hold across restarts and races because every run insert is inside a `BEGIN IMMEDIATE` transaction (`src/main/issues/issue-store.ts:71`).
- `AUTOINCREMENT` on `workflow_events` gives a stable paging cursor for Recent and Timeline. On `workflow_change_log` it is the event identity and the replay order, and it is never reused.
- `workflow_events.issue_uid` is null for workflow-level events: a proposal, its acceptance or rejection, an auto-pause, an archive or a restore. Those carry `workflow_uid`.
- `workflow_offers_one_open` allows one open offer per step. An offer row is never edited after it is written, apart from its status and decision fields.
- The pause switch and the host max live in `meta`, not in `GlobalSettings`. They then travel through the workflow RPC, need no settings plumbing, and work under `quirky serve` and from a paired client. "This host" is the host that owns this issue store.
- Every engine write calls `scope.touch(projectKey)`, so the store revision moves and clients refetch through the existing `issuesChanged` event (`src/main/runtime/quirky-runtime-issues.ts:48-52`). No new event is added.

### Run and step states

Back-links: [Data flow](./logic.md#data-flow) step 2, [SC-43](./logic.md#where-you-see-it), [Glossary](./logic.md#glossary).

SCHEMA: `src/shared/issues/workflows/workflow-run-types.ts`

```
type WorkflowRunState =
  | 'held'        // one or more rows in workflow_run_holds
  | 'advancing'   // between steps; the pump owns it
  | 'pending'     // cursor step has an open offer
  | 'queued'      // approved, waiting for a cap slot
  | 'launching'   // cursor step is launching or reconciling
  | 'active'      // cursor step's work is running
  | 'waiting'     // cursor step is a wait
  | 'done' | 'failed' | 'not_met' | 'dropped' | 'dismissed' | 'canceled'

type WorkflowHoldReason = 'branch' | 'paused' | 'workflow-paused' | 'chain-depth'

type WorkflowStepState =
  | 'approval' | 'queued'
  | 'launching'     // intent written; the launcher has been or is about to be called
  | 'reconciling'   // the launcher's effect is unknown; the slot is kept
  | 'active' | 'waiting' | 'done' | 'failed'

type WorkflowLineage = { runId: string; stepId: string; depth: number }   // depth of issues this work files

type WorkflowOffer = {
  id: string
  kind: 'start-work' | 'wait'
  workflowRev: number
  plan: PinnedPlan | null                  // null for kind 'wait'
  status: 'open' | 'approved' | 'dismissed' | 'superseded' | 'ended'
  createdAt: number
  replaces: string | null                  // the offer this one superseded
}

type PinnedPlan = {
  action: 'worktree_run' | 'new_workstream' | 'feed_workstream' | 'hand_to_bot'
  pipelineId: string | null
  pipelineRev: number | null               // workflow_pipeline_snapshots.rev
  pipelineHash: string | null
  pipelineName: string | null
  repoId: string | null
  baseRef: string | null
  workspaceKey: WorkspaceKey | null        // set for a folder project: the folder itself
  orchestratorAgent: string | null
  orchestratorModel: string | null
  workstreamId: string | null              // feed_workstream target
  botId: string | null
  summary: string                          // 'Worktree run · bug-fix · quirky/main · Claude Opus orchestrator'
  hash: string                             // sha256 over every field above except summary
}

type StepResource =
  | { kind: 'one-off'; workstreamId: string; worktreeId: string | null; workspaceKey: WorkspaceKey; label: string }
  | { kind: 'workstream'; workstreamId: string; label: string }
  | { kind: 'todo'; workstreamId: string; todoId: string; label: string }
  | { kind: 'bot-item'; botId: string; itemId: string; label: string }

type WorkflowEventKind =
  | 'matched' | 'skipped' | 'not-applicable' | 'held' | 'released' | 'approval-requested' | 'offer-superseded'
  | 'approved' | 'dismissed' | 'queued' | 'launched' | 'reconciling' | 'needs-attention' | 'step-done'
  | 'step-failed' | 'wait-met' | 'wait-not-met' | 'wait-overridden' | 'dropped' | 'retried' | 'canceled'
  | 'run-done' | 'run-failed' | 'workflow-paused' | 'workflow-archived' | 'workflow-restored'
  | 'revision-proposed' | 'revision-accepted' | 'revision-rejected'
```

Invariants:

- A run is **in flight** when its state is one of the seven in the `workflow_runs_one_claim` index. Those states count for claim exclusivity.
- `run.state` always mirrors the cursor step and the hold rows, and they change in the same transaction.
- **Holds stack.** A run is `held` exactly while it has a row in `workflow_run_holds`. Clearing one hold re-evaluates every hold condition and rewrites the rows; the run leaves `held` only when none remain. A run filed from an unmerged branch during a pause has both `branch` and `paused`.
- **There is no skipped run.** A skipped match is a `skipped` event with no run row, so it does not use up the automatic run. A later transition into a match can still create it.
- A terminal run has `ended_at` set and `cursor_step_id` left on the step it ended at, so the canvas can mark it.
- A step in `launching`, `reconciling` or `active` holds a cap slot whatever its run's state is. A canceled run with `detached = 1` on such a step is how [SC-36](./logic.md#while-a-run-is-in-progress) keeps the slot.
- `needs_attention` is a flag on a step that still holds its slot. It never frees the slot and nothing launches over it.
- `failure_json` is set the first time a step takes its `failed` output and is cleared only by Retry. A run with it set ends `failed`, whatever path it took afterwards.

Banner mapping for [SC-43](./logic.md#where-you-see-it):

- Pending approval is `pending`.
- Held on branch is `held` with a `branch` hold and guard status `open`, `unchecked` or `unknown`. Branch abandoned is the same with guard status `abandoned`. With more than one hold the banner shows the `branch` hold first, then `chain-depth`, then the pauses, and lists the others beneath.
- Queued, Active, Failed and Dropped are the states of the same name. `launching` shows as Active with "starting".
- **Needs attention** is `active` or `launching` with `needs_attention` set: "bug-fix needs attention: a stage is waiting on you" with Open workflow run, or "Quirky can't tell whether this started" with Open workflow run.

## Contracts

### Recording changes and detecting matches

Back-links: [Data flow](./logic.md#data-flow) step 1, [Triggering](./logic.md#triggering), [Choosing the workflow](./logic.md#choosing-the-workflow), [SC-14 to SC-16](./logic.md#guards).

**Decision: extend the write scope and detect inside the write's transaction.** Every issue write already goes through `IssuesService.commit` (`issues-service.ts:376`), which is the only caller of `IssueStore.write`; the PR linker, ledger conversion and project sync all reach it (`issues-service.ts:352,397`, `pr-issue-linking.ts:101,106`). A SQL trigger was rejected because it cannot see the actor, which is written separately to `activity.actor_json`, or tell an engine write from a person's. An outbox read after commit was rejected because it adds a window where a change is committed and its run is not. Creating the run in the same transaction as the change leaves no window.

CONTRACT: `src/main/issues/issue-store.ts`

```
type IssueWriteOrigin =
  | { kind: 'direct'; lineage: WorkflowLineage | null }      // lineage: the caller is work a run launched
  | { kind: 'workflow'; runId: string; stepId: string | null; lineage: WorkflowLineage }

type IssueWriteScope = {
  db: Database.Database
  now: number
  origin: IssueWriteOrigin
  touch(projectKey: string): void
  noteIssue(uid: string): void             // call before the first write to that issue in this transaction
}

type IssueChange = { uid: string; before: IssueMatchFacts | null; after: IssueMatchFacts }

IssueStore.write<T>(now: number, work: (scope: IssueWriteScope) => T, origin?: IssueWriteOrigin): IssueWriteOutcome<T>
IssueStore.setAfterWrite(hook: ((scope: IssueWriteScope, changes: IssueChange[]) => void) | null): void
IssueStore.setFactsReader(read: (db: Database.Database, uid: string) => IssueMatchFacts | null): void
```

SCHEMA: `src/shared/issues/workflows/workflow-run-types.ts`

```
type IssueMatchFacts = {
  uid: string; projectKey: string
  kind: IssueKind; priority: IssuePriority; status: IssueStatus
  labels: string[]                         // lowercased names
  filedBy: 'human' | 'agent'
  locationPath: string | null
  lastExternalTouchAt: number; statusChangedAt: number
  automationDepth: number
  workedByKind: IssueActor['kind'] | null
}
```

- `noteIssue` reads the facts the first time it sees a uid in a transaction and ignores later calls, so `before` is always the state at the start of the transaction. `insertIssueRow` calls it before its `INSERT`, which yields `null`.
- The four row writers call it as their first statement: `insertIssueRow`, `patchIssueRow`, `touchIssueRow` (`issues-writes.ts:64,96,140`) and `replaceIssueLabels` (`issues-labels-views.ts:54`). Label changes go through `replaceIssueLabels` only (`issues-update.ts:100-102`), which is why it is on the list.
- `patchIssueRow` and `touchIssueRow` set `last_external_touch_at = scope.now` only when `scope.origin.kind === 'direct'`. This is the rule that the engine's own writes are not touches ([SC-4](./logic.md#triggering)). `patchIssueRow` sets `status_changed_at = scope.now` whenever `patch.status` is defined, whatever the origin.
- **Lineage is written at insert.** `insertIssueRow` sets `automation_depth`, `automation_origin_run_id` and `automation_origin_step_id` from `scope.origin.lineage` in the `INSERT` itself. The after facts therefore already carry the depth when detection reads them.
- After `work` returns and before `COMMIT`, `write` reads the after facts for every noted uid, then calls the hook with the changes inside `SAVEPOINT workflow_detect`.
- `IssuesService.commit` takes an optional origin and passes it through. After notifying listeners it calls `engine.pump()` without awaiting it.
- Engine code writes through one new method, `IssuesService.writeForWorkflow(origin, work)`, which is `commit` with a `workflow` origin. Inside it the engine calls the existing row-level functions (`addComment`, `updateIssue`, `createIssue`, `addRelation`) and its own step writes.

**When detection cannot run inline.** Two cases write to `workflow_change_log` instead: the hook threw, or the log already holds an unreplayed row for the same issue (so order is kept).

- `write` rolls back to the savepoint if the hook threw, then inserts one row per change with `before_json`, `after_json`, the origin, and `effective_json`. `effective_json` is read by the store with one query over `workflows` (`enabled = 1`, `archived_at IS NULL`, `live_rev IS NOT NULL`, ordered by `position`). It does not go through engine code, so it works when the engine is what failed.
- The issue write then commits. A workflow bug never fails an issue write.
- **Replay** runs first on every tick, in `id` order, one row per transaction. It evaluates the stored `before` and `after` facts against the definitions of the revisions named in `effective_json`, with `at` as the clock, and deletes the row in the same transaction as the runs it creates. A workflow edited, disabled or reordered after the change does not alter what the change matched.
- Claim checks, the pause and the caps are read as they are at replay. They are state about now, not about the change, and a run created late must respect work that started in the meantime.
- A row that throws on replay stays, is retried on the next tick, and blocks later rows for the same issue only. After five failed replays the row raises an attention notification and is kept.

CONTRACT: `src/main/issues/workflows/workflow-detection.ts`

```
detectMatches(scope: IssueWriteScope, changes: IssueChange[], deps: DetectionDeps): void

type DetectionDeps = {
  liveWorkflows(projectKey: string): LiveWorkflow[]         // enabled, not archived, in position order, live revision only
  reservationOf(db: Database.Database, issueUid: string): { holder: 'manual' | 'workflow'; holderRef: string } | null
}
```

For each change, in order:

1. If `scope.origin.kind === 'workflow'` and `before !== null`, stop: an engine change to an existing issue never matches ([SC-16](./logic.md#guards)). An engine-created issue continues.
2. For each live workflow of the project, in `position` order, compute `matchedBefore = before !== null && matchesTrigger(trigger, before, scope.now)` and `matchedAfter = matchesTrigger(trigger, after, scope.now)`. Continue only when `!matchedBefore && matchedAfter`.
3. If `after.automationDepth > 0` and the trigger does not accept automation-filed issues, write one `not-applicable` event for the issue ("Filed by automation, so workflows don't apply") and skip the workflow ([SC-14](./logic.md#guards)).
4. If an automatic run exists for this workflow and issue, skip ([SC-3](./logic.md#triggering) a).
5. A claiming workflow checks the claim, in this order: an earlier workflow in this pass claimed; an in-flight claiming run exists; a `manual` reservation exists; `after.status === 'in_progress' && after.workedByKind !== null`. On any of them, write a `skipped` event with the reason ("claimed by Hot bugs", "already being worked by Hot bugs", "already being worked by your session") and create no run ([SC-7 to SC-9](./logic.md#choosing-the-workflow)). The automatic run is still available to a later transition.
6. Otherwise insert the run and one `workflow_run_holds` row for **each** hold that applies: chain depth over 3 (`chain-depth`), global pause (`paused`), workflow `paused_reason` (`workflow-paused`), branch guard applies (`branch`). With no hold, the state is `advancing`.
7. Write a `matched` event whose summary names the workflow and the changed fields that made it match ("Workflow Hot bugs matched: priority raised to urgent").

- Invariant: detection reads only the database and in-memory definitions. It makes no async call and never touches a launcher.
- `matchesTrigger` is pure. `untouchedDays` is `now - lastExternalTouchAt >= days`; `inStatusDays` is `now - statusChangedAt >= days`.
- **Reordering** ([SC-11](./logic.md#choosing-the-workflow)) only rewrites `position`. Runs are untouched.

**Lineage: what a run creates carries where it came from.** Depth is never inferred from which worktree an issue was filed in.

- Every launcher receives a `WorkflowLineage` in its origin and stores it on what it creates: the workstream record, the todo, the bot item (see [Launching and reconciling](#launching-and-reconciling)). `depth` is the triggering issue's `automation_depth + 1`.
- An issue action's `file` writes with the `workflow` origin, which carries the same lineage.
- For any other issue create, `IssuesService.create` resolves the lineage before it opens the transaction, through a port the runtime binds, and passes it in the `direct` origin:

CONTRACT: `src/main/issues/workflows/workflow-launch-ports.ts`

```
lineageForActor(actor: IssueActor): Promise<WorkflowLineage | null>
```

- A workstream that is **not archived** and whose record has `origin`, and that holds the actor's worktree as a member or owns the actor's session: its lineage.
- A todo with `origin` whose `ownerSessionId` is the actor's session: its lineage.
- A bot chat bound to an open item that has an external key, when the actor is that chat's session: its lineage.
- Otherwise null. An archived workstream gives null, so a worktree that outlives its run is ordinary again.
- Postcondition: an issue's depth is fixed at insert and never recomputed.

**Time conditions.** The tick calls `detectTimeCrossings(scope)` in its own write: for each live workflow with a time condition, select issues that match the other criteria, whose crossing time (`last_external_touch_at` or `status_changed_at` plus the days) is in `(armed_at, now]`, and that have **no `workflow_time_crossings` row** for this workflow, condition and basis timestamp. Each goes through steps 3 to 7 above, and the same transaction inserts the crossing row with the outcome, whatever it was.

- A crossing is consumed once, whether it made a run, was skipped, or did not apply. A skipped time match is therefore not looked at again on the next tick, and cannot launch the moment another workflow's claim ends.
- The skip still does not use up the automatic run. A new touch or status change gives the issue a new basis timestamp, and crossing the threshold from that basis is a new transition with its own row.
- A workflow with both time conditions records one row per condition that crossed.

`armed_at` is set when a workflow is enabled and when a revision that changes the trigger goes live, which is what keeps a new workflow from backfilling ([SC-5](./logic.md#triggering)). Crossings that happened while the host was down are found on the first tick after start ([SC-4](./logic.md#triggering)).

### Issue work reservation

Back-links: [Firing once and guardrails](./logic.md#firing-once-and-guardrails) (manual Start work counts as a claim), [SC-9](./logic.md#choosing-the-workflow).

**One row per issue says who may start work on it, and it is taken before anything launches.** Today Start work launches the agent or delivers the prompt first and records the claim afterwards (`src/renderer/src/components/issues/issue-start-work-actions.ts:55-140`, `recordStartedWork` at `:37`), and `startWorkOnIssue` checks nothing (`issues-claim.ts:72`). Without a shared reservation a workflow can launch in that gap.

CONTRACT: `src/main/issues/issues-service.ts`, RPC `issues.reserveStart` and `issues.releaseStart` in `src/shared/rpc-contract/issues-params.ts`

```
reserveStart(input: { id: string; target?: IssueTarget }, actor: IssueActor): Promise<{ reservationId: string; expiresAt: number }>
releaseStart(input: { reservationId: string }): Promise<void>
IssueStartWorkInput.reservationId?: string
```

- `reserveStart` is one transaction over `issue_work_reservations`:
  - no row: insert a `manual` row that expires in 10 minutes
  - a `manual` row that has expired: replace it
  - a live `manual` row: `IssuesError('conflict', …, { reason: 'start_in_progress' })`
  - a `workflow` row: `IssuesError('conflict', …, { reason: 'workflow_running', runId })`. The launched run is untouched, and the message is "Workflow Hot bugs is already working this issue" with a link to the run.
- **`reserveStart` also reads the in-flight claiming run, whatever the reservation table says.** A `workflow` row exists only from launch, so a held, pending or queued run has none. In the same transaction, before inserting the `manual` row:
  - an in-flight claiming run that has not launched (state `held`, `pending`, `queued`, or `advancing` with no start-work step yet past `queued`): end it `dropped` with "you started work yourself", mark its open offer `ended`, and write the event
  - an in-flight claiming run that has launched (any start-work step in `launching`, `reconciling` or `active`, or already ended): the `workflow_running` conflict above, even if its reservation row is missing
  - This lookup uses `workflow_runs_one_claim`, so there is at most one such run.
- The renderer's three start functions call `reserveStart` first, pass the id to `issues.startWork`, and call `releaseStart` when the launch or the send fails.
- `startWorkOnIssue` with a `reservationId` requires the matching row and deletes it in the same transaction as `beginWork`. Without one (an older client), it runs the same checks as `reserveStart` in that transaction, including the in-flight run lookup and drop, and fails with the same conflicts.
- After a manual start is recorded the issue is `in_progress` with `workedBy` set, which is what stops a later match (step 5 of detection). The dropped run is terminal, so nothing of it is left to launch. An older client keeps today's gap between its launch and its record; nothing else can be done for it from the host.
- `claimNextReady` (`issues-claim.ts:43`) skips issues that have a reservation row, and takes and consumes one for the issue it picks.
- **The engine takes the same row.** A claiming run's first start-work step inserts a `workflow` row in the cap transaction that moves the step to `launching` (see [Start-work gates](#start-work-gates)). If a live `manual` row is there, or the issue is already `in_progress` with `workedBy` set by someone else, the run ends `dropped` with "you started work yourself". The row is deleted when the run leaves the in-flight states.
- The tick deletes expired `manual` rows.
- Invariant: at most one of a manual start and a workflow launch is past its reservation for an issue at any time.

### Run interpreter

Back-links: [Data flow](./logic.md#data-flow) step 3, [Starting work](./logic.md#starting-work), [While a run is in progress](./logic.md#while-a-run-is-in-progress).

CONTRACT: `src/main/issues/workflows/workflow-engine.ts`

```
class IssueWorkflowEngine {
  pump(): void                                             // schedule one pass; safe to call from anywhere
  tick(): Promise<void>
  bindPorts(ports: WorkflowRuntimePorts | null): void
  start(): void; stop(): void

  startRuns(input: { workflowUid: string; workflowRev: number;
                     items: { issueUid: string; stepId: string | null; planHash: string | null }[] },
            actor: IssueActor): Promise<WorkflowRunSummary[]>
  approve(input: { offerId: string }, actor: IssueActor): Promise<WorkflowRunDetail>
  dismiss(input: { runId: string; offerId?: string }, actor: IssueActor): Promise<WorkflowRunDetail>
  release(input: { runId: string; mode: 'now' | 'against-base' }, actor: IssueActor): Promise<WorkflowRunDetail>
  continueWait(input: { runId: string; stepId: string }, actor: IssueActor): Promise<WorkflowRunDetail>
  retry(input: { runId: string; stepId?: string }, actor: IssueActor): Promise<WorkflowRunDetail>
  cancel(input: { runId: string }, actor: IssueActor): Promise<{ run: WorkflowRunDetail; continuing: ContinuingWork[] }>
  setPaused(input: { paused: boolean; onResume?: 'start' | 'dismiss' }, actor: IssueActor): Promise<void>
}
```

- The pump is one serialized promise chain, as `PullRequestIssueLinker.observe` is (`pr-issue-linking.ts:55-61`). It takes each `advancing` run and executes its cursor step. Each step is one `writeForWorkflow` transaction unless it launches work.
- A run walks `definition_json` of its own `workflow_rev`, never the live revision ([SC-37](./logic.md#editing-workflows)).
- **Condition:** evaluate `when` against the issue's current facts, record `yes` or `no`, move the cursor.
- **Issue action:** apply the action and record the step `done` in the same transaction. That transaction is the idempotency guarantee; nothing needs reconciling. `file` creates the issue through `createIssue` with the workflow origin and stores `filedIssueUid` on the step. A thrown `IssuesError` takes the `failed` output with the message as `{{step.error}}`.
- **Notify:** mark the step `done`, commit, then dispatch. A crash can drop a notification and can never send it twice.
- **Wait:** see [Waits, completion and the tick](#waits-completion-and-the-tick).
- **Start work:** see the next section.
- **A failed output records the failure.** When any step takes its `failed` output, set `failure_json = { stepId, reason }` on the run in that transaction, whether or not a `failed` path exists.
- **Ending.**
  - A step with a `failed` output and no path for it ends the run `failed` at that step.
  - An output that points to `end` ends the run `failed` when `failure_json` is set, and `done` otherwise. A Failed path that comments and notifies therefore still ends failed ([SC-33](./logic.md#while-a-run-is-in-progress)).
  - A `not_met` output with no path ends the run `not_met`.
- **Failure streak:** when a run ends `failed`, increment `workflows.consecutive_failures`. A run that ends `done` or `not_met` resets it to 0. `dropped`, `dismissed` and `canceled` leave it alone. At 3, set `paused_reason = 'failures'`, write the workflow-level `workflow-paused` event, add a `workflow-paused` hold to that workflow's in-flight runs that have not launched, and send a notification ([SC-34](./logic.md#while-a-run-is-in-progress)). Enabling the workflow again clears the streak and those holds.
- **Retry** is offered on any `failed` run, from `failure_json.stepId` by default. It clears `failure_json`, moves the cursor back to that step and re-enters it.

Error behaviour for the public methods, all `IssuesError`:

| Method               | Code               | `details.reason`        | When                                                                                                                                                                                 |
| -------------------- | ------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `approve`            | `conflict`         | `already_approved`      | the offer's status is `approved` ([SC-18](./logic.md#starting-work))                                                                                                                 |
| `approve`            | `conflict`         | `offer_superseded`      | the offer was replaced; `details.offer` carries the open one, which needs its own review                                                                                             |
| `approve`, `dismiss` | `conflict`         | `offer_ended`           | the offer is `dismissed` or `ended`                                                                                                                                                  |
| `dismiss`, `cancel`  | `conflict`         | `already_ended`         | the run is terminal                                                                                                                                                                  |
| `retry`              | `conflict`         | `issue_claimed`         | another claiming run or a manual reservation now holds the issue                                                                                                                     |
| `retry`              | `conflict`         | `not_failed`            | the run is not `failed`                                                                                                                                                              |
| `startRuns`          | `conflict`         | `preview_stale`         | `workflowRev` is not the live revision, or an item's first start-work step or plan hash differs from what the engine resolves now; `details.items` lists them and nothing is started |
| `startRuns`          | `invalid_argument` | `workflow_not_runnable` | no live revision, or the workflow is archived                                                                                                                                        |
| any                  | `not_found`        |                         | unknown run, step or offer                                                                                                                                                           |

`dismiss` covers the banner's Dismiss and Remove from queue. It is allowed in `held`, `pending` and `queued` and ends the run `dismissed`; the issue gets only the event ([SC-20](./logic.md#starting-work)). On an approval wait, `dismiss` with that wait's `offerId` takes the wait's `not_met` output instead of ending the run.

### Start-work gates

Back-links: [Data flow](./logic.md#data-flow) step 3, [SC-17 to SC-25](./logic.md#starting-work), [SC-30](./logic.md#while-a-run-is-in-progress).

A start-work step passes four gates in order. Each gate is one transaction, so a crash leaves the step at the last gate it passed.

1. **Approval.** Effective approval is the step's `approval`, else the workflow's, and always `ask` for `feed_workstream`.
   - `ask`: prepare the plan, then in the pin transaction insert a `workflow_offers` row (`kind: 'start-work'`, the plan, its hash, the run's `workflow_rev`), set `step.offer_id`, the step to `approval` and the run to `pending`, and request attention for that offer.
   - **An approval names its offer.** `approve({ offerId })` is a compare-and-set on the offer's status from `open` to `approved`. The offer's own `plan_json` is copied to `step.plan_json`. Nothing is re-resolved at approval, so what launches is what that offer showed.
   - **A changed plan is a new offer.** While a step is in `approval`, a pipeline library change re-resolves the plan (`PipelineStore.onChanged`, `src/main/fork-workstreams/pipeline-store.ts:208`). A different hash marks the old offer `superseded`, inserts a new one with `replaces` set, resolves the old attention item and requests attention for the new one. The new card marks what changed ([SC-19](./logic.md#starting-work) a). An approval that arrives for the old offer gets `offer_superseded`, on every client.
   - After approval nothing re-resolves ([SC-19](./logic.md#starting-work) b).
   - `auto`: prepare the plan and pin it, with no offer ([SC-21](./logic.md#starting-work)).
   - **Manual runs.** `startRuns` receives, per issue, the first start-work step and plan hash that the preview showed, and the workflow revision. The engine prepares each plan again and refuses the whole call with `preview_stale` on any difference (see "Prepare, then pin" below). On success each run stores `preapproved_step_id` and `preapproved_plan_json`. When the run reaches that step it is approved with that plan. Any other start-work step uses its own setting ([SC-3](./logic.md#triggering), [SC-6](./logic.md#triggering)).
2. **Caps and reservation.** In one transaction, count steps in `launching`, `reconciling` or `active`:
   - per workflow: kinds `worktree_run`, `new_workstream`, `hand_to_bot` for runs of this workflow, against `maxActive`
   - per host: the same kinds across all projects, against `meta['workflows.host_max_active']`
   - folder project: at most one `worktree_run` per `workspaceKey` ([SC-28](./logic.md#starting-work))
   - `feed_workstream` counts toward neither and is never queued ([SC-26](./logic.md#starting-work))
   - With room, the same transaction runs the re-check (gate 3), takes the issue work reservation for a claiming run's first start-work step, writes the launch intent and moves the step to `launching`. Two steps cannot take one slot, and a manual start cannot slip in between.
   - Without room, the step goes to `queued` with `queued_at`. "1st in line" is the step's rank by `queued_at` among queued steps of its workflow.
   - The global pause adds a `paused` hold to the run here; the step stays `queued` ([SC-25](./logic.md#starting-work)).
3. **Re-check.** Only when this is the run's first start-work step: the issue must not be closed and `matchesTrigger` must still hold, apart from criteria that the run's own completed issue actions changed and nobody has changed since. A manual run checks only that the issue is not closed. On failure the run ends `dropped` with the reason ("the issue was canceled while queued") ([SC-22](./logic.md#starting-work), [SC-23](./logic.md#starting-work)). It runs when the step leaves the queue, not when it enters.
4. **Launch.** See the next section.

The queue drains whenever a step leaves the slot-holding states, and on every tick. It takes queued steps in `queued_at` order and launches each one that fits both caps.

**Prepare, then pin.** `IssueStore.write` commits when its callback returns (`src/main/issues/issue-store.ts:65-88`), so nothing async can happen inside a transaction, and `resolvePlan` is async (it reads the pipeline library and the repo's default branch). Every place that pins or offers a plan therefore has two phases:

1. **Prepare, outside any transaction.** `preparePlan` reads the issue and the run's definition, calls `resolvePlan`, and returns a `PreparedPlan` with the **basis** it was computed from.
2. **Pin, in one synchronous transaction.** Re-read the basis and compare. If it is unchanged, snapshot the pipeline, write the offer or the pinned plan, and move the step. If anything differs, write nothing.

CONTRACT: `src/main/issues/workflows/workflow-plan.ts`

```
type PlanBasis = {
  issueUid: string; issueRevision: number        // IssueRecord.revision; bumped by every edit (issues-writes.ts:132-134)
  workflowUid: string; workflowRev: number
  stepId: string
  stepState: WorkflowStepState | null            // null for a run that does not exist yet
  offerId: string | null                         // the open offer being replaced, if any
}
type PreparedPlan = { basis: PlanBasis; plan: PinnedPlan | PlanFailure; pipeline: PipelineLibraryEntry | null }

preparePlan(input: { issueUid: string; workflowUid: string; workflowRev: number; stepId: string; runId: string | null }): Promise<PreparedPlan>
pinPrepared(scope: IssueWriteScope, prepared: PreparedPlan, apply: (scope: IssueWriteScope) => void): 'pinned' | 'stale'
```

- `pinPrepared` returns `stale` when the issue's `revision`, the workflow revision the run or the manual start names, the step's state, or its open offer id differs from the basis. It is the only function that writes `offer` rows, `plan_json` and `preapproved_plan_json`.
- **What invalidates a prepared plan:** an edit to the issue (kind, title and labels feed the plan and the first-step dry run), the step having moved on (another caller approved, dismissed or canceled), the offer having been superseded, and for a manual start the workflow's live revision having changed.
- **What does not:** a pipeline library change after prepare. The prepared plan carries the definition it resolved, `pinPrepared` snapshots that definition, and the hash the caller saw is the hash that is pinned. The next library change supersedes the offer in the ordinary way.
- **On `stale`:**
  - the approval gate and the re-resolve pass prepare again on the next pump; nothing is lost because the step has not moved
  - `startRuns` prepares all its items, then pins them all in **one** transaction; if any item is stale or its step or hash differs from the request, the transaction writes nothing and the call fails with `preview_stale` listing those items
  - `auto` approval prepares, then pins the plan and enters the cap gate in the same transaction
- The cap transaction needs no prepare phase. Its re-check uses `matchesTrigger`, which is pure and synchronous, and it launches the already pinned `plan_json`.

CONTRACT: `src/main/issues/workflows/workflow-plan.ts`

```
resolvePlan(step: StartWorkStep, issue: IssueRecord, deps: PlanDeps): Promise<PinnedPlan | PlanFailure>      // called only from preparePlan
snapshotPipeline(scope: IssueWriteScope, entry: PipelineLibraryEntry): { rev: number; hash: string }          // synchronous; called only from pinPrepared
pinnedDefinition(db: Database.Database, plan: PinnedPlan): PipelineDefinition      // from workflow_pipeline_snapshots

type PlanFailure = { failed: true; code: 'pipeline_not_found' | 'pipeline_invalid' | 'repo_unavailable' | 'workstream_unavailable' | 'bot_unavailable' | 'orchestrator_unavailable'; reason: string }
```

- `snapshotPipeline` hashes the canonical JSON of `entry.definition`. A known hash returns its row. A new one inserts `rev = max(rev) + 1` for that pipeline id. This is where "bug-fix rev 7" comes from; the pipeline library itself has no revisions (`PipelineLibraryEntry` carries only `updatedAt`, `src/shared/fork-workstreams/workstream-pipeline-types.ts:326`).
- A `PlanFailure` at the approval gate fails the step with the reason and takes its `failed` output ([SC-33](./logic.md#while-a-run-is-in-progress)). The issue's status is not changed.
- Orchestrator default: `GlobalSettings.defaultTuiAgent`, as `workstream.oneOffStart` does (`src/main/runtime/rpc/methods/fork-workstreams/one-off-runs.ts:151`).

### Launching and reconciling

Back-links: [Key decisions](./logic.md#key-decisions-and-rationale) (step identities), [SC-35](./logic.md#while-a-run-is-in-progress), [What the action creates](./logic.md#what-the-action-creates).

**The rule: a step has one identity, the resource carries it, and the step keeps its slot until the engine knows what happened.** Looking up before creating is not enough on its own, because a crash or a thrown error can leave an effect the engine has not seen. Three things together close that:

1. **The key is on the resource and enforced where the resource is made.** Each launcher checks for the key inside its own create lock or unique index and returns the existing resource. Calling `launch` twice with one key yields one resource.
2. **An unknown outcome is its own state.** Only a typed refusal fails a step. Anything else leaves it `reconciling`, holding its slot.
3. **Nothing incomplete is destroyed on a guess.** A half-made resource is finished in place. It is removed only after the launcher has proved no work is running for it.

SCHEMA: `src/shared/issues/workflows/workflow-run-types.ts`

```
type WorkflowOrigin = {
  stepKey: string                          // '<runId>/<stepId>'; the identity, the same on every retry
  attempt: number                          // history only; see Retry
  lineage: WorkflowLineage
}
```

CONTRACT: `src/main/issues/workflows/workflow-launch-ports.ts`

```
type LaunchResult =
  | { status: 'started'; resource: StepResource }
  | { status: 'refused'; code: string; reason: string }    // proven: nothing was created

type FoundWork =
  | { state: 'none' }                                      // proven: no resource carries this key
  | { state: 'incomplete'; resource: StepResource }        // exists, not fully started
  | { state: 'live'; resource: StepResource }
  | { state: 'ended'; resource: StepResource; status: WorkStatus }
  | { state: 'unknown'; reason: string }                   // the launcher could not tell

type WorkStatus =
  | { state: 'running'; attention: string | null }         // attention: why a person is needed, or null
  | { state: 'done'; prUrl: string | null }
  | { state: 'failed'; reason: string }
  | { state: 'gone' }

interface StartWorkLauncher {
  find(stepKey: string): Promise<FoundWork>
  launch(plan: PinnedPlan, origin: WorkflowOrigin, issue: IssueRecord, intent: LaunchIntent): Promise<LaunchResult>
  resume(resource: StepResource, plan: PinnedPlan, origin: WorkflowOrigin): Promise<LaunchResult>
  status(resource: StepResource): Promise<WorkStatus>
  describe(resource: StepResource): ContinuingWork
}
type LaunchIntent = { worktreeName: string | null; branchName: string | null; title: string }
type ContinuingWork = { label: string; stop: { kind: 'one-off' | 'workstream' | 'bot-item' | 'todo'; id: string } }

type WorkflowRuntimePorts = {
  worktreeRun: StartWorkLauncher | null
  newWorkstream: StartWorkLauncher | null
  feedWorkstream: StartWorkLauncher | null
  handToBot: StartWorkLauncher | null       // null under `quirky serve`
  review: ReviewProbe
  attention: AttentionPort
  lineageForActor(actor: IssueActor): Promise<WorkflowLineage | null>
  pipelines: { get(id: string): Promise<PipelineLibraryEntry>; list(): Promise<PipelineLibraryEntry[]>; onChanged(l: () => void): () => void }
}
```

- `launch` and `resume` are **idempotent on `stepKey` and `attempt`**: with a live or incomplete resource for the key they return it (finishing it first) and create nothing.
- **`refused` means no effect was started.** It is returned only by checks that run before the launcher's first effect: the workspace is taken, the tracker is linked elsewhere, the pinned pipeline is invalid, the target workstream is archived, the port is missing. A failure after the first effect is never `refused`, including one the launcher tried to roll back. It is thrown, the step is `reconciling`, and `find` decides.
- A launcher's existing rollback is not proof. `rollbackCreatedWorkstream` swallows failures from stopping stage sessions and releasing workers and can return with the record still present (`workstream-one-off-create.ts:325-338`), and `launchOrchestrator` records `stopped` for any exception without knowing whether a session started (`workstream-lifecycle.ts:184-199`). See [Worktree run](#worktree-run) for what replaces them on this path.
- `find` returns `none` only when the launcher's store was read successfully and holds no such key. A store that could not be read is `unknown`.

`reconcileAndLaunch(step)` in `workflow-launch-reconcile.ts`. The step is `launching` or `reconciling`, with `launch_intent_json` written in the cap transaction; the intent fixes every name the engine chooses.

| `find` returns                                                     | Engine does                                                     |
| ------------------------------------------------------------------ | --------------------------------------------------------------- |
| `none`                                                             | call `launch`                                                   |
| `incomplete`                                                       | call `resume` on that resource                                  |
| `live`                                                             | acknowledge it (adopt)                                          |
| `ended`, and the resource's `attempt` equals `step.attempt`        | record its status as the step's outcome; do not create anything |
| `ended`, and the resource's `attempt` is lower than `step.attempt` | this is a Retry: call `launch` with the step's `attempt`        |
| `unknown`                                                          | set the step `reconciling`; try again on the next tick          |

`FoundWork` in the `incomplete`, `live` and `ended` states carries the `attempt` stored on the resource. That number is the only thing that tells a Retry from a restart: a restart never changes `step.attempt`, so an ended resource always has the same attempt as its step and is recorded, never replaced.

| `launch` or `resume` | Engine does                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| returns `started`    | acknowledge                                                                                                          |
| returns `refused`    | fail the step with the reason; release the slot and the reservation                                                  |
| throws               | set the step `reconciling` and write a `reconciling` event; the slot is kept; the next tick starts again from `find` |

- **Acknowledge** is one `writeForWorkflow` transaction: step `active` with `resource_json`, run `active`, the `launched` event, and the issue claim through `beginWork` (`issues-claim.ts:22`) plus a `worktree` link when there is a worktree. The worker is `{ kind: 'agent', tool: plan.orchestratorAgent, model: plan.orchestratorModel, session: { agentSessionId }, worktreeId, branch }` and the recorder is the approver ([SC-17](./logic.md#starting-work)).
- A missing port is a `refused` result with "isn't available on this host".
- A step still `launching` at engine start, or `launching` or `reconciling` at a tick, goes through `reconcileAndLaunch` again.
- A step that has been `reconciling` for 10 minutes sets `needs_attention = 'launch-uncertain'` and notifies once. It keeps trying and keeps its slot. A person can Cancel run, which detaches the step and still keeps the slot until `find` gives a definite answer.
- Postcondition: for one `stepKey` there is at most one resource that has not ended, and the step's slot is held from the cap transaction until the engine has recorded a `refused` result or an ended status.
- `find` returning `none` after a launch that threw is a definite answer: no journal entry and no resource carry the key (see the provisioning journal below). The engine then calls `launch` again; it does not fail the step.

**Retry is its own transition and reuses the identity** ([SC-35](./logic.md#while-a-run-is-in-progress) b).

`retry` is one transaction:

1. Require the run `failed` and the step's current `workflow_step_attempts` row to have `ended_at` set. A step whose work has not been recorded as ended cannot be retried; the error is `conflict` with `details.reason: 'work_not_ended'`.
2. Require no other claiming run and no manual reservation for the issue (`issue_claimed`).
3. Set `step.attempt = attempt + 1`, insert the new `workflow_step_attempts` row, clear `failure_json`, `needs_attention`, `output` and `result_json`, and keep `plan_json` and `launch_intent_json`.
4. Send the step through the cap gate. It does not ask for approval again.

`reconcileAndLaunch` then runs as for any launch, with `origin.attempt` set to the new number. What `launch` does with an ended resource of a lower attempt is fixed per launcher:

| Resource                      | `launch` with a higher attempt                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| worktree                      | reuse it; it is found by the intent's branch                                                                                                                                     |
| ordinary workstream, archived | reopen it with `WorkstreamLifecycle.reopen` (`workstream-lifecycle.ts:358`), set `origin.attempt` on the record in the same commit, and re-apply the pinned pipeline             |
| one-off run, ended            | create the next one-off record on the same worktree with the same `stepKey` and the new attempt; a one-off cannot be reopened (`one_off_not_reopenable`)                         |
| bot item, closed              | open the next item for the same bot with the same external key and the new attempt; a closed item cannot be reopened (`closeItem` returns null for it, `bot-runtime.ts:132-135`) |
| todo                          | set it back to `open` when its workstream is active; otherwise `refused`                                                                                                         |

- A `live` or `incomplete` resource of any attempt is adopted or finished and its stored attempt is raised to the step's. Nothing new is made.
- Postcondition: two attempts of one step never run at once, because step 1 requires the earlier one's end to be recorded. The run view lists every attempt.

Crash points, and what the next start does. Each row is a test case, run against the real launcher adapters.

| Launcher                     | Crash or throw after                                                                   | Recovery                                                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| any                          | intent written, nothing created                                                        | `find` is `none`; launch                                                                                                                             |
| worktree run                 | worktree created, one-off not started                                                  | the adapter's `launch` finds the worktree by the intent's branch and starts the one-off on it                                                        |
| worktree run, new workstream | journal entry written, no effect yet                                                   | `find` is `incomplete` from the journal; `resume` provisions with the journal's ids                                                                  |
| worktree run, new workstream | workstream folder created (`workstream-one-off-create.ts:234`)                         | `resume` finds the folder at the journal's path and reuses it                                                                                        |
| worktree run, new workstream | home folder workspace created (`:245`)                                                 | `resume` finds the folder workspace by that folder path and reuses it                                                                                |
| worktree run, new workstream | orchestration run row created (`:254`)                                                 | `resume` finds the run by the journal's workstream id and reuses it                                                                                  |
| worktree run, new workstream | record inserted (`:297`), journal entry not yet removed                                | `find` is `incomplete` from the record; `resume` removes the journal entry and continues                                                             |
| worktree run, new workstream | record inserted, member not attached or pipeline not applied                           | `find` is `incomplete`; `resume` attaches, applies and launches on the same record                                                                   |
| worktree run, new workstream | orchestrator launched, `running` not yet committed (`workstream-lifecycle.ts:184-188`) | `find` is `incomplete`; `resume` asks whether the orchestrator session is alive before it launches one, and adopts it if so                          |
| worktree run, new workstream | fully created, not acknowledged                                                        | `find` is `live`; adopt                                                                                                                              |
| feed workstream              | todo added, not acknowledged                                                           | `find` is `live`; adopt                                                                                                                              |
| hand to bot                  | item opened, delivery `pending`                                                        | `find` is `incomplete`; `resume` delivers                                                                                                            |
| hand to bot                  | delivery `sending`, session launch not confirmed                                       | `find` is `incomplete`; `resume` asks the launcher whether the recorded session exists: yes marks it `delivered`, no launches it, cannot tell throws |
| hand to bot                  | delivery `queued` while the bot is paused                                              | `find` is `live`; adopt; the queue drain goes through the same protocol                                                                              |
| hand to bot                  | delivery `delivered`, not acknowledged                                                 | `find` is `live`; adopt                                                                                                                              |
| any                          | the launcher threw and the effect is unknown                                           | the step is `reconciling` with its slot; `find` decides                                                                                              |
| any                          | acknowledged                                                                           | nothing to do                                                                                                                                        |
| issue action                 | anywhere                                                                               | the action and its step commit together, so it either happened and is recorded or did neither                                                        |

#### Worktree run

Back-link: [SC-17](./logic.md#starting-work), [SC-28](./logic.md#starting-work), [SC-29](./logic.md#while-a-run-is-in-progress).

A one-off run attaches to a workspace that already exists; `createOneOffRun` creates no worktree (`workstream-one-off-create.ts:143-226`). So this launcher has two effects, both reconciled (accepted by the owner, 2026-12-11).

1. **Worktree** (git projects only). `runtime.createManagedWorktree` (`src/main/runtime/workspaces/workspace-creation.ts:46`) with `repoSelector`, `name`, `baseBranch` and `branchNameOverride` from the intent (`src/main/runtime/runtime-managed-worktree-create-types.ts:19-27`), and no `startupAgent`. The headless automation launch is the precedent (`src/main/automations/headless-automation-agent-launch.ts:88`). The intent's branch is `<branch prefix>/<issue id lowercased>-<suffix>`, where the suffix is the first 10 hex characters of `sha256(stepKey)` and `stepKey` is the full `<runId>/<stepId>`. A run id's leading characters are its prefix and a timestamp, and they omit the step, so they are not used. The adapter looks for a worktree on that branch in that repo before it creates one, and git refuses a second worktree on a branch that is already checked out. The branch is the same on every attempt, which is how Retry reuses the worktree.
2. **One-off run.** `service.oneOff.create(input)` (`src/main/fork-workstreams/workstream-one-off-runs.ts:15`) with the tracker `{ provider: 'quirky', key: issue.id, title, issueKind }`, so the brief comes from the issue (`workstream-tracker-brief.ts:23`), plus `origin`, `pinnedDefinition` and `startedBy: { kind: 'workflow', workflowName, runId }`.

In a folder project there is no step 1. `workspaceKey` is `folderWorkspaceKey(folder.id)` (`src/shared/workspace-scope.ts:11`) and the run happens in the folder.

CONTRACT: `src/main/fork-workstreams/workstream-one-off-create.ts`, `workstream-one-off-runs.ts`

```
type OneOffCreateInput = { …existing fields; origin?: WorkflowOrigin; pinnedDefinition?: PipelineDefinition }
WorkstreamOneOffRuns.findByOrigin(stepKey: string): Workstream | null      // highest attempt, archived included
WorkstreamOneOffRuns.resumeCreate(id: string, pinnedDefinition?: PipelineDefinition): Promise<Workstream>
Workstream.origin?: WorkflowOrigin | null
```

- `origin` is stored on the record. `workstreamSchema` is a `z.looseObject` (`workstream-schema.ts`), so older builds keep and ignore it. Add `'workflow'` to the starter kind's `openEnum` (`workstream-schema.ts:136-138`).
- **Idempotent create.** `createOneOffRun` runs under the create lock (`workstream-lifecycle.ts:74-86`). With an `origin`, its first act under that lock is `findByOrigin(origin.stepKey)`: an unarchived record is returned through `resumeCreate` and nothing is provisioned. `findByOrigin` scans `book.all()` the way `findActiveOneOff` does (`workstream-one-off-create.ts:102-112`), then the provisioning journal.
- **Provisioning journal: identity before the first effect.** `provisionRecord` makes a folder, a home folder workspace and an orchestration run row before `book.insert` persists anything that carries the origin (`workstream-one-off-create.ts:234-297`). A crash in that window would leave effects no lookup can find. So a create that has an `origin` writes a journal entry first.

CONTRACT: `src/main/fork-workstreams/workstream-provisioning-journal.ts` (new)

```
type ProvisioningEntry = {
  stepKey: string; attempt: number
  workstreamId: string                     // minted before any effect
  slug: string; folderPath: string         // chosen before the folder is made
  orchestratorSessionId: string            // minted before any effect
  createdAt: string
}
class ProvisioningJournal {
  begin(entry: ProvisioningEntry): Promise<void>            // durable before it returns
  find(stepKey: string): ProvisioningEntry | null
  finish(stepKey: string): Promise<void>                    // after book.insert
}
```

- One JSON file per entry under `<workstreams dir>/provisioning/`, written with the durable writer the record store uses (`workstream-store.ts:63-74`).
- `provisionRecord` with an origin takes its workstream id, slug, folder path and session id from the entry, and looks each effect up by that pre-chosen identity before making it: the folder by its path, the home folder workspace by that folder path, the orchestration run by the workstream id. The run lookup needs a new `ports.findRunByWorkstreamId`.
- `book.insert` uses the entry's workstream id, then `finish` removes the entry. An entry whose record exists is removed by `resume`.
- `find(stepKey)` on the launcher returns `incomplete` for a journal entry with no record, so recovery starts at the first effect, not at the record.
- Creates without an origin are unchanged and write no journal.
- A record is **live** when it has a member, a `pipelineRun`, and `orchestrator.state === 'running'`. Anything less on an unarchived record is `incomplete`.
- `resumeCreate` finishes the same record, under `book.serialize(id)`, doing only what is missing: attach the member, apply the pipeline, launch the orchestrator.
  - Before launching an orchestrator it asks the runtime whether the record's `orchestrator.agentSessionId` has a live session. `ports.launchOrchestrator` runs before `running` is committed (`workstream-lifecycle.ts:184-188`), so `starting` does not mean "not started". A live session is adopted by committing `running`.
  - If liveness cannot be determined, `resumeCreate` throws and the step stays `reconciling`.
  - It never removes the record.
- **No rollback on this path.** With an `origin`, `createOneOffRun` and `createLocked` do not call `rollbackCreatedWorkstream` (`workstream-one-off-create.ts:203-206,221-224`, `workstream-lifecycle.ts:138`) once provisioning has begun. They leave what exists, throw, and the step is `reconciling`. That rollback swallows worker-stop and cleanup failures and can return with the record still there (`:325-338`), so it cannot prove the work is gone.
- **An orchestrator that "did not start" is not a refusal.** `launchOrchestrator` catches every launch exception and records `stopped` (`workstream-lifecycle.ts:184-199`), which does not show that no session began. With an `origin`, a `stopped` result after a fresh launch is treated like `starting`: `resume` asks whether the session is alive before it launches again.
- **Giving up is a separate, proven operation.** After 3 failed `resume` calls the adapter may call `abandonCreate`:

CONTRACT: `src/main/fork-workstreams/workstream-one-off-runs.ts`

```
abandonCreate(id: string): Promise<{ proven: boolean; remaining: string[] }>
```

- It stops the orchestrator and stage sessions and confirms each is gone, releases workers and confirms none remain, and only then removes the record, its folder, its home workspace and its journal entry. Unlike the rollback, it reports every step it could not confirm in `remaining` and removes nothing after the first one.
- `proven: true` makes the next `find` return `none` for the key, and the engine fails the step with "couldn't start" and frees the slot. That is the only way a launch that began ends as a failure.
- `proven: false` leaves the step `reconciling` with `needs_attention = 'launch-uncertain'` and its slot.
- **Pinned pipeline.** With `pinnedDefinition`, `validatePipelineBeforeCreate` and `onPipelineApplyOnCreate` (`pipeline-registration.ts:288-301`) must not read the live library. Validate the pinned definition with `validatePipelineDefinition` (`src/shared/fork-workstreams/pipeline-validation.ts:261`) and pass it to `applyPipeline` in place of `entry.definition` (`pipeline-apply-ops.ts:52-53`). A pipeline that was edited, broken or deleted after approval then cannot block or change an approved launch. The field is on the internal call only, not on the RPC schema, so no client can pin an arbitrary definition.
- `refused` results, all from checks that run before the journal entry is written: `one_off_run_active` for a different key, `workspace_in_other_workstream` (`workstream-one-off-create.ts:152-167`), and `pipeline_invalid` for the pinned definition. `one_off_orchestrator_unavailable` (`:221-224`) is not one of them on this path.
- Status, from the record:
  - `oneOff.outcome === 'finished'` is done with `oneOff.prUrl`
  - `'stopped'` or `'worktree-removed'` is failed with that reason
  - unarchived is running. `attention` is set when the current stage's status is `waiting-on-you`, or `pipelineRun.orchestratorUnresponsiveSince` is not null (`workstream-pipeline-types.ts:121,267`), which is what the pipeline monitor writes when it flags a run stuck (`pipeline-monitor.ts:433-435`).
  - no record is gone
- A pipeline has no failed state (`PipelineRunStatus`, `workstream-pipeline-types.ts:114`). A stuck pipeline is `running` with `attention`; see [Waits, completion and the tick](#waits-completion-and-the-tick).

#### New workstream

- `WorkstreamLifecycle.create` (`workstream-lifecycle.ts:69`) with `name` from the intent title, the quirky tracker, `pipelineId`, `anchorRepoId: plan.repoId`, `workerBase`, `origin` and `pinnedDefinition`. Add `origin?`, `pinnedDefinition?` and `workerBase?` to `WorkstreamCreateParams` on the internal path only.
- **The approved base is stored and enforced.** `WorkstreamCreateParams` has no base today (`workstream-types.ts:255-263`), and a worker's base comes from its own start parameters (`src/main/runtime/rpc/methods/orchestration/worker/worker-worktree-creation.ts:96,126`).
  - `Workstream.workerBase?: { repoId: string; baseRef: string } | null` is set from `plan.repoId` and `plan.baseRef` at create and stored on the record (`workstreamSchema` is a `looseObject`).
  - When a workstream has `workerBase`, worker worktree creation for a worker in that repo uses `workerBase.baseRef` as `baseBranch` and ignores a different one in the worker's parameters. Workers in other repos are unaffected. Apply it at the one place both the local and the federated worker start reach worktree creation; check both entry points.
  - A workstream without `workerBase` behaves as it does today.
- The provisioning journal and the no-rollback rule from [Worktree run](#worktree-run) apply to `createLocked` in the same way, with `abandonCreate` on `WorkstreamService`.
- `createLocked` (`workstream-lifecycle.ts:88`) gets the same first act under the create lock: a record with this `stepKey` is returned through a `resumeCreate` that also launches the liaison when it is missing.
- `tracker_already_linked` (`workstream-lifecycle.ts:105-110`) for a workstream with a different key is `refused` with "QRK-215 is already linked to workstream <name>".
- Status: `pipelineRun.status === 'completed'` is done; `archivedAt !== null` before that is failed with "the workstream was archived"; otherwise running, with `attention` by the same rule as a one-off. The PR URL is read with the same `draftPrUrlOf` rule as one-offs (`workstream-one-off-create.ts:117-129`); export that function.

#### Feed workstream

- `WorkstreamService.addTodo(id, { text, by, origin })` (`workstream-service.ts:387`). `Todo` gains `origin?: WorkflowOrigin`; `todoSchema` is a `z.looseObject` (`workstream-schema.ts:110`). The text is `<issue id> <title>`.
- Inside the same record mutation, `addTodo` returns the existing todo when one has this `stepKey`. That is the idempotency.
- Status: `state === 'done'` is done; the workstream archived is failed; otherwise running. There is no remove operation for todos, so archive is the only Failed case (accepted by the owner). A todo that is somehow missing from an unarchived workstream is reported as `gone` and fails the step.
- A target workstream that is archived or missing at launch is `refused`.

#### Hand to bot

Bot items are opened only by the bot's own agent today (`bot-verb-runner.ts:182`), and a `BotTrigger` has no id (`bot-trigger-queue.ts:11-27`). The host gains its own way in (accepted by the owner).

CONTRACT: `src/main/bots/bot-runtime.ts`, `bot-store.ts`

```
BotRuntime.openItemForWorkflow(input: { botId: string; title: string; text: string; externalKey: string; lineage: WorkflowLineage }): Promise<{ item: BotItem; delivered: boolean }>
BotRuntime.findItemsByExternalKey(externalKey: string): BotItem[]
BotRuntime.deliverWorkflowItem(itemId: string): Promise<'delivered' | 'queued'>      // idempotent; throws when it cannot tell
BotRuntime.onItemClosed(listener: (item: BotItem) => void): () => void

type BotItemDelivery = {                   // new nullable columns on the item row
  state: 'pending' | 'queued' | 'sending' | 'delivered'
  sessionId: string | null                 // minted before the launch; set with 'sending'
  chatId: string | null
}
```

- `externalKey` is the `stepKey`, stored with `attempt` and the lineage in new nullable columns. A partial unique index on `external_key` over open items is the idempotency. Bots schema goes from 3 to 4 (`bot-database.ts:8`).
- `openItemForWorkflow` inserts the item with delivery `pending`, or returns the open one for that key, then calls `deliverWorkflowItem`.
- **Delivery is recorded before and after the effect, and it never reuses a session.** The ordinary `deliver` path cannot be made provable: `startChat` saves the chat before it launches the session (`bot-chats.ts:389-392`), and the existing-session path sends the text before it saves the item id on the chat (`:336-345`). A chat that carries the item therefore does not show the text arrived, and a resend into a live session would be a second prompt. `deliverWorkflowItem` runs in the bot's serialized chain (`bot-chats.ts:268-270`) and does this:
  1. `delivered`: return.
  2. The bot is paused or all bots are: in one bots database transaction, push the trigger to the bot's queue (`bot-trigger-queue.ts:58`; the queue lives in the same database) and set `queued`. A full queue closes the item as canceled, as today (`bot-runtime.ts:164-173`). The scheduler's drain calls `deliverWorkflowItem` for a queued workflow trigger and never the ordinary path.
  3. `sending` with a `sessionId`: ask the launcher whether that session exists. Yes: set `delivered`. No: go to step 5 with the same session id. Cannot tell: throw.
  4. `pending` or `queued` and runnable: mint a session id and a chat id, and set `sending` with both. This write is durable before anything is launched.
  5. Start a **new chat** for the item with that session id through `startChat`, which must accept a pre-minted session id and chat id. A workflow item never goes down the existing-session branch.
  6. Set `delivered`.
- Postcondition: the item's prompt is launched in exactly one session. A crash at any point leaves a state from which the next call either proves the launch happened or knows it did not.
- `find` on the launcher reports `live` for `delivered` and `queued`, and `incomplete` for `pending` and `sending`.
- The bot's pause and queue apply as they do to any trigger ([SC-27](./logic.md#starting-work)).
- `closeItem` (`bot-runtime.ts:127-162`) calls the listeners after it saves. It already returns null for an item that is closed, so a listener fires once.
- Status: item `done` is done; `canceled` is failed with the close note; `cappedAt !== null` is failed with "the bot hit its cap"; an open item is running. A full queue closes the item as canceled (`bot-runtime.ts:164-173`), which arrives as failed.
- `startBots` returns null in serve mode (`bot-registration.ts:225-226`), so `handToBot` is null there. Validation reports `bots_unavailable`, and a step that reaches launch is `refused` with "Bots don't run on this host".

### Waits, completion and the tick

Back-links: [Data flow](./logic.md#data-flow) step 4, [SC-29 to SC-32](./logic.md#while-a-run-is-in-progress), [SC-44](./logic.md#where-you-see-it).

**Completion of active steps.** The engine calls `launcher.status(resource)` for the affected step when a signal arrives, and for every active step on each tick. Signals:

| Source                    | Hook                                                                                                                                      | Covers                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Workstream record changes | `WorkstreamService.onChanged(id)` (`workstream-service.ts:86`), a multi-listener bus fed by every commit (`workstream-record-book.ts:64`) | pipeline completed, one-off archived with its outcome, workstream archived, todo done |
| Bot item closed           | `BotRuntime.onItemClosed` (new)                                                                                                           | hand to bot                                                                           |
| Tick                      | `status()` for each active step                                                                                                           | anything missed, and bot caps                                                         |

`onPipelineCompleted` is a single-subscriber dependency already taken by the one-off archive (`pipeline-registration.ts:221`, `pipeline-context.ts:138`). Do not add a second consumer there; the record bus sees the same change.

On a terminal status the engine records the output in one transaction: `done` with `result_json.prUrl`, or `failed` with the reason. The step ends, the slot is released, the queue drains, and the cursor moves. A step with `detached = 1` ends the same way but moves no cursor.

**Stuck work needs attention and keeps its slot.** When `status` returns `running` with an `attention` reason, the engine sets `needs_attention = 'stuck-pipeline'` with the reason, writes a `needs-attention` event and notifies once. The step stays `active`, so nothing launches over it. The banner, the Active tab and Needs you show it as Needs attention. The flag clears when `status` returns `running` with no reason.

**Waits.** Entering a wait sets `wait_until = now + timeout` and evaluates the wait at once, which is how an event that already happened passes immediately ([SC-32](./logic.md#while-a-run-is-in-progress)).

| `for`           | Met when                                                      | Not met when                                                                                           |
| --------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `pr_merged`     | the review for the nearest earlier step's `prUrl` is `merged` | no `prUrl` ("no PR"), the review is `closed` ("closed unmerged"), or `wait_until` passed ("timed out") |
| `branch_merged` | the launched worktree's branch is merged by the guard's rule  | the branch is abandoned by the guard's rule, or timed out                                              |
| `approval`      | its offer is approved                                         | its offer is dismissed ("dismissed"), or timed out                                                     |
| `days`          | `days` have passed since the step was entered                 | `wait_until` passed first ("timed out")                                                                |

- **Every wait has a timeout**, 7 days by default, and takes `not_met` when it passes. For `days`, validation requires `timeout` to be longer than `days`; a shorter one is a `schema` problem, because the wait could never be met.
- **An approval wait has its own offer.** Entering it inserts a `workflow_offers` row with `kind: 'wait'` and no plan, sets the run `pending`, and requests attention. `approve({ offerId })` takes `met`. `dismiss` with that `offerId` takes `not_met` and the run continues on that path. A timeout marks the offer `ended`. No plan hash is involved, and nothing launches from it.

`continueWait` takes the `met` output and writes `wait-overridden` with the caller as actor. The step's `output_reason` is `manual override`, never the event ([SC-44](./logic.md#where-you-see-it)).

CONTRACT: `src/main/issues/workflows/workflow-launch-ports.ts`

```
interface ReviewProbe {
  byBranch(input: { repoId: string; branch: string; headCommit: string | null; known?: ReviewIdentity | null }): Promise<ReviewProbeResult>
  byUrl(prUrl: string): Promise<ReviewProbeResult>
  containedInBase(input: { repoId: string; commit: string; baseRef: string }): Promise<'yes' | 'no' | 'unknown'>
  branchHead(input: { repoId: string; branch: string }): Promise<{ head: string } | 'missing' | 'unknown'>
}
type ReviewIdentity = { provider: 'github' | 'gitlab'; repo: string; number: number }
type ReviewProbeResult =
  | { state: 'open' | 'draft' | 'merged' | 'closed'; identity: ReviewIdentity; headSha: string | null }
  | { state: 'none' }
  | { state: 'unknown'; reason: string }
```

- The runtime implementation calls `getHostedReviewForBranch` (`src/main/source-control/hosted-review.ts:27`) with the repo's path and execution host. It covers GitHub and GitLab (`src/shared/hosted-review.ts:11`), and it needs a repo path, not a worktree.
- **Always pass the branch's commit as `currentHeadOid`.** A merged pull request found by branch name is hidden when the HEAD the lookup compares against is not one of its commits (`src/main/github/client/lookup/branch-lookup-resolution.ts:99-141`), and without an explicit oid the lookup reads the HEAD of the repo's main checkout, which is not the filing branch. Passing the guard's `head_commit` makes the membership check about the right commit, so a squash merge of that branch is reported as `merged`.
- **Once a review is found, ask for it by identity.** Later probes pass `linkedGitHubPR` or `linkedGitLabMR` from the stored provider, repo and number, which an explicit link exempts from the hiding rule. A deleted branch no longer matters, and a branch name reused for new work cannot substitute its own review.
- `containedInBase` runs `git fetch --no-tags origin <base branch>` and then `git merge-base --is-ancestor <commit> <baseRef>` through `gitExecFileAsync` (`src/main/git/command-runner/git-exec-file.ts:124`) at the repo path. Both commands name one ref, which keeps to the scan-safety rules in `docs/reference/git-workflow.md`. Exit 1 is `no`. Any other failure is `unknown`.
- A repo on an SSH host has no local path to run git in (`createRepoGitExec` returns null for it, `src/main/source-control/repo-default-branch.ts:52`). `containedInBase` and `branchHead` return `unknown` there, and only the review state can release a guard.
- The engine probes one review at most once per 5 minutes on the tick. The branch lookup also coalesces reads for 2 minutes (`src/main/github/client/lookup/pr-for-branch-outcome.ts:48-72`). This bounds `gh` use.
- **Fast path.** `observeIssuePullRequest` (`quirky-runtime-issues.ts:142`) also calls `engine.notePullRequest({ repoId, branch, number, state, headSha })`. The desktop feeds it while a worktree is visible (`src/main/ipc/github-pr-refresh-handlers.ts:63-86`). That poll is renderer-driven, GitHub-only, and stops after a merge (`src/shared/review-refresh-policy.ts:28`), so it is an accelerator and never the only path.

**The tick.** `workflow-tick.ts`, every 60 seconds with an unref'd `setInterval` and a re-entrancy guard, as `BotScheduler` does (`src/main/bots/bot-scheduler.ts:13,79-93`). The first tick runs at `start()`. In order:

1. Replay `workflow_change_log`, in order.
2. Reconcile steps in `launching` or `reconciling`.
3. Poll active steps, and set or clear Needs attention.
4. Probe held branch guards and evaluate waiting steps, including timeouts.
5. `detectTimeCrossings`.
6. Drain the queue.
7. Re-resolve plans for steps in `approval`, superseding offers whose plan changed.
8. Delete expired manual reservations.

Each stage is wrapped so one failure does not stop the others. The clock is injected (`IssuesServiceOptions.now`, `issues-service.ts:87`).

### Branch guard

Back-links: [SC-12](./logic.md#guards), [SC-13](./logic.md#guards), [Firing once and guardrails](./logic.md#firing-once-and-guardrails).

**Decision: the guard reads `filedBy` and keeps its own row.** `filedBy` already persists `worktreeId`, `branch` and `commit` on the issue (`issue-types.ts:54-65`, captured by `worktreeFacts`, `quirky-runtime-issues.ts:242-251`), and nothing deletes them when a worktree goes away. The PR linker cannot serve here: it resolves its scope from a live worktree and returns silently when the worktree is gone (`pr-issue-linking.ts:112-118`), and it skips folder projects (`:122`).

- **Applies** when the issue's `filedBy.kind` is not `human`, `filedBy.branch` is set, and the project key does not start with `folder:` (`issue-project-resolution.ts:15-16`). A folder project never holds ([SC-28](./logic.md#starting-work)).
- **Row.** Detection inserts `workflow_branch_guards` with `repo_id` parsed from `filedBy.worktreeId` (a worktree id is `` `${repoId}::${path}` ``, `src/shared/worktree/types.ts:103`), `branch`, `head_commit = filedBy.commit` and `status = 'unchecked'`, and a `branch` row in `workflow_run_holds`.
- **Probe**, right after commit and on each tick:
  1. Resolve `base_ref` once: the live worktree's `baseRef` when it still exists, else the repo default.
  2. If `branch` is the base branch, the status is `merged` (filed on main).
  3. `review.byBranch` with `headCommit: head_commit` and the stored identity when there is one. `merged` gives `merged`. `closed` gives `abandoned` with "PR closed without merging". The first review found stores its provider, repo and number on the row, and every later probe asks for that review. This is what makes a deleted branch and a reused branch name safe: a review opened later on the same name is a different identity and is never read for this guard.
  4. `review.branchHead`. A head updates `head_commit`.
  5. `review.containedInBase(head_commit)`. `yes` gives `merged`.
  6. Branch `missing`, no review or a closed one, and not contained: `abandoned` with "branch deleted".
  7. Any `unknown` with no positive answer: `unknown` with "can't check the branch right now". Retry on the next tick ([SC-13](./logic.md#guards) c).
  8. Otherwise `open`.
- **On `merged`:** write `released`, delete the `branch` hold, and re-evaluate the run's other holds. With none left, re-check the issue against the trigger and set the run `advancing`, or `dropped` when it no longer matches. With a pause still in force the run stays `held` for that reason alone.
- **A deleted worktree** changes nothing ([SC-13](./logic.md#guards) b): the row holds the repo and branch.
- **`release`:** `now` removes the `branch` hold whatever the guard says (Release now), and the `chain-depth` hold when that is what holds the run. `against-base` is the same call, offered on the abandoned banner as Run against main. Both write `released` with the caller as actor. Neither removes a pause hold; only resuming does.
- Invariant: nothing in this section launches work. A guard only moves a run from `held` to `advancing` or `dropped`.

### Workflow files and revisions

Back-links: [Data flow](./logic.md#data-flow) (files), [SC-37](./logic.md#editing-workflows), [SC-38](./logic.md#editing-workflows), [SC-42](./logic.md#editing-workflows), [Workflows and editor](./logic.md#workflows-and-editor).

**Decision: the database holds the revisions and the file is the working copy.** A run pinned to revision 3 has to read revision 3 after the file moved on, and the last valid revision has to survive a broken file. Both need a store the user cannot hand-edit.

CONFIG: layout

```
<profile storage directory>/issues/issues.db
<profile storage directory>/issues/workflows/<project-dir>/<slug>.yaml
```

- The profile storage directory is the one the issue store uses (`quirky-runtime-issues.ts:43`, `issue-store.ts:32-33`). `<project-dir>` is the project key with `:` replaced by `-` (`project-<id>`, `folder-<id>`).
- This differs from the pipeline library, which sits beside the workspace directory (`pipelinesRootForWorkspaceDir`, `pipeline-store.ts:25`). Workflows are per project and per profile, like the issues they act on.
- The file holds the definition only. `enabled` and `position` are columns, so no file edit can turn a workflow on.

CONTRACT: `src/main/issues/workflows/workflow-revisions.ts`

```
saveWorkflow(input: { projectKey: string; slug: string | null; yaml: string; ifRevision?: number;
                      source: 'editor' | 'cli' | 'file' | 'template'; byUser: boolean }, actor: IssueActor): SaveWorkflowResult
setEnabled(input: { workflowUid: string; enabled: boolean; byUser: boolean }, actor: IssueActor): SaveWorkflowResult
reviewRevision(input: { workflowUid: string; rev: number; contentHash: string; decision: 'accept' | 'reject' }, reviewer: HumanReviewer): WorkflowDetail
reorder(input: { projectKey: string; slugs: string[] }, actor: IssueActor): void
setArchived(input: { workflowUid: string; archived: boolean; byUser: boolean }, actor: IssueActor): SaveWorkflowResult

type HumanReviewer = { readonly human: true; actor: IssueActor; surface: 'desktop' | 'phone' }   // branded
humanReviewerFrom(context: Pick<RpcContext, 'caller' | 'clientKind'>): HumanReviewer                  // the only constructor; throws caller_not_allowed

type SaveWorkflowResult =
  | { status: 'saved'; workflow: WorkflowDetail }
  | { status: 'proposed'; workflow: WorkflowDetail; proposedRev: number }
```

- Preconditions: the YAML passes `parseWorkflowYaml` and `validateWorkflow`. Otherwise `IssuesError('invalid_argument', …, { problems })` and nothing is written.
- `ifRevision` that is not the newest `rev` gives `IssuesError('conflict', …, { reason: 'stale_revision' })`.
- **The review rule** ([SC-42](./logic.md#editing-workflows)). With `byUser === false`:
  - a save to an enabled workflow inserts the revision as `proposed`
  - `setEnabled(true)` inserts a `proposed` copy of the newest revision with `proposes_enable = 1`
  - a save to a disabled workflow, a create, `setEnabled(false)` and `reorder` take effect at once
  - With `byUser === true` everything takes effect at once.
- A workflow has at most one `proposed` revision. A new proposal marks the old one `rejected` with the reason "replaced".
- Going live: the previous `live` row becomes `superseded`, `live_rev` moves, the file is rewritten, and `armed_at` is set when the trigger changed.
- `reviewRevision` accept makes the proposal live and enables the workflow when `proposes_enable = 1`. Reject marks it `rejected` and changes nothing else. The event reads as in the scenario: "Rev 5 proposed by Claude in qrk-250, accepted by you".
- **Only a person can decide a proposal, and the revision service enforces it.** `reviewRevision` takes a `HumanReviewer`, which only `humanReviewerFrom` can build, and that function requires `hasUserTransportProvenance` (`src/main/runtime/rpc/user-transport-provenance.ts:10-15`). Every entry point, including the Needs you answer path, has to go through it. A runtime-paired caller, which `needsYou.answer` otherwise accepts (`assertActor`, `src/main/runtime/rpc/methods/needs-you.ts:107-116`), is refused here.
- `contentHash` must equal the proposal's `content_hash`, and the proposal must still be `proposed`. Otherwise `IssuesError('conflict', …, { reason: 'proposal_changed' })`. A reviewer can only accept the text they were shown.
- **Archive.** `setArchived(true)` sets `archived_at`, clears `enabled`, rejects an open proposal with the reason "archived", records `archived_after_uid` (the workflow listed just above it, or null when it was first), removes the workflow from the ordered list and removes its file. It is never matched again. In-flight runs finish on their pinned revision. The workflow, its revisions and its runs stay readable under Archived.
- **Restore puts it back in its old place, disabled** ([SC-48](./logic.md#where-you-see-it)). `setArchived(false)` clears `archived_at`, leaves `enabled` off, rewrites the file, and inserts the workflow directly after the workflow named by `archived_after_uid`.
  - If that workflow is itself archived now, follow its own `archived_after_uid`, and so on, until a listed workflow or null is reached. Null means the top of the list.
  - The anchor is a neighbour, not a number, so a list that was reordered while this workflow was archived keeps its new order and the restored workflow lands after the same neighbour, wherever that neighbour now is.
  - Positions are renumbered in the same transaction.
- There is no hard delete. An agent may archive, and a restored workflow comes back disabled, so neither needs a proposal.
- A new workflow is created disabled with `position = max + 1`.
- Invariant: only a `live` revision is ever matched, and in-flight runs keep reading the `definition_json` of their own `workflow_rev`.

CONTRACT: `src/main/issues/workflows/workflow-file-store.ts`

```
class WorkflowFileStore {
  constructor(root: () => string, revisions: WorkflowRevisions, now?: () => number)
  watch(): void; stop(): void
  materialize(projectKey: string): Promise<void>            // write any missing or stale file from its live revision
  restore(workflowUid: string): Promise<void>               // rewrite the file from the live revision
  moveProject(fromKey: string, toKey: string): Promise<void>
}
```

- Writes are atomic (temp file, then rename) and serialized, as in `PipelineStore` (`pipeline-store.ts:33,229`). The watcher is `fs.watch(dir, { persistent: false })` per project directory, ignoring dot files and anything not ending `.yaml` (`pipeline-store.ts:176-201`).
- **Own writes are tracked by what was written, not by which revision is newest.** Every write the store makes (going live, `restore`, `materialize`, a project move) first sets `workflows.materialized_hash` to the hash of the text, in a transaction, and then writes the file. On a watch event the store reads the file and compares its hash with `materialized_hash`. Equal means its own write, or no change: do nothing. `PipelineStore` makes no such distinction.
  - The newest revision is the wrong thing to compare with. When a proposed or rejected revision is newer than the live one, restoring the live YAML differs from the newest revision and would look like an outside edit, producing a replacement proposal.
  - A crash between setting the hash and writing the file leaves the old file; the next `materialize` writes it. A file whose hash matches neither `materialized_hash` nor the live revision is an outside edit.
  - An outside edit whose text equals the open proposal's `content_hash` is ignored; it proposes nothing new.
- **Outside edit, valid:** `saveWorkflow` with `source: 'file'`, `byUser: false` and the actor `{ kind: 'unknown-agent' }`. An enabled workflow therefore gets a proposal, because an edit made outside Quirky cannot be shown to come from a person.
- **Outside edit, invalid:** set `file_state = 'invalid'` and `file_problems_json`. The live revision keeps running. The editor shows the notice with Show diff (file against live revision) and Restore ([SC-38](./logic.md#editing-workflows)).
- **New file:** a new disabled workflow whose slug is the file name.
- **Deleted file:** for a workflow that is not archived, `file_state = 'missing'`. The workflow keeps running and the editor offers Restore file. Deleting the file does not archive the workflow.
- A watcher that errors is closed and re-armed on the next tick. `PipelineStore` does not re-arm (`pipeline-store.ts:190-196`); do not copy that.

**Project re-key.** `applyProjectKeyRemaps` (`issues-projects.ts:229`) is the only place a project key changes, and it runs when the catalog fingerprint changes (`issues-service.ts:395-399`). Add `workflows`, `workflow_runs` and `workflow_events` to `REKEYED_TABLES` (`issues-projects.ts:226`), so the rows move in the same transaction as the issues. After that commit the engine calls `moveProject(from, to)` for each remap: rename the directory when the target does not exist, else move the files that do not collide. The move is best effort. `materialize` runs for every project at engine start and after a re-key, so a crash between the row move and the directory move heals from the revisions. A project rename that keeps its key touches nothing.

### RPC

Back-links: [Data flow](./logic.md#data-flow) (compatibility), [SC-46](./logic.md#where-you-see-it), [SC-47](./logic.md#where-you-see-it).

CONFIG: capability

```
ISSUE_WORKFLOWS_RUNTIME_CAPABILITY = 'issue-workflows.v1'     // src/shared/issues/workflows/workflow-capability.ts
```

Add it to `RUNTIME_CAPABILITIES` after `'issues.v1'` (`src/shared/protocol-version.ts:217`). `getStatus` filters the list (`src/main/runtime/quirky-runtime-get-status.ts:125`); drop the flag when the issues service is unavailable.

SCHEMA: `src/shared/rpc-contract/issue-workflows-params.ts`, methods defined with `defineMethod` (`src/main/runtime/rpc/core.ts:192`), all `permission: 'workspace'`

```
issues.workflows.list       { target }                                   -> { workflows: WorkflowSummary[]; settings: WorkflowHostSettings }
issues.workflows.get        { target, workflow, rev? }                   -> { workflow: WorkflowDetail }
issues.workflows.validate   { target, workflow?, yaml }                  -> { problems: WorkflowProblem[] }
issues.workflows.save       { target, workflow?, yaml, ifRevision? }     -> SaveWorkflowResult
issues.workflows.setEnabled { target, workflow, enabled }                -> SaveWorkflowResult
issues.workflows.reorder    { target, workflows: string[] }              -> { workflows: WorkflowSummary[] }
issues.workflows.review     { target, workflow, rev, contentHash, decision } -> { workflow: WorkflowDetail }  // a person only
issues.workflows.archive    { target, workflow }                         -> SaveWorkflowResult
issues.workflows.restore    { target, workflow }                         -> SaveWorkflowResult
issues.workflows.restoreFile{ target, workflow }                         -> { workflow: WorkflowDetail }
issues.workflows.list       { target, archived: true }                   -> the archived workflows, same shape
issues.workflows.matches    { target, workflow }                         -> { workflowRev: number; issues: string[] }           // issues the live trigger matches now
issues.workflows.preview    { target, workflow, issues: string[] }       -> { workflowRev: number; items: WorkflowRunPreview[]; capSummary: CapSummary }
issues.workflows.test       { target, workflow, yaml?, issue, assume? }  -> WorkflowDryRun
issues.workflows.settings.set { paused?, onResume?, hostMaxActive? }     -> { settings: WorkflowHostSettings }
issues.workflows.runs.list  { target, states?, workflow?, issue?, limit?, beforeEventId? } -> { runs: WorkflowRunSummary[]; recent: WorkflowEvent[] }
issues.workflows.runs.get   { runId }                                    -> { run: WorkflowRunDetail }
issues.workflows.runs.start { target, workflow, workflowRev, items: { issue: string; stepId: string | null; planHash: string | null }[] } -> { runs: WorkflowRunSummary[] }
issues.workflows.runs.approve  { offerId }                               -> { run: WorkflowRunDetail }
issues.workflows.runs.dismiss  { runId, offerId? }                       -> { run: WorkflowRunDetail }
issues.workflows.runs.release  { runId, mode }                           -> { run: WorkflowRunDetail }
issues.workflows.runs.continue { runId, stepId }                         -> { run: WorkflowRunDetail }
issues.workflows.runs.retry    { runId, stepId? }                        -> { run: WorkflowRunDetail }
issues.workflows.runs.cancel   { runId }                                 -> { run: WorkflowRunDetail; continuing: ContinuingWork[] }

type WorkflowHostSettings = { paused: boolean; hostMaxActive: number; activeOnHost: number; heldByPause: number }
type WorkflowSummary = { uid; slug; name; position; enabled; archivedAt: number | null; pausedReason; claimsIssue; approval; maxActive; active; liveRev;
                         proposedRev: number | null; fileState; matchesToday: number; triggerSummary: string }
type WorkflowDetail = WorkflowSummary & { yaml: string; definition: WorkflowDefinition; problems: WorkflowProblem[];
                         proposed: { rev: number; yaml: string; contentHash: string; author: IssueActor; proposesEnable: boolean; createdAt: number } | null }
type WorkflowRunSummary = { id; workflowUid; workflowName; workflowRev; issueId; issueTitle; origin; claiming; state;
                         holds: { reason: WorkflowHoldReason; detail: string | null }[];
                         stateReason; cursorStepId; stepIndex; stepCount; queuePosition: number | null; offer: WorkflowOffer | null;
                         needsAttention: string | null; failure: { stepId: string; reason: string } | null;
                         resource: StepResource | null; guard: { branch: string; status: string } | null;
                         createdAt; updatedAt }
type WorkflowRunDetail = WorkflowRunSummary & { definition: WorkflowDefinition; steps: WorkflowStepView[]; events: WorkflowEvent[] }
type WorkflowStepView = { stepId; kind; state; output; outputReason; needsAttention: string | null; plan: PinnedPlan | null; resource: StepResource | null;
                         result: { prUrl?: string; filedIssueId?: string; error?: string } | null; waitUntil: number | null;
                         attempts: { attempt: number; startedAt: number; endedAt: number | null; outcome: string | null; reason: string | null }[] }
type WorkflowRunPreview = { issueId; title; priority; matchesNow: boolean; startable: boolean; blockedBy: string | null;
                         heldBy: 'branch' | null; branch: string | null;
                         stepId: string | null; plan: PinnedPlan | null }     // the first start-work step this issue would reach, and its plan
type CapSummary = { workflowActive: number; workflowMax: number; hostActive: number; hostMax: number }
type WorkflowDryRun = { winner: { slug: string; position: number; matching: number } | null; alsoRuns: string[];
                         skip: string | null; guard: string; path: { stepId: string; output: string; explanation: string }[];
                         approval: { mode: 'ask' | 'auto'; summary: string } | null; cap: string; hold: string | null }
```

- Register `ISSUE_WORKFLOW_METHODS` beside `ISSUES_METHODS` (`src/main/runtime/rpc/methods/index.ts:78,112`). Bind every params schema there, then regenerate the catalog. COMMAND: `pnpm generate:rpc-params-catalog` (a generator, `package.json:71`, so it may run locally).
- Do not add these methods to the mobile routes (`src/main/runtime/runtime-rpc/runtime-rpc-mobile-method-routing.ts`); default deny keeps them off the phone. Mobile approves through `needsYou.answer`.
- **Actor.** Every handler resolves `ctx.runtime.resolveIssueActor(ctx, params.target)` (`quirky-runtime-issues.ts:93`), as the issue methods do (`src/main/runtime/rpc/methods/issues.ts:44-51`), and the actor is recorded on the event.
- **Person or agent.** `byUser = hasUserTransportProvenance(ctx.caller, ctx.clientKind)` (`src/main/runtime/rpc/user-transport-provenance.ts:10-15`): the desktop, or a paired device that is the mobile app. It is the test `assertUserTransport` uses for pipeline library writes (`src/main/runtime/rpc/methods/fork-workstreams/workstream-rpc-caller.ts:55`, `pipelines.ts:202`). Everything else, including `local-cli` and the avatar, is treated as an agent.
- `issues.workflows.review` builds its `HumanReviewer` with `humanReviewerFrom(ctx)` and passes it to the revision service, which is where the rule lives. `issues.workflows.settings.set` requires `byUser`. Both throw `PublicRpcError('unauthorized', 'caller_not_allowed', …)`, built the way `needs-you.ts:64-79` builds its errors. An agent accepting its own proposal would empty the rule, and the pause and host max are the owner's spend controls.
- Every other method is open to agents ([SC-42](./logic.md#editing-workflows) a), including `runs.approve`. That is the owner's choice: an agent may approve a run, and may not accept a revision.
- `archive` is open to agents. `restore` returns the workflow disabled, so enabling it afterwards is what the review rule covers.
- `IssuesError` codes map to the stable codes the issue methods already use; `conflict` exits 5 and `invalid_argument` exits 2 (`src/shared/public-rpc/error-contract.ts:19-28`).
- **Listing matches and previewing a run are separate.** `matches` only lists the open issues the live trigger matches now that have no in-flight run for this workflow; it backs "4 issues match today".
- `preview` takes explicit issues and does not require them to match. For each it returns the first start-work step a run from the issue's current state would reach and the plan a manual run would pin, through `preparePlan`. `matchesNow` is informational. `startable` is false, with the reason in `blockedBy`, only when the issue is closed or another claiming run or a manual reservation holds it (for a claiming workflow). This is what lets [SC-3](./logic.md#triggering) b start a manual run on an issue that no longer matches.
- Run on these calls `matches`, then `preview` for those issues. Run workflow… calls `preview` for its one issue. Both send `workflowRev`, and each ticked issue's `stepId` and `plan.hash`, back in `runs.start`, so the runs that start are the ones that were previewed ([SC-49](./logic.md#where-you-see-it)). In a preview, an issue whose filing branch is unmerged carries `heldBy: 'branch'` and is unticked by default in the dialog ([SC-6](./logic.md#triggering)).
- `test` runs `workflow-dry-run.ts`: the same matcher, claim check, gate logic and cap count as the engine, with no writes. `assume` maps step ids to outputs and defaults to `done` and `met`. Passing `yaml` tests an unsaved draft ([SC-40](./logic.md#editing-workflows)).
- `settings.set` with `paused: false` requires `onResume`. `start` removes the `paused` hold from every run and re-evaluates each run's other holds, so a run that is also held on a branch stays held. `dismiss` ends runs whose only hold was `paused` as `dismissed` and removes the hold from the rest ([SC-25](./logic.md#starting-work)).

### CLI

Back-links: [SC-46](./logic.md#where-you-see-it), [SC-42](./logic.md#editing-workflows).

Nested paths follow `issue decision …` (`src/cli/specs/issue.ts:96-130`), with handler keys as the space-joined path (`src/cli/handler-group-manifest.ts:164-175`). `issue` is already a top-level command (`src/main/startup/cli-command-names.ts:52`).

CONTRACT: commands (`src/cli/specs/issue-workflow.ts`)

```
quirky issue workflow list [--archived] [--json]
quirky issue workflow show <workflow> [--rev <n>] [--yaml] [--json]
quirky issue workflow create (--file <path|-> | --template <fix-a-bug|route-to-a-workstream|follow-up-after-merge>) [--name <text>] [--json]
quirky issue workflow edit <workflow> [--file <path|->] [--name <text>] [--max-active <n>] [--approval <ask|auto>] [--also-runs <true|false>] [--if-revision <n>] [--json]
quirky issue workflow enable <workflow> [--json]
quirky issue workflow disable <workflow> [--json]
quirky issue workflow archive <workflow> [--json]
quirky issue workflow restore <workflow> [--json]
quirky issue workflow order <workflow> <workflow>… [--json]
quirky issue workflow test <workflow> --issue <id> [--assume <step>=<output>]… [--file <path|->] [--json]
quirky issue workflow run <workflow> (--issue <id>… | --matches) [--json]
quirky issue workflow runs [--state <state,…>] [--workflow <workflow>] [--issue <id>] [--limit <n>] [--json]
quirky issue workflow approve <run-id> [--offer <offer-id>] [--json]
quirky issue workflow dismiss <run-id> [--json]
quirky issue workflow retry <run-id> [--step <id>] [--json]
quirky issue workflow cancel <run-id> [--json]
```

- `<workflow>` is the slug. All commands take the issue target flags (`--workspace`, `--project`, `--group`) through `issueTarget` (`src/cli/handlers/issue-arguments.ts`).
- Handlers call a `workflowRequest` modelled on `issueRequest` (`src/cli/handlers/issue-request.ts:14-38`): check `status.get` for the capability, throw `RuntimeClientError('unavailable', …)` with "Update Quirky on this host to use issue workflows" when it is missing, then call with `createOrchestrationCompatibilityEnvelope(process.env)` so the host can attribute the call.
- `edit` with field flags reads the workflow, patches the definition with `applyWorkflowPatchToYaml`, and saves with the read revision as `ifRevision`. `edit --file` replaces the YAML.
- `approve` reads the run, prints its open offer's id and plan summary, and approves that offer id. With `--offer` it approves exactly that id and fails with `offer_superseded` if the plan changed since the caller looked, which is how a script approves what it inspected.
- `run` always calls `preview` first and sends back the revision, step and plan hash it was given for each issue. `run --issue` previews the named issues, whether or not they match the trigger. `run --matches` calls `matches`, previews those issues, and starts each one that is startable and not held on a branch. It prints each distinct plan summary before it starts the runs, and exits 5 naming any issue that is not startable.
- **Every CLI caller is an agent** (owner's decision, 2026-12-11). `enable`, and `edit` of an enabled workflow, always produce a proposal, which a person accepts in the app or on the phone.
- `archive` and `restore` are added to the logic spec's verb list by the same amendment. `src/cli/vocabulary-policy.ts` restricts only deletion synonyms (`remove`, `delete`, `destroy`, canonical `rm`, `:16-17`) and `get` (`:28-30`), so none of these verbs needs an entry.
- Output. `--json` prints the RPC result through `printResult` (`src/cli/format.ts:72-82`). Text output:
  - `list`: one line per workflow, `<position>  <slug>  <on|off|paused>  <approval>  <active>/<max>  <name>`, plus `(rev <n> waiting for review)` when a proposal exists.
  - `runs`: `<run-id>  <issue-id>  <slug>  <state>  <reason or step>`, with `needs attention` in place of the state when the flag is set, and every hold listed for a held run.
  - `test`: the Test panel rows from [SC-40](./logic.md#editing-workflows), one per line.
  - `cancel`: the run line, then "Still running:" and one line per continuing item.
- Exit codes.
  - A proposal is success: exit 0, the result has `status: 'proposed'`, and stderr gets "Saved as rev <n>. It waits for review in Quirky and does not run yet."
  - Validation failure: exit 2, with each problem as `<line>:<column> <message>` on stderr.
  - `conflict` reasons (`already_approved`, `offer_superseded`, `preview_stale`, `stale_revision`, `issue_claimed`): exit 5.
  - A missing capability: exit 6.
- Flag help goes in `src/cli/issue-flag-help.ts`. Document the commands in `skills/quirky-issues/SKILL.md`, then regenerate. COMMAND: `pnpm generate:bundled-skill-guides` (`package.json:75`).

### Attention: notifications, Needs you and the triage badge

Back-links: [SC-45](./logic.md#where-you-see-it), [SC-17](./logic.md#starting-work), [SC-18](./logic.md#starting-work), [Feedback on the issue and failures](./logic.md#feedback-on-the-issue-and-failures).

CONTRACT: `src/main/issues/workflows/workflow-attention.ts`

```
type AttentionSubject =
  | { kind: 'offer'; offerId: string }                                   // a start-work approval or an approval wait
  | { kind: 'revision'; workflowUid: string; rev: number; contentHash: string }

interface AttentionPort {
  request(input: { subject: AttentionSubject; title: string; text: string; projectLabel: string; issueId: string | null }): void
  resolve(subject: AttentionSubject, outcome: 'approved' | 'dismissed' | 'superseded' | 'ended'): void
  notify(input: { title: string; body: string; to: ('desktop' | 'mobile')[]; attentionKey?: string }): void
}
```

- **The item's identity is the thing being approved.** The hold key is a new `ParsedHoldKey` kind `'issue-workflow'`, formatted `iwf:<hostId>:offer:<offerId>` or `iwf:<hostId>:rev:<workflowUid>:<rev>:<contentHash>` (`src/shared/avatar/avatar-hold-keys.ts:141`). An offer id and a revision's hash never change, so a card can never come to mean a different plan. `parseHoldKey` returns null for a prefix it does not know (`:68`), so older builds are unaffected.
- `request` records a Needs you item through `getNeedsYouLedger()?.record(…)` (`src/main/needs-you/needs-you-ledger.ts:333`) with:
  - `kind: 'approval'`, an existing kind whose answer shape is `approve-reject` (`src/shared/needs-you/needs-you-types.ts:89-91`), so every Needs you client can already render and answer it. It is not a judgment kind (`src/main/avatar/avatar-hold.ts:78-80`), so the avatar's hold does not take it.
  - `source: { kind: 'issue-workflow', id: <the subject key> }` (`InboxItemSource.kind` is a free string, `src/shared/avatar/avatar-types.ts:290-292`)
  - `blocked: true`, `informational: false`, `title` set to the plan summary or "Rev 5 of Hot bugs", `originalText` set to the banner sentence
- **A superseded offer gets a new item.** The ledger updates an open item in place when the hold key is the same (`needs-you-ledger.ts:84-90`). Because the key includes the offer id, a changed plan is a different key: `resolve(old, 'superseded')` ends the old card and `request` raises a new one. No card is ever edited to show another plan.
- **Delivery is explicit.** `record` returns `'held' | 'direct'` and guarantees no notification (`needs-you-ledger.ts:84-100`). After recording, `request` dispatches the alert itself, the way `alertHooklessWait` does (`src/main/needs-you/needs-you-sources.ts:75-95`): `getActiveNotificationDeliveryService()?.dispatch(…)` when there is a delivery service, else `runtime.dispatchMobileNotification` with the item's id as `needsYouItemId`. With no ledger at all, it still dispatches. This covers start-work approvals, approval waits and proposed revisions alike ([SC-45](./logic.md#where-you-see-it)).
- **Answering.** In `needsYou.answer`, add a branch beside the chat-prompt branch (`src/main/runtime/rpc/methods/needs-you.ts:306-318`) for items whose hold key parses as `issue-workflow`. It runs before `requireAnswers`, so it does not depend on the avatar binding.
  - An offer: `approve` calls `engine.approve({ offerId })` with the id from the hold key, never "the current offer". `reject` calls `engine.dismiss` with that `offerId`. A superseded offer returns `offer_superseded`, which the handler maps to `item_already_resolved`; the replacement card is already waiting.
  - A revision: the handler builds the reviewer with `humanReviewerFrom(context)` and calls `reviewRevision` with the `rev` and `contentHash` from the hold key. A runtime-paired desktop passes `assertActor` (`needs-you.ts:107-116`) and is refused here, so the review rule holds on this path too.
  - The ledger's `claim` (`needs-you.ts:297`) lets one answer win; the offer's compare-and-set is the second guard, and the loser sees "Already approved".
- The avatar must not answer these. In `runItemAction` (`src/main/avatar/avatar-item-actions.ts:344`), the `approval` case fails with `kind-is-yours` when the hold key is `issue-workflow`.
- `resolve` runs whenever the subject stops being open by any route (desktop, CLI, a canceled run, a timeout), so an item never outlives it.
- `notify` uses `getActiveNotificationDeliveryService()?.dispatch` (`src/main/notifications/notification-delivery-service.ts:56`) with a new `NotificationEventSource` member `'issue-workflow'` (`src/shared/notification-settings-types.ts:38-47`) for desktop, and `runtime.dispatchMobileNotification` for mobile. Default text is the workflow name and the issue id.
- Notify-only cases, each sent once per occurrence: auto-pause after three failures, a held match on an abandoned branch, a step that needs attention (stuck pipeline or uncertain launch), and a change-log row that keeps failing to replay.
- **Needs attention in Needs you.** A step with `needs_attention` also records a non-blocking Needs you update keyed `iwf:<hostId>:attention:<runId>:<stepId>`, resolved when the flag clears. Which existing update kind it uses is an Ask item below.
- **Triage badge.** `IssueSummary.perProject[]` gains `workflowPendingCount`: open offers plus proposed revisions (`issue-types.ts:204`, `issues-triage.ts:144-164`). The existing `triageCount` is unchanged, so an older client's badge still matches its triage list. New clients add the two in `issuesTriageCount`.

**Issue activity.** `readActivity` (`issues-activity.ts:82`) merges `workflow_events` rows that have this issue's uid into its result as `{ type: 'workflow', body: summary, actor, at }`, ordered by time. The events live in their own table and are not written to `activity`: an older build that opens this database read-only runs `activityType` over every `activity` row and throws on a type it does not know (`issues-activity.ts:56-61`). The launch claim is a real `claim` row written by `beginWork`. No `IssueActor` kind and no `IssueLinkedWork` kind is added; both are parsed by strict unions (`issues-row-mapping.ts:28,82`). Workflow-level events (no issue) appear in the Automation view only.

## Renderer

Back-links: [Screens](./logic.md#screens), [SC-41](./logic.md#editing-workflows), [SC-43](./logic.md#where-you-see-it), [SC-44](./logic.md#where-you-see-it). All of it follows `docs/STYLEGUIDE.md`: tokens from `src/renderer/src/assets/main.css`, shadcn primitives from `components/ui/`, `lucide-react` icons, three elevation levels and no new ones (STYLEGUIDE "Radius and elevation").

### Shared editor parts

**Decision.** The pipeline canvas is a hand-rolled SVG with no graph library (`PipelineCanvas.tsx:158-172`). Its viewport is generic, and its layout is one horizontal row with a fixed height (`pipeline-canvas-layout.ts:9,39`), which cannot draw branches. So the viewport and primitives are shared and each feature keeps its own layout and nodes.

| Today                                                                                                                | Becomes                                                         | Notes                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PipelineCanvas` pan, zoom, fit, dotted background, toolbar, arrow marker, `children` dock (`PipelineCanvas.tsx:33`) | `flow-canvas/FlowCanvas.tsx`                                    | props: `contentWidth`, `contentHeight`, `toolbar`, `readOnly`, `children` (SVG content), `dock` (the inspector)                                                                                                         |
| `PipelineCanvas` stage content                                                                                       | stays in `PipelineCanvas.tsx`, rendered inside `FlowCanvas`     | props unchanged (`PipelineCanvas.tsx:14-23`)                                                                                                                                                                            |
| `CanvasPill` (`PipelineCanvasStageNode.tsx:23`) and the node box in the same file                                    | `flow-canvas/FlowCanvasPill.tsx`, `flow-canvas/FlowNodeBox.tsx` | `FlowNodeBox` gains `status?: 'done'                                                                                                                                                                                    | 'active' | 'failed' | 'untaken'`and`dimmed?` |
| `PipelineCanvasStageNode`                                                                                            | stays                                                           | imports the two shared primitives                                                                                                                                                                                       |
| `truncateLabel`, `pillWidth`, `handleInteractiveKeyDown` (`pipeline-canvas-layout.ts:84,161,165`)                    | `flow-canvas/flow-canvas-geometry.ts`                           | the rest of `pipeline-canvas-layout.ts` stays                                                                                                                                                                           |
| `StageEditorPopover` header, tabs, close and Escape shell (`StageEditorPopover.tsx:83`)                              | `flow-canvas/FlowInspectorShell.tsx`                            | `StageEditorPopover` keeps its seven tabs and renders into the shell                                                                                                                                                    |
| `PipelineYamlEditor` (`PipelineYamlEditor.tsx:153`)                                                                  | `flow-canvas/FlowYamlEditor.tsx`                                | adds `markers?: { line: number; column?: number; message: string }[]`, set with Monaco model markers, and `readOnly?`; `PIPELINE_YAML_EDITOR_SLOT` and `salvageEditablePipelineDefinition` stay in the pipelines folder |
| the validation banner block (`PipelinesSettingsSection.tsx:420`)                                                     | `flow-canvas/FlowProblemsBanner.tsx`                            | pipelines keep the same `data-slot`                                                                                                                                                                                     |

The extraction changes no pipeline behaviour. `PipelinesSettingsSection.test.tsx` must pass without edits; that is its acceptance bar.

CONTRACT: `src/renderer/src/components/issues/workflows/workflow-canvas-layout.ts`

```
computeWorkflowCanvasLayout(definition: WorkflowDefinition): WorkflowCanvasLayout

type WorkflowCanvasLayout = {
  nodes: { stepId: string | 'trigger' | 'end'; kind: string; x: number; y: number; width: number; height: number }[]
  edges: { from: string; to: string; output: string; label: string; tone: 'normal' | 'failure'; points: { x: number; y: number }[] }[]
  width: number; height: number
}
```

- Layered left to right: a node's column is its longest distance from the trigger. Rows within a column follow output order, with `failed` and `not_met` targets below the main row. Pure, with no DOM access.
- Postcondition: no two nodes overlap, and every edge of the definition appears exactly once. An output that points to `end` gets its own end node.

### Where each piece lives

All new components are in `src/renderer/src/components/issues/workflows/`. State is in `store/slices/issue-workflows.ts`, which refetches on `applyIssuesChanged` (`store/slices/issues.ts:401`). Calls go through `runtime-issue-workflows-client.ts`, gated by `runtimeEnvironmentSupportsCapability(environmentId, ISSUE_WORKFLOWS_RUNTIME_CAPABILITY)` as `runtime-issues-client.ts:136` does for issues.

- **Sidebar entry.** A `ViewRow` (`IssuesViewsSidebar.tsx:28`) after Decisions (`:146-150`) with `count` set to `workflowPendingCount`, and a new `onOpenAutomation` prop. It is not rendered when the host lacks the capability ([SC-47](./logic.md#where-you-see-it)). `IssuesMainView` gains `'automation'` (`store/slices/issues.ts:31`) and `IssuesWorkspace` gains its branch (`IssuesWorkspace.tsx:82-86,167,179`).
- **Automation view** (`AutomationView.tsx`). A header with the pause `Switch` and the host max `NumberField` (the control `PeersPane.tsx` uses), then `Tabs` for Workflows, Pending, Held, Queued, Active and Recent. Run rows reuse `IssueRow`. A held row lists every hold. An Active row with `needsAttention` shows a Needs attention `Badge` in the warning family and sorts first. The Workflows tab ends with an Archived disclosure (`Collapsible`) that lists archived workflows read-only, each with Restore and a link to its runs and revisions; a workflow row's menu has Archive, behind a confirm `Dialog` that says in-flight runs will finish. The editor, run view and review open in the same main area from a route kept in the slice: `{ kind: 'list' | 'editor' | 'run' | 'review'; … }`.
- **Workflow editor** (`WorkflowEditor.tsx`). Name `Input`, Also runs `Switch`, Visual and YAML `Tabs`, Save and Test workflow. Drafts sync the way the pipeline section does (`PipelinesSettingsSection.tsx:161-171`): canvas edits patch the YAML with `applyWorkflowPatchToYaml`, and YAML edits reparse. Save is disabled while `validateWorkflow` reports problems.
- **Run view** (`WorkflowRunView.tsx`). `Tabs` for Canvas and Timeline over `runs.get`. The canvas is `WorkflowCanvas` with `readOnly` and the run's own `definition`.
- **Issue banner** (`IssueWorkflowBanner.tsx`), mounted after `</header>` in `IssueSidePane.tsx:94`, above the scroll column (`:96`).
- **Run workflow…** A `Button variant="outline" size="sm"` beside Start work (`IssuePropertiesRail.tsx:271`).
- **Start work.** `IssueStartWorkDialog` reserves before it launches (see [Issue work reservation](#issue-work-reservation)). A `workflow_running` conflict shows "Workflow Hot bugs is already working this issue" with Open workflow run; `start_in_progress` shows "Someone is already starting work on this issue".

### Mock gaps

Each row is a gap from [mock/screens.md](./mock/screens.md).

| Gap                                                             | Built as                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rule row (`rule-row`)                                           | `WorkflowRow.tsx`: one dense row with the position, a `Switch`, the name and `triggerSummary`, an approval `Badge`, `active/max`, and status badges ("Paused after 3 failures", "Change waiting for your review")                                                                                                                                                                                                                                 |
| Drag handle (`rule-order`)                                      | `@dnd-kit/sortable` vertical list, following `components/tab-bar/SortableTab.tsx`. Drop calls `reorder`. The keyboard sensor is on, so order can change without a pointer.                                                                                                                                                                                                                                                                        |
| Starter templates (`starter-templates`)                         | three `Card`s from `workflow-starters.ts` plus Start from scratch, shown when the project has no workflows. A card opens the editor with the starter YAML as an unsaved draft.                                                                                                                                                                                                                                                                    |
| On-failure path (`failure-path`)                                | edges with `tone: 'failure'`: dashed stroke in `--destructive` with a `FlowCanvasPill` label                                                                                                                                                                                                                                                                                                                                                      |
| Add-node palette (`node-palette`)                               | a `Popover` with a `Command` list of node types, grouped Conditions, Start work, Waits, Issue actions, Notify. Start-work items are disabled with the SC-10 reason when Also runs is on.                                                                                                                                                                                                                                                          |
| Matches today and Run on these (`match-preview`)                | a line in the trigger inspector from `matches`: "4 issues match today" and a Run on these button, disabled at zero. The dialog itself is filled from `preview`.                                                                                                                                                                                                                                                                                   |
| Invalid file notice (`file-invalid`)                            | `FlowProblemsBanner` in the warning family (`status-warning-*`) with Show diff and Restore rev N; the YAML editor shows the file text with markers                                                                                                                                                                                                                                                                                                |
| Branch guard on the trigger (`branch-guard`)                    | a `Badge` with the `GitBranch` icon on the trigger node, and a read-only line in the trigger inspector. Not shown for a folder project.                                                                                                                                                                                                                                                                                                           |
| Labeled outputs (`out-yes`, `out-failed`, `out-timeout`)        | `FlowCanvasPill` at the start of each edge, from `edges[].label`                                                                                                                                                                                                                                                                                                                                                                                  |
| + insert on an edge (`insert-node`)                             | a `+` button at each edge midpoint that opens the palette and inserts the node between the two steps, rewiring that one output                                                                                                                                                                                                                                                                                                                    |
| Dry-run panel (`test-panel`)                                    | `WorkflowTestPanel.tsx` docked in `FlowInspectorShell`: an issue picker (`Command` in a `Popover`), assumed-outcome selects, and the `WorkflowDryRun` rows. The canvas dims nodes that are not on `path`.                                                                                                                                                                                                                                         |
| Also-runs error (`also-runs-error`)                             | a `FlowProblemsBanner` line from `also_runs_starts_work`; Save stays disabled                                                                                                                                                                                                                                                                                                                                                                     |
| Now vs queued summary (`cap-summary`)                           | text in the Run on these dialog computed from `capSummary` and the ticked count: "3 selected. 0 start now, 3 wait in line"                                                                                                                                                                                                                                                                                                                        |
| Exactly what is approved (`approval-scope`)                     | a `SecuritySurface` block in the same dialog that lists each distinct `plan.summary` among the ticked issues                                                                                                                                                                                                                                                                                                                                      |
| Step timeline (`run-timeline`)                                  | `WorkflowRunTimeline.tsx`: `WorkflowRunDetail.events` in order, in the row style of `IssueActivityFeed`                                                                                                                                                                                                                                                                                                                                           |
| Wait step and Skip wait (`wait-step`)                           | the wait node's inspector: what it waits for, `waitUntil` as a date and time left, and Continue without waiting                                                                                                                                                                                                                                                                                                                                   |
| Node inputs, outputs, attempts (`run-node-detail`)              | `WorkflowRunStepInspector.tsx` in `FlowInspectorShell`: the pinned plan, the resource link, the result, and the attempts list with Retry from this step on a failed step                                                                                                                                                                                                                                                                          |
| Issue banner (`banner`)                                         | `IssueWorkflowBanner.tsx`: an inline block with an icon, the sentence and one or two buttons, per the SC-43 table plus the Needs attention state. Pending uses `SecuritySurface`, because it is an approval card outside a dialog (STYLEGUIDE "Picking the right primitive"); Approve sends the `offer.id` the card was rendered from, and a card whose offer has `replaces` set marks what changed. Also-runs runs sit in a `Collapsible` below. |
| Mobile approval card and Approve (`approval-card`, `m-approve`) | see [Mobile](#mobile)                                                                                                                                                                                                                                                                                                                                                                                                                             |

### Flows with no mock

- **Run workflow… on an issue** ([SC-3](./logic.md#triggering)). The button opens a `Popover` with a `Command` list of the project's workflows that have a live revision, enabled or not. Choosing one calls `preview` for that issue, which works whether or not the issue matches the trigger, and opens a confirm `Dialog` with the approval-scope block for the plan it returned and a Start run button, which calls `runs.start` with the revision, step and plan hash from that response. A `preview_stale` conflict reloads the dialog with the new plan. A workflow whose in-flight run already holds the issue is listed disabled with "Already running for this issue".
- **Review of a proposed revision** ([SC-42](./logic.md#editing-workflows)). `WorkflowReviewView.tsx`, opened from the row badge or the notification: a header ("Rev 5 proposed by Claude in qrk-250", and "Also turns this workflow on" when `proposesEnable`), the Monaco `DiffEditor` in its inline mode over the live and proposed YAML (the editor `components/editor/DiffViewer.tsx` already wraps), and Accept (`primary`) and Reject (`outline`; rejecting is not destructive, STYLEGUIDE UX rule 3). Both call `review` with the `contentHash` of the proposal on screen; a `proposal_changed` conflict reloads the view.
- **Cancel run dialog** ([SC-36](./logic.md#while-a-run-is-in-progress)). `Dialog` titled "Cancel this run?". With active work the body reads "This keeps running and keeps its slot until it ends:" followed by one line per `ContinuingWork`, each with a Stop link: a one-off calls `workstream.oneOffStop`, a workstream opens its dashboard, a bot item opens the bot. Buttons are Keep run and Cancel run. The list is computed on open from the run's active step through `describe`, and `cancel` returns the same list.

### Localization

UI strings need entries in the six language catalogs (`en, es, fr, ja, ko, zh`), as the one-off runs spec records. Issues components use `translate('issues.…', '<English>')` (`IssueActivityFeed.tsx:27`); keep new keys under `issues.workflows.*`.

## Mobile

Back-links: [SC-17](./logic.md#starting-work), [SC-45](./logic.md#where-you-see-it), Screens: Mobile Needs you.

Mobile has no issue screens and calls no `issues.*` method, so its whole surface is the Needs you section.

- `NeedsYouView` (`mobile/src/needs-you/needs-you-view.ts:36-68`) gains `workflowApprovals: NeedsYouItemRow[]`: waiting rows whose `item.source.kind === 'issue-workflow'`. They leave `waiting` and still count in `count`.
- `NeedsYouWorkflowApprovals.tsx` renders the section titled "Workflow approvals" above Waiting on you in `NeedsYouSections.tsx`. A card shows `item.title` (the plan summary), the issue id and project from `item.origin`, and two buttons.
  - **Approve** calls `answerNeedsYouItem` with `{ optionId: 'approve' }` for that item (`mobile/src/needs-you/needs-you-operations.ts:137`). The item's hold key names one offer or one revision text, so the host approves what the card showed or refuses.
  - **Dismiss** opens `ConfirmModal` (`mobile/src/components/ConfirmModal.tsx:21`) and then sends `{ optionId: 'reject' }`.
  - The `already-resolved` outcome (`needs-you-operations.ts:65-70`) shows "Already approved" ([SC-18](./logic.md#starting-work)), or "This changed. Review the new one." when the item was superseded.
  - A revision card can be accepted only from the phone app itself. A paired desktop relaying the answer is refused by the host.
- The empty state is the existing one (`NeedsYouSections.tsx:108-119`).
- No capability check is needed on the phone. A host without workflows records no such items, and an older phone shows these items as ordinary approvals with Approve and Reject, which do the same thing.

## DO-NOT-CHANGE fences

- **`PullRequestIssueLinker`** (`src/main/issues/pr-issue-linking.ts`). Its candidate rules and the close-on-merge order (`:84-110`) are how issues close today. The link written in the merged state is what stops a reopened issue from being closed again. The engine reads review state itself and does not go through the linker.
- **The `IssueActor` and `IssueLinkedWork` unions** (`src/shared/issues/issue-types.ts:54-65,74-86`) **and their strict schemas** (`issues-row-mapping.ts:28,82`). A new kind makes an older build fail to hydrate any issue that carries it.
- **Rows in the `activity` table** keep the nine existing types (`issues-activity.ts:44-54`). `activityType` throws on anything else, including for an older build reading this database.
- **`IssuesService` public method signatures** (`issues-service.ts:139-341`). The PR linker, ledger translation, workstream briefs and the consult wiring depend on them. Origin is passed inside the service, never by callers.
- **`triageCount`** (`issues-triage.ts:164`). Older clients show it beside a triage list computed the same way; adding to it would show a badge with nothing behind it.
- **`onPipelineCompleted`** (`pipeline-registration.ts:221`, `pipeline-open-ops.ts:335`). It is a single callback that archives a finished one-off. Replacing or wrapping it would break that archive, and the engine depends on the archive to see `outcome: 'finished'`.
- **`createOneOffRun`'s existing checks and rollback** (`workstream-one-off-create.ts:152-167,199-224`). One active run per workspace is what makes the folder cap of 1 hold even if the engine's count is wrong. The origin lookup and the provisioning journal are added in front of them. Creates without an origin keep the rollback exactly as it is; creates with one do not use it.
- **`assertActor` in `needs-you.ts:107-116`.** Other Needs you items rely on a paired desktop being allowed to answer. The human-only rule for revisions lives in the revision service, not in a tightened `assertActor`.
- **`assertUserTransport` on `pipeline.*` and `workstream.pipelineApply`** (`pipelines.ts:202`). The pinned definition reaches `applyPipeline` through the lifecycle hook, never through those RPC methods, so library edits and applies stay user-only.
- **`PipelineCanvas` props and `PIPELINE_YAML_EDITOR_SLOT`** (`PipelineCanvas.tsx:14-23`, `PipelineYamlEditor.tsx:35`). `PipelinesSettingsSection.test.tsx` selects on them, and it is the regression gate for the extraction.
- **`hasUserTransportProvenance`** (`user-transport-provenance.ts:10-15`). Pipeline writes and the review rule both rest on it. Do not widen it so a terminal counts as a person.

## Always / Ask / Never

- **Always:**
  - Create runs only inside the write transaction that made the match.
  - Change `run.state` and its cursor step in one transaction.
  - Write the launch intent before any effect, and call `find` before `launch`.
  - Keep a step's slot until a `refused` result or an ended status is recorded.
  - Take the issue work reservation in the transaction that moves a claiming run's first start-work step to `launching`.
  - Approve by offer id; decide a revision by `rev` and `contentHash`.
  - Store the lineage on everything a run creates.
  - Pass a `workflow` origin on every engine write.
  - Call `scope.touch(projectKey)` on every engine write.
  - Write one `workflow_events` row per transition, with a summary that names the workflow.
  - Inject the clock; no timer or `Date.now()` in engine logic.
  - Use `isFolderRepo` and the `folder:` key prefix to branch for folder projects (`src/shared/repo-kind.ts:7`).
- **Ask** (implementer's choice; note it in the PR):
  - A small in-repo glob matcher for `location` (`*`, `**`, `?` over POSIX paths) or a new dependency. No glob library is a direct dependency today.
  - Which bot chat kind a workflow item's chat uses, among the existing kinds (`bot-trigger-queue.ts:11-27`).
  - How the bot launcher answers "does this session exist". The contract is yes, no, or a throw.
  - What `workedBy.tool` is for a bot handoff: the bot's name is the default.
  - How the worktree-run and new-workstream adapters ask whether an orchestrator session is alive. The contract is a definite yes, a definite no, or a throw.
  - How `lineageForActor` maps a bot's chat session to its item.
  - Which existing Needs you update kind carries Needs attention.
  - Whether the editor's Visual and YAML switch is `Tabs`, as the mock says, or the `ToggleGroup` the pipeline section uses (`PipelinesSettingsSection.tsx`). Match the mock unless it reads wrong beside the pipeline editor.
  - How many Recent events to keep before paging. 200 per project is the default.
- **Never:**
  - Run tests, typechecks, lint, builds or the app on this Mac (AGENTS.md).
  - Launch work from detection, from a guard probe or from a dry run.
  - Fail a step, or free its slot, because a launcher threw, or because a rollback ran.
  - Call `resolvePlan`, or anything else async, inside a write transaction.
  - Raise `step.attempt` anywhere but the Retry transaction.
  - Remove a half-made workstream, worktree or bot item from the engine.
  - Approve "the current offer" on behalf of a caller that named an older one.
  - Infer automation depth from which worktree an issue was filed in.
  - Let an issue write fail because detection failed.
  - Read the live revision for a run in flight.
  - Add a Windows or Linux path (AGENTS.md, macOS only).
  - Enumerate refs, or fetch without naming the ref (`docs/reference/git-workflow.md`).
  - Add a second subscriber to a single-slot handler (`setUserTodoChangeHandler`, `setMilestoneHandler`, `setSignalHandler`, `workstream-service.ts:90-102`); setting one replaces the other.

## Cross-cutting

- **Mixed versions.**
  - New client, old host: no capability, so there is no Automation row, no banner and no Run workflow… button, and the CLI exits 6 with the update message.
  - Old client, new host: workflows run. The client ignores `workflowPendingCount`, sees `type: 'workflow'` activity entries as rows with no text (`changeText` has no matching case, `IssueActivityFeed.tsx:25-70`), and sees launched issues as claimed in the ordinary way ([SC-47](./logic.md#where-you-see-it)).
  - Old phone, new host: workflow approvals appear as ordinary approval items and can be answered.
  - Old build on a version 2 database: read-only, by the existing rule.
- **Remote hosts.** The engine runs where the issue store is. The desktop reaches a remote host's workflows through `callRuntimeRpc` for that environment, as the issues client does. Launches use repos and workspaces on the engine's host; a workflow that names a repo on another host fails at plan resolution with "repo isn't available on this host" ([SC-33](./logic.md#while-a-run-is-in-progress)).
- **Folder workspaces.** Every action works. A worktree run happens in the folder, capped at one per folder. There is no guard. Pipelines that need git are rejected at save.
- **Security.**
  - No shell node exists, and templates only substitute the listed tokens.
  - The pinned pipeline definition is taken from the host's own snapshot table, never from a client.
  - Agents can approve a run but cannot accept a revision, unpause, or raise the host max. The revision rule is enforced in the revision service, so no transport can route around it.
  - An approval is bound to an immutable offer, and a manual start to the previewed revision, step and plan hash.
  - The review rule is a guard against unattended drift, not a sandbox: an agent with file access to the profile directory can still edit `issues.db`. A file edit to an enabled workflow becomes a proposal for the same reason.
- **Observability.** `workflow_events` is the audit trail and backs the Timeline, Recent and issue activity. Engine errors log with the `[issue-workflows]` prefix, as `[issues]` does (`pr-issue-linking.ts:58`). `meta['workflows.last_tick_at']` records the last completed tick.
- **Data migration.** Version 2 is additive: four nullable or defaulted columns with a backfill, and new tables. The backfill reads `activity` once per issue.
- **Rollback.** Removing the capability hides every entry point. Stopping the engine leaves runs where they are; none advance. A build from before version 2 opens the database read-only, so issues are readable and not writable until the newer build is back. The `origin` fields on workstream records and the bot `external_key` column are ignored by older builds, but bots schema 4 makes the bots database read-only for them in the same way.

## Testing strategy

All tests run in CI only. Engine tests use a real in-memory issue store (`supportsInMemory`, `issue-store.ts:31`), the real `IssuesService` and a fake clock. Nothing mocks SQL or the service, and nothing sleeps (`docs/reference/test-antipatterns.md`).

There are two tiers. Logic tests use in-memory launcher fakes that implement the port contracts. **Integration tests use the real launcher adapters**: the real `WorkstreamService` over a temp directory with the harness `workstream-one-off.test.ts` and `workstream-lifecycle.test.ts` already use, the real `BotRuntime` over an in-memory bots database, and the real engine and issue store. Only the outermost process ports are stubbed (orchestrator launch, worktree creation, trigger delivery), and those stubs are where a crash or a throw is injected. Five behaviours must be covered at the integration tier, because a fake cannot prove them: crash recovery between each effect and its acknowledgement, a manual start racing an automated one, stale approvals, stacked holds, and what a failure handler leaves the run as.

| File                                                                                                                          | Must cover                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/issues/workflows/workflow-yaml.test.ts`                                                                           | a folder project's `worktree_run` with no repo or base is valid, and with either is not (SC-28); round trip of the mock's YAML; each problem code from a minimal bad file, with line numbers; comment-preserving patch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/shared/issues/workflows/workflow-trigger-match.test.ts`                                                                  | each criterion, the glob, and both time conditions at the boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/main/issues/workflows/workflow-detection.test.ts`                                                                        | SC-1, SC-2, SC-3a, SC-7, SC-8, SC-9, SC-11, SC-14, SC-15, SC-16 through real service calls; a skip leaves no run and a later transition still fires; depth comes from lineage and is set at insert; a throwing hook leaves the issue write committed; replay runs in order against the revisions effective at the change, including after the workflow was edited, disabled and reordered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/main/issues/workflows/workflow-run-engine.test.ts`                                                                       | the gates in order; SC-18 with two concurrent approvals of one offer; SC-19 a and b; SC-20 to SC-25; SC-30; SC-31 a to c; SC-32; SC-36 keeps the slot; SC-37; manual runs and pre-approval (SC-3b, SC-6); approval and days waits, each with Met, Not met and timeout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/main/issues/workflows/workflow-launch-integration.test.ts` (real adapters)                                               | every row of the crash table, by stopping after each effect and by throwing after it; after recovery exactly one unended resource carries the step key and the slot count never dropped in between; an orchestrator that started before `running` was committed is adopted, not launched twice; a thrown launch leaves the step `reconciling`; Retry reuses the worktree, reopens a workstream, and replaces a one-off or bot item only after its end is recorded; a pinned pipeline launches after the live one is edited and after it is deleted; a crash after each provisioning effect before the record is inserted leaves one folder, one home workspace and one orchestration run after recovery; a failed rollback or a thrown orchestrator launch never frees the slot; `abandonCreate` frees it only when proven; a new workstream's workers branch from the approved base; the worktree branch differs between two steps of one run and between two runs started in the same millisecond; a restart with an ended resource records it, and a Retry with the same resource replaces or reopens it |
| `src/main/issues/workflows/workflow-start-reservation.test.ts` (real service, real adapters)                                  | a manual reserve and an automated launch for one issue, interleaved at every step boundary: exactly one proceeds; a held, pending or queued run with no reservation row is dropped by the manual start in the same transaction; a launched run refuses the manual start; an expired manual reservation is reclaimed; an older client's `startWork` with no reservation id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/main/issues/workflows/workflow-offers.test.ts` (real engine, real needs-you answer handler)                              | an approval naming a superseded offer is refused on desktop, CLI and the Needs you path, and the replacement needs its own approval; `runs.start` with a stale revision, step or plan hash starts nothing; a revision accept with a stale hash is refused; a runtime-paired caller cannot accept a revision through `needsYou.answer` and can approve a run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/main/issues/workflows/workflow-holds.test.ts`                                                                            | a run with a pause and a branch hold: merging leaves it held for the pause, resuming leaves it held for the branch, clearing both advances it once; chain depth with a pause; auto-pause adds its hold only to runs that have not launched                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/main/issues/workflows/workflow-failure-outcome.test.ts` (real adapters)                                                  | SC-33: a Failed path that comments and notifies ends the run `failed`; SC-34: three such runs pause the workflow; a `done` run resets the streak; Retry clears the failure and can end `done`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/main/issues/workflows/workflow-attention.test.ts`                                                                        | a stuck pipeline sets Needs attention, keeps the slot and blocks the next launch; the flag clears; an explicit notification is dispatched for an offer and a proposal whether the ledger answers `held` or `direct`, and when there is no ledger                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/main/issues/workflows/workflow-branch-guard.test.ts`                                                                     | SC-12 with a squash merge (review `merged`, not an ancestor) and the branch commit passed as the head; SC-13 a, b and c; filed on the base branch; folder project not held; a deleted branch still resolves by stored review identity; a reused branch name with a new review does not release or abandon the guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/main/issues/workflows/workflow-tick.test.ts`                                                                             | SC-4 including a crossing while the host was down; no backfill before `armed_at`; a skipped time match is not reconsidered on later ticks and does not launch when the other claim ends; a new touch followed by a new crossing fires; wait timeouts; queue drain                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/main/issues/workflows/workflow-plan-pinning.test.ts`                                                                     | an issue edit, a step that moved on, and a superseded offer between prepare and pin each give `stale` and write nothing; a library change between prepare and pin still pins the prepared definition; `startRuns` with one stale item starts none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/main/issues/workflows/workflow-revisions.test.ts`                                                                        | the review rule matrix (SC-42); one proposal at a time; accept and reject; stale `ifRevision`; `reviewRevision` cannot be called without a `HumanReviewer`; archive stops matching and keeps runs finishing on their revision; restore returns it disabled after its old neighbour, including after a reorder and when the neighbour is archived too (SC-48)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/main/issues/workflows/workflow-file-store.test.ts`                                                                       | in a temp directory: own write ignored, valid and invalid outside edits, restore, re-key move, `materialize` after a lost directory; restoring the live file while a newer proposal or rejected revision exists creates no proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/main/issues/issues-service.test.ts` (extend)                                                                             | version 1 database upgraded to 2 with both backfills; engine writes do not move `last_external_touch_at`; re-key carries workflow rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/main/fork-workstreams/workstream-one-off.test.ts`, `workstream-lifecycle.test.ts`, `workstream-service.test.ts` (extend) | a second create with the same step key returns the first record; `resumeCreate` finishes a half-made record without a second orchestrator; a pinned definition is validated and applied without the library; a second `addTodo` with the same key returns the first todo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/main/bots/bot-workflow-items.test.ts`                                                                                    | one open item per external key; a crash at `pending`, at `sending` before the launch, and at `sending` after it each end with exactly one session launched; a paused bot queues and the drain delivers once; a workflow item never sends into an existing session; the close listener fires once; cap reported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/main/runtime/rpc/methods/issue-workflows.test.ts`                                                                        | caller matrix: a desktop save goes live, a `local-cli` save to an enabled workflow is proposed, `review` and `settings.set` refuse non-users, agents may approve a run and archive                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/cli/handlers/issue-workflow.test.ts`                                                                                     | exit codes for proposed, invalid, conflict and missing capability; `approve` sends the offer id it printed; `run` sends back the previewed revision, step and hash; `run --issue` works for an issue that does not match the trigger                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/renderer/src/components/issues/workflows/workflow-canvas-layout.test.ts`                                                 | no overlap and every edge present, for the three starters and a branching graph                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/renderer/src/store/slices/issue-workflows.test.ts`                                                                       | refetch on `issuesChanged`; nothing fetched without the capability                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/renderer/src/components/settings/pipelines/PipelinesSettingsSection.test.tsx`                                            | passes unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `mobile/src/needs-you/NeedsYouScreen.test.tsx` (extend)                                                                       | workflow items in their own section; Approve and Dismiss send the right option; already-resolved text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tests/e2e/issue-workflows-automation.spec.ts`                                                                                | Automation view default, empty and paused; editor visual, YAML and invalid; banner states. Dispatched with `e2e.yml`, then recorded in `config/ui-scoreboard.json` (AGENTS.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Acceptance bar: every scenario in the trace below has at least one assertion that fails if its Then is broken. Skip tests of private helpers, of capability constants, and of handler-manifest contents beyond what `handler-group-manifest.test.ts` already checks.

## Scenario trace

Every scenario maps to the section that implements it.

| Scenarios                                                             | Section                                                                                                                                                                                          |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SC-1, SC-2, SC-3a, SC-5, SC-7, SC-8, SC-9, SC-11, SC-14, SC-15, SC-16 | [Recording changes and detecting matches](#recording-changes-and-detecting-matches)                                                                                                              |
| SC-4                                                                  | Recording changes (time conditions), [the tick](#waits-completion-and-the-tick)                                                                                                                  |
| SC-3b, SC-6                                                           | [Start-work gates](#start-work-gates) (manual runs), [RPC](#rpc) (`matches`, `preview`, `runs.start`), [Mock gaps](#mock-gaps)                                                                   |
| SC-10                                                                 | [Workflow definition and YAML](#workflow-definition-and-yaml) (`also_runs_starts_work`)                                                                                                          |
| SC-12, SC-13                                                          | [Branch guard](#branch-guard)                                                                                                                                                                    |
| SC-9 (both directions)                                                | Recording changes, [Issue work reservation](#issue-work-reservation)                                                                                                                             |
| SC-17, SC-18                                                          | [Start-work gates](#start-work-gates), [Launching and reconciling](#launching-and-reconciling), [Attention](#attention-notifications-needs-you-and-the-triage-badge), [Mobile](#mobile)          |
| SC-19, SC-21, SC-22, SC-23, SC-24, SC-25                              | [Start-work gates](#start-work-gates)                                                                                                                                                            |
| SC-20                                                                 | [Run interpreter](#run-interpreter) (`dismiss`)                                                                                                                                                  |
| SC-26                                                                 | [Feed workstream](#feed-workstream), Start-work gates (caps)                                                                                                                                     |
| SC-27                                                                 | [Hand to bot](#hand-to-bot)                                                                                                                                                                      |
| SC-28                                                                 | [Worktree run](#worktree-run), Start-work gates, Workflow definition (`pipeline_needs_git`), Branch guard                                                                                        |
| SC-29, SC-30                                                          | [Waits, completion and the tick](#waits-completion-and-the-tick), the launcher status rules                                                                                                      |
| SC-31, SC-32                                                          | Waits, completion and the tick                                                                                                                                                                   |
| SC-33, SC-34                                                          | [Start-work gates](#start-work-gates) (`PlanFailure`), [Run interpreter](#run-interpreter) (failure streak)                                                                                      |
| SC-35                                                                 | [Launching and reconciling](#launching-and-reconciling)                                                                                                                                          |
| SC-36                                                                 | Run interpreter (`cancel`), [Flows with no mock](#flows-with-no-mock)                                                                                                                            |
| SC-37, SC-38, SC-42                                                   | [Workflow files and revisions](#workflow-files-and-revisions), [RPC](#rpc)                                                                                                                       |
| SC-39                                                                 | [Where each piece lives](#where-each-piece-lives) (editor sync), Workflow definition (codec)                                                                                                     |
| SC-40                                                                 | [RPC](#rpc) (`test`), [Mock gaps](#mock-gaps)                                                                                                                                                    |
| SC-41                                                                 | [Mock gaps](#mock-gaps) (starter templates)                                                                                                                                                      |
| SC-43, SC-44                                                          | [Run and step states](#run-and-step-states), [Where each piece lives](#where-each-piece-lives), [Mock gaps](#mock-gaps)                                                                          |
| SC-45                                                                 | [Attention](#attention-notifications-needs-you-and-the-triage-badge), [Mobile](#mobile)                                                                                                          |
| SC-46                                                                 | [CLI](#cli)                                                                                                                                                                                      |
| SC-47                                                                 | [RPC](#rpc) (capability), [Cross-cutting](#cross-cutting)                                                                                                                                        |
| SC-48                                                                 | [Workflow files and revisions](#workflow-files-and-revisions) (archive, restore placement), [RPC](#rpc), [CLI](#cli), [Where each piece lives](#where-each-piece-lives)                          |
| SC-49                                                                 | [Start-work gates](#start-work-gates) (offers, prepare then pin), [Attention](#attention-notifications-needs-you-and-the-triage-badge), [Mobile](#mobile), [RPC](#rpc) (`preview`, `runs.start`) |

## Non-goals

The logic spec's [non-goals](./logic.md#scope-and-non-goals) apply. Beyond them, this tech spec does not cover:

- a general event bus for workstreams or bots; only the listeners named here are added
- revisions for the pipeline library itself; the engine snapshots what it pins
- changes to how the PR linker links or closes issues
- a mobile Automation view, issue banner or workflow editor
- hard-deleting a workflow; Archive is the only removal
- a `workstream` or `bot` kind of issue link; the run's resource is the link
- migrating Automations or their scheduler

## Open questions for the logic spec

None. The owner settled the last three on 2026-12-11, and the logic spec records them as amendments:

1. **Start work after a run has launched** is refused with "Workflow Hot bugs is already working this issue" and a link to the run. This is new behavior, because Start work has never refused before.
2. **Retry after a one-off run or bot item has ended** makes the next record under the same step key, and only once the first one's end is recorded. Two never run at once, and the run view shows both attempts.
3. **The workstream link** is the run's resource, shown on the banner and in the run view. No issue link kind is added.
