# Issue workflows: tech spec

**Status:** Draft 2026-12-11, not yet reviewed. Complexity gate: crosses main, renderer, CLI and mobile, and the owner asked for a tech spec.

Logic spec: [logic.md](./logic.md). Mock: [mock/screens.md](./mock/screens.md). Launcher it builds on: [one-off pipeline runs tech spec](../2026-12-09-one-off-pipeline-runs/tech.md).

Paths are relative to the repo root. Line numbers are from the tree at `3cc3a8d775` and drift, so find the symbol rather than trusting the number.

Read [Open questions for the logic spec](#open-questions-for-the-logic-spec) before planning. Five of them are places where the code can't do what the logic spec assumes, and this document picks the nearest behaviour that it can.

## Decisions on the deferred items

Back-link: [Deferred Ideas](./logic.md#deferred-ideas). Each row is settled in the section it names.

| # | Item | Decision | Section |
|---|---|---|---|
| 1 | Recording issue changes | Extend the write scope. Detection runs inside the issue write's own transaction, so no outbox and no cursor. A small backlog table exists only for a detection that threw. | [Recording changes and detecting matches](#recording-changes-and-detecting-matches) |
| 2 | Merge tracking | A `workflow_branch_guards` row per held run, built from `filedBy` (repo, branch, commit), probed by the engine through the hosted-review lookup and a bounded `merge-base --is-ancestor`. Worktree links and the PR linker are not used. | [Branch guard](#branch-guard) |
| 3 | Launch reconciliation | Intent, effect, acknowledge. Every launcher takes a `WorkflowOrigin` and stores it on what it creates; the engine looks up by origin before it creates. Issue actions commit with their step in one transaction. | [Launching and reconciling](#launching-and-reconciling) |
| 4 | Waking waits and completion | Push where a multi-listener event exists (`WorkstreamService.onChanged`, the PR refresh observer, a new bot item-closed listener), and the tick polls the same state as the fallback. | [Waits, completion and the tick](#waits-completion-and-the-tick) |
| 5 | Workflow file storage | Revisions live in `issues.db`. The YAML file under `<profile>/issues/workflows/<project-dir>/` is the editable copy of the live revision. Enabled state and order are not in the file. | [Workflow files and revisions](#workflow-files-and-revisions) |
| 6 | CLI | `quirky issue workflow …` as nested specs. A caller is a person only when its transport proves it (`hasUserTransportProvenance`); every other caller gets the review rule. | [CLI](#cli) |
| 7 | Shared components | Extract the viewport, pill, node box, inspector shell and YAML editor into `components/flow-canvas/`. Layout and nodes stay per feature, because the pipeline layout is a single row. | [Renderer](#renderer) |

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

| Path | Holds |
|---|---|
| `src/shared/issues/workflows/workflow-types.ts` | `WorkflowDefinition` and step types |
| `src/shared/issues/workflows/workflow-yaml.ts` | parse, serialize, comment-preserving patch |
| `src/shared/issues/workflows/workflow-validation.ts` | graph and reference checks |
| `src/shared/issues/workflows/workflow-trigger-match.ts` | `matchesCriteria`, `matchesTrigger` |
| `src/shared/issues/workflows/workflow-location-glob.ts` | the location glob matcher |
| `src/shared/issues/workflows/workflow-run-types.ts` | run, step, plan, event wire types |
| `src/shared/issues/workflows/workflow-starters.ts` | the three starter templates |
| `src/shared/issues/workflows/workflow-capability.ts` | the capability constant |
| `src/shared/rpc-contract/issue-workflows-params.ts` | method names and zod schemas |
| `src/main/issues/workflows/workflow-engine.ts` | `IssueWorkflowEngine` facade, pump |
| `src/main/issues/workflows/workflow-detection.ts` | the after-write hook |
| `src/main/issues/workflows/workflow-run-store.ts` | SQL for runs, steps, events |
| `src/main/issues/workflows/workflow-run-advance.ts` | the step interpreter |
| `src/main/issues/workflows/workflow-start-gates.ts` | approval, caps, re-check |
| `src/main/issues/workflows/workflow-plan.ts` | plan resolution, pipeline snapshots |
| `src/main/issues/workflows/workflow-launch-ports.ts` | launcher port types |
| `src/main/issues/workflows/workflow-launch-reconcile.ts` | intent, lookup, adopt |
| `src/main/issues/workflows/workflow-waits.ts` | wait evaluation |
| `src/main/issues/workflows/workflow-branch-guard.ts` | guard rows and probes |
| `src/main/issues/workflows/workflow-tick.ts` | the periodic tick |
| `src/main/issues/workflows/workflow-revisions.ts` | revision rows, review |
| `src/main/issues/workflows/workflow-file-store.ts` | files and `fs.watch` |
| `src/main/issues/workflows/workflow-dry-run.ts` | Test workflow |
| `src/main/issues/workflows/workflow-attention.ts` | Needs you items and Notify |
| `src/main/issues/workflows/workflow-registration.ts` | `startIssueWorkflows`, runtime ports |
| `src/main/runtime/rpc/methods/issue-workflows.ts` | `ISSUE_WORKFLOW_METHODS` |
| `src/cli/specs/issue-workflow.ts`, `src/cli/handlers/issue-workflow.ts`, `src/cli/handlers/issue-workflow-format.ts` | CLI |
| `src/renderer/src/components/flow-canvas/*` | shared editor parts |
| `src/renderer/src/components/issues/workflows/*` | Automation view, editor, run view, banner |
| `src/renderer/src/store/slices/issue-workflows.ts`, `src/renderer/src/runtime/runtime-issue-workflows-client.ts`, `src/preload/api/issue-workflows-bridge.ts` | renderer state and transport |
| `mobile/src/needs-you/NeedsYouWorkflowApprovals.tsx` | the mobile section |

### Files to modify

| Path | Symbol | Change |
|---|---|---|
| `src/main/issues/issue-store-schema.ts:3,131` | `ISSUES_DATABASE_SCHEMA_VERSION`, `ISSUES_DATABASE_MIGRATIONS` | version 2, one appended SQL string |
| `src/main/issues/issue-store.ts:13-17,65` | `IssueWriteScope`, `IssueStore.write` | origin, `noteIssue`, after-write hook |
| `src/main/issues/issues-service.ts:376` | `commit` | pass origin; pump the engine after listeners |
| `src/main/issues/issues-writes.ts:64,96,140` | `insertIssueRow`, `patchIssueRow`, `touchIssueRow` | call `noteIssue`; maintain the two new columns |
| `src/main/issues/issues-labels-views.ts:54` | `replaceIssueLabels` | call `noteIssue` |
| `src/main/issues/issues-claim.ts:43,72` | `claimNextReady`, `startWorkOnIssue` | call the manual-claim hook |
| `src/main/issues/issues-projects.ts:226` | `REKEYED_TABLES` | add the three workflow tables that carry `project_key` |
| `src/main/issues/issues-activity.ts:82` | `readActivity` | merge `workflow_events` rows as `type: 'workflow'` |
| `src/main/issues/issues-triage.ts:144` | `buildSummary` | add `workflowPendingCount` |
| `src/shared/issues/issue-types.ts:123-132,204` | `IssueActivity['type']`, `IssueSummary` | add `'workflow'`; add the count |
| `src/main/runtime/quirky-runtime-issues.ts:41-54,142` | constructor, `observeIssuePullRequest` | build the engine core; forward PR observations |
| `src/main/startup/main-process-runtime-service.ts:177-181` | after `startBots` | call `startIssueWorkflows` |
| `src/shared/protocol-version.ts:217` | `RUNTIME_CAPABILITIES` | add the capability after `'issues.v1'` |
| `src/main/fork-workstreams/workstream-one-off-create.ts:32,143` | `OneOffCreateInput`, `createOneOffRun` | `origin`, `pinnedDefinition` |
| `src/main/fork-workstreams/workstream-lifecycle.ts:69,88` | `create`, `createLocked` | `origin`, `pinnedDefinition` |
| `src/main/fork-workstreams/pipeline-apply-ops.ts:43` | `applyPipeline` | accept a pinned definition from internal callers |
| `src/main/fork-workstreams/workstream-service.ts:387` | `addTodo` | `origin` |
| `src/main/fork-workstreams/workstream-one-off-runs.ts` | `WorkstreamOneOffRuns` | `findByOrigin`, `discardIncomplete` |
| `src/shared/fork-workstreams/workstream-types.ts:46,132,155,255` and `workstream-schema.ts:110,136` | `Todo`, `OneOffStarter`, `Workstream`, `WorkstreamCreateParams` | `origin` fields; starter kind `'workflow'` |
| `src/main/bots/bot-runtime.ts:127`, `bot-store.ts:224`, `bot-database.ts:8` | `closeItem`, `openItem`, schema version | host-opened items with an external key; close listener; bots schema 4 |
| `src/main/runtime/rpc/methods/needs-you.ts:306-318` | `needsYou.answer` | route workflow approvals to the engine |
| `src/shared/avatar/avatar-hold-keys.ts:4,68,141` | `ParsedHoldKey`, `parseHoldKey`, `holdKeyOf` | kind `'issue-workflow'` |
| `src/main/runtime/rpc/methods/index.ts:78,112` | registry | add `ISSUE_WORKFLOW_METHODS` |
| `src/cli/specs/index.ts:31,92`, `src/cli/handler-group-manifest.ts:164-175` | spec list, `issue` group keys | add the workflow specs and keys |
| `src/renderer/src/components/settings/pipelines/PipelineCanvas.tsx`, `PipelineCanvasStageNode.tsx`, `PipelineYamlEditor.tsx`, `StageEditorPopover.tsx`, `pipeline-canvas-layout.ts` | see [Renderer](#renderer) | move generic parts out; behaviour unchanged |
| `src/renderer/src/components/issues/IssuesViewsSidebar.tsx:146-150` | view rows | Automation row after Decisions |
| `src/renderer/src/store/slices/issues.ts:31` | `IssuesMainView` | add `'automation'` |
| `src/renderer/src/components/issues/IssuesWorkspace.tsx:82-86,167,179,239-248` | main-view branches | render the Automation view |
| `src/renderer/src/components/issues/IssueSidePane.tsx:94-96` | after `</header>` | mount the banner |
| `src/renderer/src/components/issues/IssuePropertiesRail.tsx:271` | beside Start work | Run workflow… |
| `src/renderer/src/components/issues/IssueActivityFeed.tsx:25` | `changeText` | case `'workflow'` |
| `mobile/src/needs-you/NeedsYouSections.tsx`, `needs-you-view.ts:36-68` | sections, `NeedsYouView` | Workflow approvals section |
| `skills/quirky-issues/SKILL.md` | CLI guide | document the commands, then regenerate the bundled guide |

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
- `repo` and `base` omitted is valid only when the project has one source repo (`Project.sourceRepoIds`, `src/shared/project-types.ts:17`). The base then comes from `resolveDefaultBaseRefViaExec` (`src/shared/git-default-base-ref.ts:13`).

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
- Postconditions: `definition` is non-null exactly when no problem has a code in the first row (the structural ones). `line` and `column` are set from the YAML node range whenever the problem maps to a node.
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
  file_state TEXT NOT NULL DEFAULT 'ok',   -- 'ok' | 'invalid' | 'missing'
  file_problems_json TEXT,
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
  hold_reason TEXT,                        -- 'branch' | 'paused' | 'workflow-paused' | 'chain-depth'
  state_reason TEXT,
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
  WHERE claiming = 1 AND state IN ('held', 'advancing', 'pending', 'queued', 'active', 'waiting');
CREATE INDEX workflow_runs_project_state ON workflow_runs (project_key, state);
CREATE INDEX workflow_runs_issue ON workflow_runs (issue_uid);

CREATE TABLE workflow_steps (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  kind TEXT NOT NULL,                      -- 'condition' | 'worktree_run' | 'new_workstream' | 'feed_workstream' | 'hand_to_bot' | 'wait' | 'issue_action' | 'notify'
  state TEXT NOT NULL,                     -- WorkflowStepState
  output TEXT,                             -- 'next' | 'yes' | 'no' | 'done' | 'failed' | 'met' | 'not_met'
  output_reason TEXT,
  generation INTEGER NOT NULL DEFAULT 1,
  plan_json TEXT,                          -- PinnedPlan, set at approval
  offered_plan_json TEXT,
  offered_plan_hash TEXT,
  offered_changed_at INTEGER,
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
  generation INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  outcome TEXT,
  reason TEXT,
  resource_json TEXT,
  PRIMARY KEY (run_id, step_id, generation)
);

CREATE TABLE workflow_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  issue_uid TEXT NOT NULL,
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

CREATE TABLE workflow_branch_guards (
  run_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  branch TEXT NOT NULL,
  head_commit TEXT,
  base_ref TEXT,
  review_provider TEXT,
  review_number INTEGER,
  status TEXT NOT NULL,                    -- 'unchecked' | 'open' | 'merged' | 'abandoned' | 'unknown'
  status_reason TEXT,
  checked_at INTEGER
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

CREATE TABLE workflow_detect_backlog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_uid TEXT NOT NULL,
  before_json TEXT,
  origin_json TEXT NOT NULL,
  at INTEGER NOT NULL
);

INSERT INTO meta (key, value) VALUES ('workflows.paused', '0');
INSERT INTO meta (key, value) VALUES ('workflows.host_max_active', '4');
```

- The two unique indexes are the "never a duplicate run" guarantee. They hold across restarts and races because every run insert is inside a `BEGIN IMMEDIATE` transaction (`src/main/issues/issue-store.ts:71`).
- `AUTOINCREMENT` on `workflow_events` gives a stable paging cursor for Recent and Timeline. `workflow_detect_backlog` uses it so a replayed row is never confused with a later one.
- The pause switch and the host max live in `meta`, not in `GlobalSettings`. They then travel through the workflow RPC, need no settings plumbing, and work under `quirky serve` and from a paired client. "This host" is the host that owns this issue store.
- Every engine write calls `scope.touch(projectKey)`, so the store revision moves and clients refetch through the existing `issuesChanged` event (`src/main/runtime/quirky-runtime-issues.ts:48-52`). No new event is added.

### Run and step states

Back-links: [Data flow](./logic.md#data-flow) step 2, [SC-43](./logic.md#where-you-see-it), [Glossary](./logic.md#glossary).

SCHEMA: `src/shared/issues/workflows/workflow-run-types.ts`

```
type WorkflowRunState =
  | 'held'        // waiting on something outside the workflow; see hold_reason
  | 'advancing'   // between steps; the pump owns it
  | 'pending'     // cursor step waits for approval
  | 'queued'      // approved, waiting for a cap slot
  | 'active'      // cursor step's work is running
  | 'waiting'     // cursor step is a wait
  | 'done' | 'failed' | 'not_met' | 'dropped' | 'skipped' | 'dismissed' | 'canceled'

type WorkflowStepState = 'approval' | 'queued' | 'launching' | 'active' | 'waiting' | 'done' | 'failed'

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
  | 'matched' | 'skipped' | 'not-applicable' | 'held' | 'released' | 'approval-requested' | 'approved'
  | 'dismissed' | 'queued' | 'launched' | 'step-done' | 'step-failed' | 'wait-met' | 'wait-not-met'
  | 'wait-overridden' | 'dropped' | 'retried' | 'canceled' | 'run-done' | 'workflow-paused'
  | 'revision-proposed' | 'revision-accepted' | 'revision-rejected'
```

Invariants:

- A run is **in flight** when its state is one of the six in the `workflow_runs_one_claim` index. Those are the states that count for claim exclusivity.
- `run.state` always mirrors the cursor step, and both change in the same transaction.
- A terminal run has `ended_at` set and `cursor_step_id` left on the step it ended at, so the canvas can mark it.
- A step in `launching` or `active` holds a cap slot whatever its run's state is. A canceled run with `detached = 1` on an active step is how [SC-36](./logic.md#while-a-run-is-in-progress) keeps the slot.
- `generation` increments only when a retry replaces work whose end was already recorded. Crash recovery never changes it.

Banner mapping for [SC-43](./logic.md#where-you-see-it): Pending approval is `pending`; Held on branch is `held` with `hold_reason = 'branch'` and guard status `open`, `unchecked` or `unknown`; Branch abandoned is the same with guard status `abandoned`; Queued, Active, Failed and Dropped are the states of the same name.

## Contracts

### Recording changes and detecting matches

Back-links: [Data flow](./logic.md#data-flow) step 1, [Triggering](./logic.md#triggering), [Choosing the workflow](./logic.md#choosing-the-workflow), [SC-14 to SC-16](./logic.md#guards).

**Decision: extend the write scope and detect inside the write's transaction.** Every issue write already goes through `IssuesService.commit` (`issues-service.ts:376`), which is the only caller of `IssueStore.write`; the PR linker, ledger conversion and project sync all reach it (`issues-service.ts:352,397`, `pr-issue-linking.ts:101,106`). A SQL trigger was rejected because it cannot see the actor, which is written separately to `activity.actor_json`, or tell an engine write from a person's. An outbox read after commit was rejected because it adds a cursor and a window where a change is committed and its run is not. Creating the run in the same transaction as the change leaves no window.

CONTRACT: `src/main/issues/issue-store.ts`

```
type IssueWriteOrigin =
  | { kind: 'direct' }
  | { kind: 'workflow'; runId: string; stepId: string | null }

type IssueWriteScope = {
  db: Database.Database
  now: number
  origin: IssueWriteOrigin
  touch(projectKey: string): void
  noteIssue(uid: string): void             // call before the first write to that issue in this transaction
}

type IssueChange = { uid: string; before: IssueMatchFacts | null }   // null: the row did not exist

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
- After `work` returns and before `COMMIT`, `write` calls the hook with the collected changes inside `SAVEPOINT workflow_detect`.
  - **Error behaviour:** if the hook throws, `write` rolls back to the savepoint, inserts one `workflow_detect_backlog` row per change (`before_json`, the origin, `now`), logs, and commits the issue write. A workflow bug never fails an issue write. The tick replays the backlog.
- `IssuesService.commit` takes an optional origin and passes it through. Public methods keep their signatures and pass none, which means `direct`. After notifying listeners, `commit` calls `engine.pump()` without awaiting it.
- Engine code writes through one new method, `IssuesService.writeForWorkflow(origin, work)`, which is `commit` with a `workflow` origin. Inside it the engine calls the existing row-level functions (`addComment`, `updateIssue`, `createIssue`, `addRelation`) and its own step writes.

CONTRACT: `src/main/issues/workflows/workflow-detection.ts`

```
detectMatches(scope: IssueWriteScope, changes: IssueChange[], deps: DetectionDeps): void

type DetectionDeps = {
  liveWorkflows(projectKey: string): LiveWorkflow[]         // enabled, in position order, live revision only; from memory
  automationOriginOf(filedBy: IssueActor): { runId: string; depth: number } | null
}
```

For each change, in order:

1. Load the after facts. If `scope.origin.kind === 'workflow'` and `before !== null`, stop: an engine change to an existing issue never matches ([SC-16](./logic.md#guards)). An engine-created issue continues.
2. On a create, set `automation_depth` and `automation_origin_run_id`. For an engine create they come from the origin run's issue (depth + 1). For any other create they come from `automationOriginOf(filedBy)`.
3. For each live workflow of the project, in `position` order, compute `matchedBefore = before !== null && matchesTrigger(trigger, before, scope.now)` and `matchedAfter = matchesTrigger(trigger, after, scope.now)`. Continue only when `!matchedBefore && matchedAfter`.
4. If `after.automationDepth > 0` and the trigger does not accept automation-filed issues, write one `not-applicable` event for the issue ("Filed by automation, so workflows don't apply") and skip the workflow. No run is created ([SC-14](./logic.md#guards)).
5. If an automatic run exists for this workflow and issue, skip ([SC-3](./logic.md#triggering) a).
6. A claiming workflow checks the claim, in this order: an earlier workflow in this pass claimed; an in-flight claiming run exists; `after.status === 'in_progress' && after.workedByKind !== null` with no in-flight claiming run. On any of them, insert the automatic run with state `skipped` and the reason ("claimed by Hot bugs", "already being worked by Hot bugs", "already being worked by your session"). See [SC-7 to SC-9](./logic.md#choosing-the-workflow).
7. Otherwise insert the run with its first applicable hold, checked in this order: chain depth over 3 (`chain-depth`), global pause (`paused`), workflow `paused_reason` (`workflow-paused`), branch guard applies (`branch`). With no hold, the state is `advancing`.
8. Write a `matched` event whose summary names the workflow and the changed fields that made it match ("Workflow Hot bugs matched: priority raised to urgent").

- Invariant: detection reads only the database and in-memory definitions. It makes no async call and never touches a launcher.
- `automationOriginOf` returns the run whose active or ended start-work step created the worktree or workstream the filer works in. It reads step `resource_json` by `filedBy.worktreeId`, and for workstream members asks the workstream port which workstream holds that worktree. Issues filed by an existing workstream that was only fed a todo, or by a bot, are not automation-filed, because that work is not the workflow's own.
- `matchesTrigger` is pure. `untouchedDays` is `now - lastExternalTouchAt >= days`; `inStatusDays` is `now - statusChangedAt >= days`.
- **Reordering** ([SC-11](./logic.md#choosing-the-workflow)) only rewrites `position`. Runs are untouched.

**Manual Start work.** `startWorkOnIssue` and `claimNextReady` (`issues-claim.ts:72,43`) do not check for an existing claim today. Add one call at the top of `beginWork` (`issues-claim.ts:22`): `onManualClaim(scope, issue)`, a store-level hook the engine registers. When `scope.origin.kind === 'direct'`, it ends an in-flight claiming run that has not launched (`held`, `pending`, `queued`, or `advancing` before its first start-work step) as `dropped` with "you started work yourself". A run that already launched is left alone. This is the reverse direction of [SC-9](./logic.md#choosing-the-workflow) and is listed as an open question.

**Time conditions.** The tick calls `detectTimeCrossings(scope)` in its own write: for each live workflow with a time condition, select issues that match the other criteria, have no automatic run for that workflow, and whose crossing time (`last_external_touch_at` or `status_changed_at` plus the days) is in `(armed_at, now]`. Each goes through steps 4 to 8 above. `armed_at` is set when a workflow is enabled and when a revision that changes the trigger goes live, which is what keeps a new workflow from backfilling ([SC-5](./logic.md#triggering)). Crossings that happened while the host was down are found on the first tick after start ([SC-4](./logic.md#triggering)).

### Run interpreter

Back-links: [Data flow](./logic.md#data-flow) step 3, [Starting work](./logic.md#starting-work), [While a run is in progress](./logic.md#while-a-run-is-in-progress).

CONTRACT: `src/main/issues/workflows/workflow-engine.ts`

```
class IssueWorkflowEngine {
  pump(): void                                             // schedule one pass; safe to call from anywhere
  tick(): Promise<void>
  bindPorts(ports: WorkflowRuntimePorts | null): void
  start(): void; stop(): void

  startRuns(input: { workflowUid: string; issueUids: string[] }, actor: IssueActor): Promise<WorkflowRunSummary[]>
  approve(input: { runId: string; stepId: string; planHash: string }, actor: IssueActor): Promise<WorkflowRunDetail>
  dismiss(input: { runId: string }, actor: IssueActor): Promise<WorkflowRunDetail>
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
- **Ending:** an output that points to `end` sets the run `done`. A `failed` output with no path sets it `failed` and leaves Retry available. A `not_met` output with no path sets it `not_met`.
- **Failure streak:** when a run ends `failed`, increment `workflows.consecutive_failures`; any other terminal state except `canceled` and `dismissed` resets it to 0. At 3, set `paused_reason = 'failures'`, write `workflow-paused`, and raise an attention item ([SC-34](./logic.md#while-a-run-is-in-progress)). Enabling the workflow again clears both.

Error behaviour for the public methods, all `IssuesError`:

| Method | Code | `details.reason` | When |
|---|---|---|---|
| `approve` | `conflict` | `already_approved` | the step is no longer in `approval` ([SC-18](./logic.md#starting-work)) |
| `approve` | `conflict` | `plan_changed` | `planHash` differs from `offered_plan_hash`; `details.plan` carries the new one |
| `dismiss`, `cancel` | `conflict` | `already_ended` | the run is terminal |
| `retry` | `conflict` | `issue_claimed` | another claiming run is now in flight for the issue |
| `retry` | `conflict` | `not_failed` | the run is not `failed` |
| `startRuns` | `invalid_argument` | `workflow_not_runnable` | no live revision, or the file is invalid and no revision was ever accepted |
| any | `not_found` | | unknown run or step |

`dismiss` covers the banner's Dismiss and Remove from queue. It is allowed in `held`, `pending` and `queued` and ends the run `dismissed`; the issue gets only the event ([SC-20](./logic.md#starting-work)).

### Start-work gates

Back-links: [Data flow](./logic.md#data-flow) step 3, [SC-17 to SC-25](./logic.md#starting-work), [SC-30](./logic.md#while-a-run-is-in-progress).

A start-work step passes four gates in order. Each gate is one transaction, so a crash leaves the step at the last gate it passed.

1. **Approval.** Effective approval is the step's `approval`, else the workflow's, and always `ask` for `feed_workstream`.
   - `ask`: resolve the plan, store it as `offered_plan_json`, set the step to `approval` and the run to `pending`, and raise the attention item. `approve` is a compare-and-set on the step state and on `planHash`; the offered plan becomes `plan_json`.
   - `auto`: resolve the plan and pin it at once ([SC-21](./logic.md#starting-work)).
   - A manual run pins `preapproved_plan_json` at creation for `preapproved_step_id`, the first start-work step a dry run from the issue's current state reaches. When the run reaches that step, it is approved with that plan. Any other start-work step uses its own setting ([SC-3](./logic.md#triggering), [SC-6](./logic.md#triggering)).
   - While a step is in `approval`, a pipeline library change re-resolves its offered plan (`PipelineStore.onChanged`, `src/main/fork-workstreams/pipeline-store.ts:208`). A new hash replaces the offer and sets `offered_changed_at`, which is what the card marks as changed ([SC-19](./logic.md#starting-work) a). After approval nothing re-resolves ([SC-19](./logic.md#starting-work) b).
2. **Caps.** In one transaction, count steps in `launching` or `active`:
   - per workflow: kinds `worktree_run`, `new_workstream`, `hand_to_bot` for runs of this workflow, against `maxActive`
   - per host: the same kinds across all projects, against `meta['workflows.host_max_active']`
   - folder project: at most one `worktree_run` per `workspaceKey` ([SC-28](./logic.md#starting-work))
   - `feed_workstream` counts toward neither and is never queued ([SC-26](./logic.md#starting-work))
   - With room, the step goes to `launching` in that same transaction, so two steps cannot take one slot. Without room, the step goes to `queued` with `queued_at`. "1st in line" is the step's rank by `queued_at` among queued steps of its workflow.
   - The global pause holds a step here: it stays `queued` and the run shows `held` with `paused` ([SC-25](./logic.md#starting-work)).
3. **Re-check.** Only when this is the run's first start-work step: the issue must not be closed and `matchesTrigger` must still hold. A manual run checks only that the issue is not closed. On failure the run ends `dropped` with the reason ("the issue was canceled while queued") and the slot is released ([SC-22](./logic.md#starting-work), [SC-23](./logic.md#starting-work)). The re-check runs when the step leaves the queue, not when it enters.
4. **Launch.** See the next section.

The queue drains whenever a step leaves `launching` or `active`, and on every tick. It takes queued steps in `queued_at` order and launches each one that fits both caps.

CONTRACT: `src/main/issues/workflows/workflow-plan.ts`

```
resolvePlan(step: StartWorkStep, issue: IssueRecord, deps: PlanDeps): Promise<PinnedPlan | PlanFailure>
snapshotPipeline(scope: IssueWriteScope, entry: PipelineLibraryEntry): { rev: number; hash: string }

type PlanFailure = { failed: true; code: 'pipeline_not_found' | 'pipeline_invalid' | 'repo_unavailable' | 'workstream_unavailable' | 'bot_unavailable' | 'orchestrator_unavailable'; reason: string }
```

- `snapshotPipeline` hashes the canonical JSON of `entry.definition`. A known hash returns its row. A new one inserts `rev = max(rev) + 1` for that pipeline id. This is where "bug-fix rev 7" comes from; the pipeline library itself has no revisions (`PipelineLibraryEntry` carries only `updatedAt`, `src/shared/fork-workstreams/workstream-pipeline-types.ts:326`).
- A `PlanFailure` at the approval gate fails the step with the reason and takes its `failed` output ([SC-33](./logic.md#while-a-run-is-in-progress)). The issue's status is not changed.
- Orchestrator default: `GlobalSettings.defaultTuiAgent`, as `workstream.oneOffStart` does (`src/main/runtime/rpc/methods/fork-workstreams/one-off-runs.ts:151`).

### Launching and reconciling

Back-links: [Key decisions](./logic.md#key-decisions-and-rationale) (step identities), [SC-35](./logic.md#while-a-run-is-in-progress), [What the action creates](./logic.md#what-the-action-creates).

**The rule: write the intent, look up, create only if nothing is found, then acknowledge.** A step's identity is `(runId, stepId)`. Every launcher stores the origin on what it creates and can find it again.

SCHEMA: `src/shared/issues/workflows/workflow-run-types.ts`

```
type WorkflowOrigin = { runId: string; stepId: string; generation: number }
```

CONTRACT: `src/main/issues/workflows/workflow-launch-ports.ts`

```
type FoundWork = { resource: StepResource; generation: number; status: WorkStatus; complete: boolean }
type WorkStatus =
  | { state: 'running' }
  | { state: 'done'; prUrl: string | null }
  | { state: 'failed'; reason: string }
  | { state: 'gone' }                       // the resource no longer exists

interface StartWorkLauncher {
  find(key: { runId: string; stepId: string }): Promise<FoundWork | null>      // newest generation
  launch(plan: PinnedPlan, origin: WorkflowOrigin, issue: IssueRecord, intent: LaunchIntent): Promise<StepResource>
  discardIncomplete(found: FoundWork): Promise<void>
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
  pipelines: { get(id: string): Promise<PipelineLibraryEntry>; list(): Promise<PipelineLibraryEntry[]>; onChanged(l: () => void): () => void }
}
```

`reconcileAndLaunch(step)` in `workflow-launch-reconcile.ts`:

1. The step is `launching` with `launch_intent_json` written in the cap transaction. The intent fixes every name the engine chooses, so a restart looks for exactly those names.
2. `found = await launcher.find({runId, stepId})`.
   - Found, complete, and `status.state === 'running'`: adopt it.
   - Found and not complete (a create that crashed partway): `discardIncomplete`, then launch with the same generation.
   - Found with a recorded end (`done`, `failed`, `gone`) and the step is being retried: launch with `generation + 1`.
   - Not found: launch.
3. Acknowledge in one `writeForWorkflow` transaction: step `active` with `resource_json`, run `active`, the `launched` event, and the issue claim through `beginWork` (`issues-claim.ts:22`) plus a `worktree` link when there is a worktree. The worker is `{ kind: 'agent', tool: plan.orchestratorAgent, model: plan.orchestratorModel, session: { agentSessionId }, worktreeId, branch }` and the recorder is the approver ([SC-17](./logic.md#starting-work)).
4. A launcher that throws fails the step with the error message and releases the slot. A missing port fails it with "isn't available on this host".

- Postcondition: for one `(runId, stepId)` there is at most one resource that is not ended.
- A step still `launching` at engine start, or `launching` for more than two minutes at a tick, is run through `reconcileAndLaunch` again.
- **Retry from this step** sets the failed step back to `launching` through the cap gate with its pinned plan and writes a `workflow_step_attempts` row. It does not ask for approval again.

Crash points, and what the next start does. Each row is a test case.

| Launcher | Crash after | Recovery |
|---|---|---|
| any | intent written, nothing created | `find` returns null; launch |
| worktree run | worktree created, one-off not started | `find` locates the worktree by the intent's repo and branch; launch the one-off on it |
| worktree run, new workstream | record inserted (`workstream-one-off-create.ts:297`), member not attached or pipeline not applied | `find` returns `complete: false`; `discardIncomplete`; launch |
| worktree run, new workstream | fully created, not acknowledged | `find` returns it running; adopt |
| feed workstream | todo added, not acknowledged | `find` locates the todo by origin; adopt |
| hand to bot | item opened, trigger not delivered | `find` returns `complete: false`; `launch` delivers the trigger for the existing item |
| hand to bot | trigger delivered, not acknowledged | `find` returns it running; adopt |
| any | acknowledged | nothing to do |
| issue action | anywhere | the action and its step commit together, so it either happened and is recorded or did neither |

#### Worktree run

Back-link: [SC-17](./logic.md#starting-work), [SC-28](./logic.md#starting-work), [SC-29](./logic.md#while-a-run-is-in-progress).

A one-off run attaches to a workspace that already exists; `createOneOffRun` creates no worktree (`workstream-one-off-create.ts:143-226`). So this launcher has two effects.

1. **Worktree** (git projects only). `runtime.createManagedWorktree` (`src/main/runtime/workspaces/workspace-creation.ts:46`) with `repoSelector`, `name`, `baseBranch` and `branchNameOverride` from the intent (`src/main/runtime/runtime-managed-worktree-create-types.ts:19-27`), and no `startupAgent`. The headless automation launch is the precedent (`src/main/automations/headless-automation-agent-launch.ts:88`). The intent's name is `<issue id lowercased>-<first four words of the title, slugged>`, with the first 6 characters of the run id appended when a worktree of that name exists.
2. **One-off run.** `service.oneOff.create(input)` (`src/main/fork-workstreams/workstream-one-off-runs.ts:15`) with the tracker `{ provider: 'quirky', key: issue.id, title, issueKind }`, so the brief comes from the issue (`workstream-tracker-brief.ts:23`), plus `origin`, `pinnedDefinition` and `startedBy: { kind: 'workflow', workflowName, runId }`.

In a folder project there is no step 1. `workspaceKey` is `folderWorkspaceKey(folder.id)` (`src/shared/workspace-scope.ts:11`) and the run happens in the folder.

CONTRACT: `src/main/fork-workstreams/workstream-one-off-create.ts`, `workstream-one-off-runs.ts`

```
type OneOffCreateInput = { …existing fields; origin?: WorkflowOrigin; pinnedDefinition?: PipelineDefinition }
WorkstreamOneOffRuns.findByOrigin(key: { runId: string; stepId: string }): Workstream | null   // newest generation, archived included
WorkstreamOneOffRuns.discardIncomplete(id: string): Promise<void>
Workstream.origin?: WorkflowOrigin | null
```

- `origin` is stored on the record. `workstreamSchema` is a `z.looseObject` (`workstream-schema.ts`), so older builds keep and ignore it. Add `'workflow'` to the starter kind's `openEnum` (`workstream-schema.ts:136-138`).
- `findByOrigin` scans `book.all()` the way `findActiveOneOff` does (`workstream-one-off-create.ts:102-112`).
- A record is **complete** when `pipelineRun` is set and `orchestrator.state !== 'starting'`. `discardIncomplete` calls the existing `rollbackCreatedWorkstream` (`workstream-one-off-create.ts:317`).
- `pinnedDefinition` replaces the library lookup. `applyPipeline` reads `entry.definition` from the store at apply time (`pipeline-apply-ops.ts:52-53`); thread the optional definition through `onPipelineApplyOnCreate` (`pipeline-registration.ts:296-301`) so the run's `PipelineRun.definition` is the pinned one. The field is on the internal call only, not on the RPC schema, so no client can pin an arbitrary definition.
- Errors from `createOneOffRun` become a failed step with their message: `one_off_run_active`, `workspace_in_other_workstream`, `pipeline_invalid`, `one_off_orchestrator_unavailable` (`workstream-one-off-create.ts:152-167,221-224`).
- Status, from the record: `oneOff.outcome === 'finished'` is done with `oneOff.prUrl`; `'stopped'` or `'worktree-removed'` is failed with that reason; `archivedAt === null` is running; no record is gone.

#### New workstream

- `WorkstreamLifecycle.create` (`workstream-lifecycle.ts:69`) with `name` from the intent title, the quirky tracker, `pipelineId`, `anchorRepoId: plan.repoId`, `origin` and `pinnedDefinition`. Add `origin?` and `pinnedDefinition?` to `WorkstreamCreateParams` on the internal path only.
- `tracker_already_linked` (`workstream-lifecycle.ts:105-110`) for a workstream with a different origin fails the step with "QRK-215 is already linked to workstream <name>".
- Complete has the same meaning as for a one-off. `discardIncomplete` uses `rollbackCreatedWorkstream`.
- Status: `pipelineRun.status === 'completed'` is done; `archivedAt !== null` before that is failed with "the workstream was archived"; otherwise running. The PR URL is read with the same `draftPrUrlOf` rule as one-offs (`workstream-one-off-create.ts:117-129`); export that function.

#### Feed workstream

- `WorkstreamService.addTodo(id, { text, by, origin })` (`workstream-service.ts:387`). `Todo` gains `origin?: WorkflowOrigin`; `todoSchema` is a `z.looseObject` (`workstream-schema.ts:110`). The text is `<issue id> <title>`.
- `find` scans the target workstream's `todos` for the origin. A todo is always complete.
- Status: `state === 'done'` is done; the workstream archived is failed; the todo missing from the list is failed with "the todo was removed"; otherwise running.
- A target workstream that is archived or missing at launch fails the step.

#### Hand to bot

Bot items are opened only by the bot's own agent today (`bot-verb-runner.ts:182`), and a `BotTrigger` has no id (`bot-trigger-queue.ts:11-27`). The host needs its own way in.

CONTRACT: `src/main/bots/bot-runtime.ts`, `bot-store.ts`

```
BotRuntime.openItemForWorkflow(input: { botId: string; title: string; text: string; externalKey: string }): Promise<{ item: BotItem; delivered: boolean }>
BotRuntime.findItemByExternalKey(externalKey: string): BotItem | null
BotRuntime.isItemDelivered(itemId: string): boolean        // a chat or a queued trigger carries this item
BotRuntime.onItemClosed(listener: (item: BotItem) => void): () => void
```

- `externalKey` is `<runId>/<stepId>#<generation>`, stored in a new nullable `external_key` column with a unique index. Bots schema goes from 3 to 4 (`bot-database.ts:8`).
- `openItemForWorkflow` inserts the item or returns the existing one for that key, then calls `deliver({ botId, kind: 'home', text, title, askedBy: 'owner', itemId })` (`bot-chats.ts:268`) unless `isItemDelivered`. The bot's pause and queue apply as they do to any trigger ([SC-27](./logic.md#starting-work)).
- `closeItem` (`bot-runtime.ts:127-162`) calls the listeners after it saves. It already returns null for an item that is closed, so a listener fires once.
- Status: item `done` is done; `canceled` is failed with the close note; `cappedAt !== null` is failed with "the bot hit its cap"; an open item is running. A full queue closes the item as canceled (`bot-runtime.ts:164-173`), which arrives as failed.
- `startBots` returns null in serve mode (`bot-registration.ts:225-226`), so `handToBot` is null there. Validation reports `bots_unavailable`, and a step that reaches launch fails with "Bots don't run on this host".

### Waits, completion and the tick

Back-links: [Data flow](./logic.md#data-flow) step 4, [SC-29 to SC-32](./logic.md#while-a-run-is-in-progress), [SC-44](./logic.md#where-you-see-it).

**Completion of active steps.** The engine calls `launcher.status(resource)` for the affected step when a signal arrives, and for every active step on each tick. Signals:

| Source | Hook | Covers |
|---|---|---|
| Workstream record changes | `WorkstreamService.onChanged(id)` (`workstream-service.ts:86`), a multi-listener bus fed by every commit (`workstream-record-book.ts:64`) | pipeline completed, one-off archived with its outcome, workstream archived, todo done |
| Bot item closed | `BotRuntime.onItemClosed` (new) | hand to bot |
| Tick | `status()` for each active step | anything missed, and bot caps |

`onPipelineCompleted` is a single-subscriber dependency already taken by the one-off archive (`pipeline-registration.ts:221`, `pipeline-context.ts:138`). Do not add a second consumer there; the record bus sees the same change.

On a terminal status the engine records the output in one transaction: `done` with `result_json.prUrl`, or `failed` with the reason. The step ends, the slot is released, the queue drains, and the cursor moves. A step with `detached = 1` ends the same way but moves no cursor.

**Waits.** Entering a wait sets `wait_until = now + timeout` and evaluates the wait at once, which is how an event that already happened passes immediately ([SC-32](./logic.md#while-a-run-is-in-progress)).

| `for` | Met when | Not met when |
|---|---|---|
| `pr_merged` | the review for the nearest earlier step's `prUrl` is `merged` | no `prUrl` ("no PR"), the review is `closed` ("closed unmerged"), or `wait_until` passed ("timed out") |
| `branch_merged` | the launched worktree's branch is merged by the guard's rule | the branch is abandoned by the guard's rule, or timed out |
| `approval` | the attention item is approved | it is dismissed, or timed out |
| `days` | `days` have passed since the step was entered | never; `timeout` is ignored |

`continueWait` takes the `met` output and writes `wait-overridden` with the caller as actor. The step's `output_reason` is `manual override`, never the event ([SC-44](./logic.md#where-you-see-it)).

CONTRACT: `src/main/issues/workflows/workflow-launch-ports.ts`

```
interface ReviewProbe {
  byBranch(input: { repoId: string; branch: string; knownNumber?: number | null }): Promise<ReviewProbeResult>
  byUrl(prUrl: string): Promise<ReviewProbeResult>
  containedInBase(input: { repoId: string; commit: string; baseRef: string }): Promise<'yes' | 'no' | 'unknown'>
  branchHead(input: { repoId: string; branch: string }): Promise<{ head: string } | 'missing' | 'unknown'>
}
type ReviewProbeResult =
  | { state: 'open' | 'draft' | 'merged' | 'closed'; provider: 'github' | 'gitlab'; number: number; headSha: string | null }
  | { state: 'none' }
  | { state: 'unknown'; reason: string }
```

- The runtime implementation calls `getHostedReviewForBranch` (`src/main/source-control/hosted-review.ts:27`) with the repo's path and execution host and `linkedGitHubPR: knownNumber`. It covers GitHub and GitLab (`src/shared/hosted-review.ts:11`), and it needs a repo path, not a worktree. A squash merge needs nothing special, because the provider reports `merged` for every merge method.
- `containedInBase` runs `git fetch --no-tags origin <base branch>` and then `git merge-base --is-ancestor <commit> <baseRef>` through `gitExecFileAsync` (`src/main/git/command-runner/git-exec-file.ts:124`) at the repo path. Both commands name one ref, which keeps to the scan-safety rules in `docs/reference/git-workflow.md`. Exit 1 is `no`. Any other failure is `unknown`.
- A repo on an SSH host has no local path to run git in (`createRepoGitExec` returns null for it, `src/main/source-control/repo-default-branch.ts:52`). `containedInBase` and `branchHead` return `unknown` there, and only the review state can release a guard.
- The engine probes one review at most once per 5 minutes on the tick. The branch lookup also coalesces reads for 2 minutes (`src/main/github/client/lookup/pr-for-branch-outcome.ts:48-72`). This bounds `gh` use.
- **Fast path.** `observeIssuePullRequest` (`quirky-runtime-issues.ts:142`) also calls `engine.notePullRequest({ repoId, branch, number, state, headSha })`. The desktop feeds it while a worktree is visible (`src/main/ipc/github-pr-refresh-handlers.ts:63-86`). That poll is renderer-driven, GitHub-only, and stops after a merge (`src/shared/review-refresh-policy.ts:28`), so it is an accelerator and never the only path.

**The tick.** `workflow-tick.ts`, every 60 seconds with an unref'd `setInterval` and a re-entrancy guard, as `BotScheduler` does (`src/main/bots/bot-scheduler.ts:13,79-93`). The first tick runs at `start()`. In order:

1. Replay `workflow_detect_backlog`.
2. Reconcile steps stuck in `launching`.
3. Poll active steps.
4. Probe held branch guards and evaluate waiting steps, including timeouts.
5. `detectTimeCrossings`.
6. Drain the queue.
7. Refresh offered plans for steps in `approval`.

Each stage is wrapped so one failure does not stop the others. The clock is injected (`IssuesServiceOptions.now`, `issues-service.ts:87`).

### Branch guard

Back-links: [SC-12](./logic.md#guards), [SC-13](./logic.md#guards), [Firing once and guardrails](./logic.md#firing-once-and-guardrails).

**Decision: the guard reads `filedBy` and keeps its own row.** `filedBy` already persists `worktreeId`, `branch` and `commit` on the issue (`issue-types.ts:54-65`, captured by `worktreeFacts`, `quirky-runtime-issues.ts:242-251`), and nothing deletes them when a worktree goes away. The PR linker cannot serve here: it resolves its scope from a live worktree and returns silently when the worktree is gone (`pr-issue-linking.ts:112-118`), and it skips folder projects (`:122`).

- **Applies** when the issue's `filedBy.kind` is not `human`, `filedBy.branch` is set, and the project key does not start with `folder:` (`issue-project-resolution.ts:15-16`). A folder project never holds ([SC-28](./logic.md#starting-work)).
- **Row.** Detection inserts `workflow_branch_guards` with `repo_id` parsed from `filedBy.worktreeId` (a worktree id is `` `${repoId}::${path}` ``, `src/shared/worktree/types.ts:103`), `branch`, `head_commit = filedBy.commit` and `status = 'unchecked'`. The run is `held` with `hold_reason = 'branch'`.
- **Probe**, right after commit and on each tick:
  1. Resolve `base_ref` once: the live worktree's `baseRef` when it still exists, else the repo default.
  2. If `branch` is the base branch, the status is `merged` (filed on main).
  3. `review.byBranch`. `merged` gives `merged`. `closed` gives `abandoned` with "PR closed without merging". A found review stores its provider and number, so later probes work after the branch is deleted.
  4. `review.branchHead`. A head updates `head_commit`.
  5. `review.containedInBase(head_commit)`. `yes` gives `merged`.
  6. Branch `missing`, no review or a closed one, and not contained: `abandoned` with "branch deleted".
  7. Any `unknown` with no positive answer: `unknown` with "can't check the branch right now". Retry on the next tick ([SC-13](./logic.md#guards) c).
  8. Otherwise `open`.
- **On `merged`:** write `released`, re-check the issue against the trigger, then set the run `advancing`, or `dropped` when it no longer matches.
- **A deleted worktree** changes nothing ([SC-13](./logic.md#guards) b): the row holds the repo and branch.
- **`release`:** `now` releases a held run whatever the guard says (Release now). `against-base` is the same call, offered on the abandoned banner as Run against main. Both write `released` with the caller as actor.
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
reviewRevision(input: { workflowUid: string; rev: number; decision: 'accept' | 'reject' }, actor: IssueActor): WorkflowDetail
reorder(input: { projectKey: string; slugs: string[] }, actor: IssueActor): void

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
- A new workflow is created disabled with `position = max + 1`.
- Invariant: only a `live` revision is ever matched, and in-flight runs keep reading the `definition_json` of their own `workflow_rev`.

CONTRACT: `src/main/issues/workflows/workflow-file-store.ts`

```
class WorkflowFileStore {
  constructor(root: () => string, revisions: WorkflowRevisions, now?: () => number)
  watch(): void; stop(): void
  materialize(projectKey: string): Promise<void>            // write any missing file from its live revision
  restore(workflowUid: string): Promise<void>               // rewrite the file from the live revision
  moveProject(fromKey: string, toKey: string): Promise<void>
}
```

- Writes are atomic (temp file, then rename) and serialized, as in `PipelineStore` (`pipeline-store.ts:33,229`). The watcher is `fs.watch(dir, { persistent: false })` per project directory, ignoring dot files and anything not ending `.yaml` (`pipeline-store.ts:176-201`).
- On a watch event the store reads the file and compares its hash with the newest revision's `content_hash`. Equal means its own write, or no change: do nothing. This is how own writes are told from outside edits, which `PipelineStore` does not do.
- **Outside edit, valid:** `saveWorkflow` with `source: 'file'`, `byUser: false` and the actor `{ kind: 'unknown-agent' }`. An enabled workflow therefore gets a proposal, because an edit made outside Quirky cannot be shown to come from a person.
- **Outside edit, invalid:** set `file_state = 'invalid'` and `file_problems_json`. The live revision keeps running. The editor shows the notice with Show diff (file against live revision) and Restore ([SC-38](./logic.md#editing-workflows)).
- **New file:** a new disabled workflow whose slug is the file name.
- **Deleted file:** `file_state = 'missing'`. The workflow keeps running and the editor offers Restore.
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
issues.workflows.review     { target, workflow, rev, decision }          -> { workflow: WorkflowDetail }      // user only
issues.workflows.restoreFile{ target, workflow }                         -> { workflow: WorkflowDetail }
issues.workflows.matches    { target, workflow }                         -> { matches: WorkflowMatchPreview[]; capSummary: CapSummary }
issues.workflows.test       { target, workflow, yaml?, issue, assume? }  -> WorkflowDryRun
issues.workflows.settings.set { paused?, onResume?, hostMaxActive? }     -> { settings: WorkflowHostSettings }
issues.workflows.runs.list  { target, states?, workflow?, issue?, limit?, beforeEventId? } -> { runs: WorkflowRunSummary[]; recent: WorkflowEvent[] }
issues.workflows.runs.get   { runId }                                    -> { run: WorkflowRunDetail }
issues.workflows.runs.start { target, workflow, issues: string[] }       -> { runs: WorkflowRunSummary[] }
issues.workflows.runs.approve  { runId, stepId, planHash }               -> { run: WorkflowRunDetail }
issues.workflows.runs.dismiss  { runId }                                 -> { run: WorkflowRunDetail }
issues.workflows.runs.release  { runId, mode }                           -> { run: WorkflowRunDetail }
issues.workflows.runs.continue { runId, stepId }                         -> { run: WorkflowRunDetail }
issues.workflows.runs.retry    { runId, stepId? }                        -> { run: WorkflowRunDetail }
issues.workflows.runs.cancel   { runId }                                 -> { run: WorkflowRunDetail; continuing: ContinuingWork[] }

type WorkflowHostSettings = { paused: boolean; hostMaxActive: number; activeOnHost: number; heldByPause: number }
type WorkflowSummary = { uid; slug; name; position; enabled; pausedReason; claimsIssue; approval; maxActive; active; liveRev;
                         proposedRev: number | null; fileState; matchesToday: number; triggerSummary: string }
type WorkflowDetail = WorkflowSummary & { yaml: string; definition: WorkflowDefinition; problems: WorkflowProblem[];
                         proposed: { rev: number; yaml: string; author: IssueActor; proposesEnable: boolean; createdAt: number } | null }
type WorkflowRunSummary = { id; workflowUid; workflowName; workflowRev; issueId; issueTitle; origin; claiming; state; holdReason;
                         stateReason; cursorStepId; stepIndex; stepCount; queuePosition: number | null; offeredPlan: PinnedPlan | null;
                         offeredPlanChanged: boolean; resource: StepResource | null; guard: { branch: string; status: string } | null;
                         createdAt; updatedAt }
type WorkflowRunDetail = WorkflowRunSummary & { definition: WorkflowDefinition; steps: WorkflowStepView[]; events: WorkflowEvent[] }
type WorkflowStepView = { stepId; kind; state; output; outputReason; plan: PinnedPlan | null; resource: StepResource | null;
                         result: { prUrl?: string; filedIssueId?: string; error?: string } | null; waitUntil: number | null;
                         attempts: { generation: number; startedAt: number; endedAt: number | null; outcome: string | null; reason: string | null }[] }
type WorkflowMatchPreview = { issueId; title; priority; heldBy: 'branch' | null; branch: string | null; plan: PinnedPlan | null }
type CapSummary = { workflowActive: number; workflowMax: number; hostActive: number; hostMax: number }
type WorkflowDryRun = { winner: { slug: string; position: number; matching: number } | null; alsoRuns: string[];
                         skip: string | null; guard: string; path: { stepId: string; output: string; explanation: string }[];
                         approval: { mode: 'ask' | 'auto'; summary: string } | null; cap: string; hold: string | null }
```

- Register `ISSUE_WORKFLOW_METHODS` beside `ISSUES_METHODS` (`src/main/runtime/rpc/methods/index.ts:78,112`). Bind every params schema there, then regenerate the catalog. COMMAND: `pnpm generate:rpc-params-catalog` (a generator, `package.json:71`, so it may run locally).
- Do not add these methods to the mobile routes (`src/main/runtime/runtime-rpc/runtime-rpc-mobile-method-routing.ts`); default deny keeps them off the phone. Mobile approves through `needsYou.answer`.
- **Actor.** Every handler resolves `ctx.runtime.resolveIssueActor(ctx, params.target)` (`quirky-runtime-issues.ts:93`), as the issue methods do (`src/main/runtime/rpc/methods/issues.ts:44-51`), and the actor is recorded on the event.
- **Person or agent.** `byUser = hasUserTransportProvenance(ctx.caller, ctx.clientKind)` (`src/main/runtime/rpc/user-transport-provenance.ts:10-15`): the desktop, or a paired device that is the mobile app. It is the test `assertUserTransport` uses for pipeline library writes (`src/main/runtime/rpc/methods/fork-workstreams/workstream-rpc-caller.ts:55`, `pipelines.ts:202`). Everything else, including `local-cli` and the avatar, is treated as an agent.
- `issues.workflows.review` and `issues.workflows.settings.set` require `byUser`. Otherwise they throw `PublicRpcError('unauthorized', 'caller_not_allowed', …)`, built the way `needs-you.ts:64-79` builds its errors. An agent accepting its own proposal would empty the rule, and the pause and host max are the owner's spend controls.
- Every other method is open to agents ([SC-42](./logic.md#editing-workflows) a), including `runs.approve`.
- `IssuesError` codes map to the stable codes the issue methods already use; `conflict` exits 5 and `invalid_argument` exits 2 (`src/shared/public-rpc/error-contract.ts:19-28`).
- `matches` lists open issues the live trigger matches now that have no in-flight run for this workflow, with the plan a manual run would pin. An issue whose filing branch is unmerged carries `heldBy: 'branch'` and is unticked by default in the dialog ([SC-6](./logic.md#triggering)).
- `test` runs `workflow-dry-run.ts`: the same matcher, claim check, gate logic and cap count as the engine, with no writes. `assume` maps step ids to outputs and defaults to `done` and `met`. Passing `yaml` tests an unsaved draft ([SC-40](./logic.md#editing-workflows)).
- `settings.set` with `paused: false` requires `onResume`. `start` releases runs held by `paused`; `dismiss` ends them `dismissed` ([SC-25](./logic.md#starting-work)).

### CLI

Back-links: [SC-46](./logic.md#where-you-see-it), [SC-42](./logic.md#editing-workflows).

Nested paths follow `issue decision …` (`src/cli/specs/issue.ts:96-130`), with handler keys as the space-joined path (`src/cli/handler-group-manifest.ts:164-175`). `issue` is already a top-level command (`src/main/startup/cli-command-names.ts:52`).

CONTRACT: commands (`src/cli/specs/issue-workflow.ts`)

```
quirky issue workflow list [--json]
quirky issue workflow show <workflow> [--rev <n>] [--yaml] [--json]
quirky issue workflow create (--file <path|-> | --template <fix-a-bug|route-to-a-workstream|follow-up-after-merge>) [--name <text>] [--json]
quirky issue workflow edit <workflow> [--file <path|->] [--name <text>] [--max-active <n>] [--approval <ask|auto>] [--also-runs <true|false>] [--if-revision <n>] [--json]
quirky issue workflow enable <workflow> [--json]
quirky issue workflow disable <workflow> [--json]
quirky issue workflow order <workflow> <workflow>… [--json]
quirky issue workflow test <workflow> --issue <id> [--assume <step>=<output>]… [--file <path|->] [--json]
quirky issue workflow run <workflow> (--issue <id>… | --matches) [--json]
quirky issue workflow runs [--state <state,…>] [--workflow <workflow>] [--issue <id>] [--limit <n>] [--json]
quirky issue workflow approve <run-id> [--plan <hash>] [--json]
quirky issue workflow dismiss <run-id> [--json]
quirky issue workflow retry <run-id> [--step <id>] [--json]
quirky issue workflow cancel <run-id> [--json]
```

- `<workflow>` is the slug. All commands take the issue target flags (`--workspace`, `--project`, `--group`) through `issueTarget` (`src/cli/handlers/issue-arguments.ts`).
- Handlers call a `workflowRequest` modelled on `issueRequest` (`src/cli/handlers/issue-request.ts:14-38`): check `status.get` for the capability, throw `RuntimeClientError('unavailable', …)` with "Update Quirky on this host to use issue workflows" when it is missing, then call with `createOrchestrationCompatibilityEnvelope(process.env)` so the host can attribute the call.
- `edit` with field flags reads the workflow, patches the definition with `applyWorkflowPatchToYaml`, and saves with the read revision as `ifRevision`. `edit --file` replaces the YAML.
- `approve` without `--plan` reads the run and sends its current `offeredPlan.hash`, printing the plan summary it approved. With `--plan` it sends that hash, which is how a script approves exactly what it inspected.
- `run --matches` calls `matches` and starts a run for each match that is not held on a branch.
- Output. `--json` prints the RPC result through `printResult` (`src/cli/format.ts:72-82`). Text output:
  - `list`: one line per workflow, `<position>  <slug>  <on|off|paused>  <approval>  <active>/<max>  <name>`, plus `(rev <n> waiting for review)` when a proposal exists.
  - `runs`: `<run-id>  <issue-id>  <slug>  <state>  <reason or step>`.
  - `test`: the Test panel rows from [SC-40](./logic.md#editing-workflows), one per line.
  - `cancel`: the run line, then "Still running:" and one line per continuing item.
- Exit codes.
  - A proposal is success: exit 0, the result has `status: 'proposed'`, and stderr gets "Saved as rev <n>. It waits for review in Quirky and does not run yet."
  - Validation failure: exit 2, with each problem as `<line>:<column> <message>` on stderr.
  - `conflict` reasons (`already_approved`, `plan_changed`, `stale_revision`, `issue_claimed`): exit 5.
  - A missing capability: exit 6.
- Flag help goes in `src/cli/issue-flag-help.ts`. Document the commands in `skills/quirky-issues/SKILL.md`, then regenerate. COMMAND: `pnpm generate:bundled-skill-guides` (`package.json:75`).

### Attention: notifications, Needs you and the triage badge

Back-links: [SC-45](./logic.md#where-you-see-it), [SC-17](./logic.md#starting-work), [SC-18](./logic.md#starting-work), [Feedback on the issue and failures](./logic.md#feedback-on-the-issue-and-failures).

CONTRACT: `src/main/issues/workflows/workflow-attention.ts`

```
interface AttentionPort {
  requestApproval(input: { key: string; title: string; text: string; projectLabel: string; issueId: string }): void
  resolveApproval(key: string, outcome: 'approved' | 'dismissed' | 'ended'): void
  notify(input: { title: string; body: string; to: ('desktop' | 'mobile')[] }): void
}
```

- `key` is `step:<runId>:<stepId>` for a pending step or an approval wait, and `rev:<workflowUid>:<rev>` for a proposed revision.
- `requestApproval` records a Needs you item through `getNeedsYouLedger()?.record(…)` (`src/main/needs-you/needs-you-ledger.ts:333`) with:
  - `kind: 'approval'`, an existing kind whose answer shape is `approve-reject` (`src/shared/needs-you/needs-you-types.ts:89-91`), so every Needs you client can already render and answer it
  - `source: { kind: 'issue-workflow', id: key }` (`InboxItemSource.kind` is a free string, `src/shared/avatar/avatar-types.ts:290-292`)
  - `holdKey` from a new `ParsedHoldKey` kind `'issue-workflow'`, formatted `iwf:<hostId>:<key>` (`src/shared/avatar/avatar-hold-keys.ts:141`). `parseHoldKey` returns null for a prefix it does not know (`:68`), so older builds are unaffected.
  - `blocked: true`, `informational: false`, `title` set to the plan summary, `originalText` set to the banner sentence
- The blocking item is what raises the desktop notification and the phone push, through the ledger's existing alert path. Add no second notification for approvals. With no ledger, fall back to `runtime.dispatchMobileNotification`, as `alertHooklessWait` does (`src/main/needs-you/needs-you-sources.ts`).
- **Answering.** In `needsYou.answer`, add a branch beside the chat-prompt branch (`src/main/runtime/rpc/methods/needs-you.ts:306-318`) for items whose hold key parses as `issue-workflow`. It runs before `requireAnswers`, so it does not depend on the avatar binding. `optionId: 'approve'` calls `engine.approve` with the current offered hash, or `reviewRevision` accept. `optionId: 'reject'` calls `engine.dismiss`, or reject. The ledger's `claim` (`needs-you.ts:297`) already lets one answer win; the engine's compare-and-set is the second guard, and the loser sees "Already approved".
- The avatar must not answer these. In `runItemAction` (`src/main/avatar/avatar-item-actions.ts:344`), the `approval` case fails with `kind-is-yours` when the hold key is `issue-workflow`.
- `resolveApproval` runs whenever the step leaves `approval` by any route (desktop, CLI, a canceled run), so the item never outlives its step.
- `notify` uses `getActiveNotificationDeliveryService()?.dispatch` (`src/main/notifications/notification-delivery-service.ts:56`) with a new `NotificationEventSource` member `'issue-workflow'` (`src/shared/notification-settings-types.ts:38-47`) for desktop, and `runtime.dispatchMobileNotification` for mobile. Default text is the workflow name and the issue id.
- Auto-pause after three failures and a held match on an abandoned branch use `notify`, not an approval item.
- **Triage badge.** `IssueSummary.perProject[]` gains `workflowPendingCount`: runs in `pending` plus proposed revisions (`issue-types.ts:204`, `issues-triage.ts:144-164`). The existing `triageCount` is unchanged, so an older client's badge still matches its triage list. New clients add the two in `issuesTriageCount`.

**Issue activity.** `readActivity` (`issues-activity.ts:82`) merges `workflow_events` rows for the issue into its result as `{ type: 'workflow', body: summary, actor, at }`, ordered by time. The events live in their own table and are not written to `activity`: an older build that opens this database read-only runs `activityType` over every `activity` row and throws on a type it does not know (`issues-activity.ts:56-61`). The launch claim is a real `claim` row written by `beginWork`. No `IssueActor` kind and no `IssueLinkedWork` kind is added; both are parsed by strict unions (`issues-row-mapping.ts:28,82`).

## Renderer

Back-links: [Screens](./logic.md#screens), [SC-41](./logic.md#editing-workflows), [SC-43](./logic.md#where-you-see-it), [SC-44](./logic.md#where-you-see-it). All of it follows `docs/STYLEGUIDE.md`: tokens from `src/renderer/src/assets/main.css`, shadcn primitives from `components/ui/`, `lucide-react` icons, three elevation levels and no new ones (STYLEGUIDE "Radius and elevation").

### Shared editor parts

**Decision.** The pipeline canvas is a hand-rolled SVG with no graph library (`PipelineCanvas.tsx:158-172`). Its viewport is generic, and its layout is one horizontal row with a fixed height (`pipeline-canvas-layout.ts:9,39`), which cannot draw branches. So the viewport and primitives are shared and each feature keeps its own layout and nodes.

| Today | Becomes | Notes |
|---|---|---|
| `PipelineCanvas` pan, zoom, fit, dotted background, toolbar, arrow marker, `children` dock (`PipelineCanvas.tsx:33`) | `flow-canvas/FlowCanvas.tsx` | props: `contentWidth`, `contentHeight`, `toolbar`, `readOnly`, `children` (SVG content), `dock` (the inspector) |
| `PipelineCanvas` stage content | stays in `PipelineCanvas.tsx`, rendered inside `FlowCanvas` | props unchanged (`PipelineCanvas.tsx:14-23`) |
| `CanvasPill` (`PipelineCanvasStageNode.tsx:23`) and the node box in the same file | `flow-canvas/FlowCanvasPill.tsx`, `flow-canvas/FlowNodeBox.tsx` | `FlowNodeBox` gains `status?: 'done' | 'active' | 'failed' | 'untaken'` and `dimmed?` |
| `PipelineCanvasStageNode` | stays | imports the two shared primitives |
| `truncateLabel`, `pillWidth`, `handleInteractiveKeyDown` (`pipeline-canvas-layout.ts:84,161,165`) | `flow-canvas/flow-canvas-geometry.ts` | the rest of `pipeline-canvas-layout.ts` stays |
| `StageEditorPopover` header, tabs, close and Escape shell (`StageEditorPopover.tsx:83`) | `flow-canvas/FlowInspectorShell.tsx` | `StageEditorPopover` keeps its seven tabs and renders into the shell |
| `PipelineYamlEditor` (`PipelineYamlEditor.tsx:153`) | `flow-canvas/FlowYamlEditor.tsx` | adds `markers?: { line: number; column?: number; message: string }[]`, set with Monaco model markers, and `readOnly?`; `PIPELINE_YAML_EDITOR_SLOT` and `salvageEditablePipelineDefinition` stay in the pipelines folder |
| the validation banner block (`PipelinesSettingsSection.tsx:420`) | `flow-canvas/FlowProblemsBanner.tsx` | pipelines keep the same `data-slot` |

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
- **Automation view** (`AutomationView.tsx`). A header with the pause `Switch` and the host max `NumberField` (the control `PeersPane.tsx` uses), then `Tabs` for Workflows, Pending, Held, Queued, Active and Recent. Run rows reuse `IssueRow`. The editor, run view and review open in the same main area from a route kept in the slice: `{ kind: 'list' | 'editor' | 'run' | 'review'; … }`.
- **Workflow editor** (`WorkflowEditor.tsx`). Name `Input`, Also runs `Switch`, Visual and YAML `Tabs`, Save and Test workflow. Drafts sync the way the pipeline section does (`PipelinesSettingsSection.tsx:161-171`): canvas edits patch the YAML with `applyWorkflowPatchToYaml`, and YAML edits reparse. Save is disabled while `validateWorkflow` reports problems.
- **Run view** (`WorkflowRunView.tsx`). `Tabs` for Canvas and Timeline over `runs.get`. The canvas is `WorkflowCanvas` with `readOnly` and the run's own `definition`.
- **Issue banner** (`IssueWorkflowBanner.tsx`), mounted after `</header>` in `IssueSidePane.tsx:94`, above the scroll column (`:96`).
- **Run workflow…** A `Button variant="outline" size="sm"` beside Start work (`IssuePropertiesRail.tsx:271`).

### Mock gaps

Each row is a gap from [mock/screens.md](./mock/screens.md).

| Gap | Built as |
|---|---|
| Rule row (`rule-row`) | `WorkflowRow.tsx`: one dense row with the position, a `Switch`, the name and `triggerSummary`, an approval `Badge`, `active/max`, and status badges ("Paused after 3 failures", "Change waiting for your review") |
| Drag handle (`rule-order`) | `@dnd-kit/sortable` vertical list, following `components/tab-bar/SortableTab.tsx`. Drop calls `reorder`. The keyboard sensor is on, so order can change without a pointer. |
| Starter templates (`starter-templates`) | three `Card`s from `workflow-starters.ts` plus Start from scratch, shown when the project has no workflows. A card opens the editor with the starter YAML as an unsaved draft. |
| On-failure path (`failure-path`) | edges with `tone: 'failure'`: dashed stroke in `--destructive` with a `FlowCanvasPill` label |
| Add-node palette (`node-palette`) | a `Popover` with a `Command` list of node types, grouped Conditions, Start work, Waits, Issue actions, Notify. Start-work items are disabled with the SC-10 reason when Also runs is on. |
| Matches today and Run on these (`match-preview`) | a line in the trigger inspector from `matches`: "4 issues match today" and a Run on these button, disabled at zero |
| Invalid file notice (`file-invalid`) | `FlowProblemsBanner` in the warning family (`status-warning-*`) with Show diff and Restore rev N; the YAML editor shows the file text with markers |
| Branch guard on the trigger (`branch-guard`) | a `Badge` with the `GitBranch` icon on the trigger node, and a read-only line in the trigger inspector. Not shown for a folder project. |
| Labeled outputs (`out-yes`, `out-failed`, `out-timeout`) | `FlowCanvasPill` at the start of each edge, from `edges[].label` |
| + insert on an edge (`insert-node`) | a `+` button at each edge midpoint that opens the palette and inserts the node between the two steps, rewiring that one output |
| Dry-run panel (`test-panel`) | `WorkflowTestPanel.tsx` docked in `FlowInspectorShell`: an issue picker (`Command` in a `Popover`), assumed-outcome selects, and the `WorkflowDryRun` rows. The canvas dims nodes that are not on `path`. |
| Also-runs error (`also-runs-error`) | a `FlowProblemsBanner` line from `also_runs_starts_work`; Save stays disabled |
| Now vs queued summary (`cap-summary`) | text in the Run on these dialog computed from `capSummary` and the ticked count: "3 selected. 0 start now, 3 wait in line" |
| Exactly what is approved (`approval-scope`) | a `SecuritySurface` block in the same dialog that lists each distinct `plan.summary` among the ticked issues |
| Step timeline (`run-timeline`) | `WorkflowRunTimeline.tsx`: `WorkflowRunDetail.events` in order, in the row style of `IssueActivityFeed` |
| Wait step and Skip wait (`wait-step`) | the wait node's inspector: what it waits for, `waitUntil` as a date and time left, and Continue without waiting |
| Node inputs, outputs, attempts (`run-node-detail`) | `WorkflowRunStepInspector.tsx` in `FlowInspectorShell`: the pinned plan, the resource link, the result, and the attempts list with Retry from this step on a failed step |
| Issue banner (`banner`) | `IssueWorkflowBanner.tsx`: an inline block with an icon, the sentence and one or two buttons, per the SC-43 table. Pending uses `SecuritySurface`, because it is an approval card outside a dialog (STYLEGUIDE "Picking the right primitive"). Also-runs runs sit in a `Collapsible` below. |
| Mobile approval card and Approve (`approval-card`, `m-approve`) | see [Mobile](#mobile) |

### Flows with no mock

- **Run workflow… on an issue** ([SC-3](./logic.md#triggering)). The button opens a `Popover` with a `Command` list of the project's workflows that have a live revision, enabled or not. Choosing one opens a confirm `Dialog` with the approval-scope block for that issue's plan and a Start run button, which calls `runs.start`. A workflow whose in-flight run already holds the issue is listed disabled with "Already running for this issue".
- **Review of a proposed revision** ([SC-42](./logic.md#editing-workflows)). `WorkflowReviewView.tsx`, opened from the row badge or the notification: a header ("Rev 5 proposed by Claude in qrk-250", and "Also turns this workflow on" when `proposesEnable`), the Monaco `DiffEditor` in its inline mode over the live and proposed YAML (the editor `components/editor/DiffViewer.tsx` already wraps), and Accept (`primary`) and Reject (`outline`; rejecting is not destructive, STYLEGUIDE UX rule 3). Both call `review`.
- **Cancel run dialog** ([SC-36](./logic.md#while-a-run-is-in-progress)). `Dialog` titled "Cancel this run?". With active work the body reads "This keeps running and keeps its slot until it ends:" followed by one line per `ContinuingWork`, each with a Stop link: a one-off calls `workstream.oneOffStop`, a workstream opens its dashboard, a bot item opens the bot. Buttons are Keep run and Cancel run. The list is computed on open from the run's active step through `describe`, and `cancel` returns the same list.

### Localization

UI strings need entries in the six language catalogs (`en, es, fr, ja, ko, zh`), as the one-off runs spec records. Issues components use `translate('issues.…', '<English>')` (`IssueActivityFeed.tsx:27`); keep new keys under `issues.workflows.*`.

## Mobile

Back-links: [SC-17](./logic.md#starting-work), [SC-45](./logic.md#where-you-see-it), Screens: Mobile Needs you.

Mobile has no issue screens and calls no `issues.*` method, so its whole surface is the Needs you section.

- `NeedsYouView` (`mobile/src/needs-you/needs-you-view.ts:36-68`) gains `workflowApprovals: NeedsYouItemRow[]`: waiting rows whose `item.source.kind === 'issue-workflow'`. They leave `waiting` and still count in `count`.
- `NeedsYouWorkflowApprovals.tsx` renders the section titled "Workflow approvals" above Waiting on you in `NeedsYouSections.tsx`. A card shows `item.title` (the plan summary), the issue id and project from `item.origin`, and two buttons.
  - **Approve** calls `answerNeedsYouItem` with `{ optionId: 'approve' }` (`mobile/src/needs-you/needs-you-operations.ts:137`).
  - **Dismiss** opens `ConfirmModal` (`mobile/src/components/ConfirmModal.tsx:21`) and then sends `{ optionId: 'reject' }`.
  - The `already-resolved` outcome (`needs-you-operations.ts:65-70`) shows "Already approved" ([SC-18](./logic.md#starting-work)).
- The empty state is the existing one (`NeedsYouSections.tsx:108-119`).
- No capability check is needed on the phone. A host without workflows records no such items, and an older phone shows these items as ordinary approvals with Approve and Reject, which do the same thing.

## DO-NOT-CHANGE fences

- **`PullRequestIssueLinker`** (`src/main/issues/pr-issue-linking.ts`). Its candidate rules and the close-on-merge order (`:84-110`) are how issues close today. The link written in the merged state is what stops a reopened issue from being closed again. The engine reads review state itself and does not go through the linker.
- **The `IssueActor` and `IssueLinkedWork` unions** (`src/shared/issues/issue-types.ts:54-65,74-86`) **and their strict schemas** (`issues-row-mapping.ts:28,82`). A new kind makes an older build fail to hydrate any issue that carries it.
- **Rows in the `activity` table** keep the nine existing types (`issues-activity.ts:44-54`). `activityType` throws on anything else, including for an older build reading this database.
- **`IssuesService` public method signatures** (`issues-service.ts:139-341`). The PR linker, ledger translation, workstream briefs and the consult wiring depend on them. Origin is passed inside the service, never by callers.
- **`triageCount`** (`issues-triage.ts:164`). Older clients show it beside a triage list computed the same way; adding to it would show a badge with nothing behind it.
- **`onPipelineCompleted`** (`pipeline-registration.ts:221`, `pipeline-open-ops.ts:335`). It is a single callback that archives a finished one-off. Replacing or wrapping it would break that archive, and the engine depends on the archive to see `outcome: 'finished'`.
- **`createOneOffRun`'s existing checks and rollback** (`workstream-one-off-create.ts:152-167,199-224`). One active run per workspace is what makes the folder cap of 1 hold even if the engine's count is wrong.
- **`assertUserTransport` on `pipeline.*` and `workstream.pipelineApply`** (`pipelines.ts:202`). The pinned definition reaches `applyPipeline` through the lifecycle hook, never through those RPC methods, so library edits and applies stay user-only.
- **`PipelineCanvas` props and `PIPELINE_YAML_EDITOR_SLOT`** (`PipelineCanvas.tsx:14-23`, `PipelineYamlEditor.tsx:35`). `PipelinesSettingsSection.test.tsx` selects on them, and it is the regression gate for the extraction.
- **`hasUserTransportProvenance`** (`user-transport-provenance.ts:10-15`). Pipeline writes and the review rule both rest on it. Do not widen it so a terminal counts as a person.

## Always / Ask / Never

- **Always:**
  - Create runs only inside the write transaction that made the match.
  - Change `run.state` and its cursor step in one transaction.
  - Write the launch intent before any effect, and call `find` before `launch`.
  - Pass a `workflow` origin on every engine write.
  - Call `scope.touch(projectKey)` on every engine write.
  - Write one `workflow_events` row per transition, with a summary that names the workflow.
  - Inject the clock; no timer or `Date.now()` in engine logic.
  - Use `isFolderRepo` and the `folder:` key prefix to branch for folder projects (`src/shared/repo-kind.ts:7`).
- **Ask** (implementer's choice; note it in the PR):
  - A small in-repo glob matcher for `location` (`*`, `**`, `?` over POSIX paths) or a new dependency. No glob library is a direct dependency today.
  - The exact predicate for `isItemDelivered` in the bot store.
  - What `workedBy.tool` is for a bot handoff: the bot's name is the default.
  - Whether `src/cli/vocabulary-policy.test.ts` needs entries for `edit`, `order`, `approve`, `dismiss`, `retry` and `cancel`, or aliases.
  - Whether the editor's Visual and YAML switch is `Tabs`, as the mock says, or the `ToggleGroup` the pipeline section uses (`PipelinesSettingsSection.tsx`). Match the mock unless it reads wrong beside the pipeline editor.
  - How many Recent events to keep before paging. 200 per project is the default.
- **Never:**
  - Run tests, typechecks, lint, builds or the app on this Mac (AGENTS.md).
  - Launch work from detection, from a guard probe or from a dry run.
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
  - Agents can approve a run but cannot accept a revision, unpause, or raise the host max.
  - The review rule is a guard against unattended drift, not a sandbox: an agent with file access to the profile directory can still edit `issues.db`. A file edit to an enabled workflow becomes a proposal for the same reason.
- **Observability.** `workflow_events` is the audit trail and backs the Timeline, Recent and issue activity. Engine errors log with the `[issue-workflows]` prefix, as `[issues]` does (`pr-issue-linking.ts:58`). `meta['workflows.last_tick_at']` records the last completed tick.
- **Data migration.** Version 2 is additive: four nullable or defaulted columns with a backfill, and new tables. The backfill reads `activity` once per issue.
- **Rollback.** Removing the capability hides every entry point. Stopping the engine leaves runs where they are; none advance. A build from before version 2 opens the database read-only, so issues are readable and not writable until the newer build is back. The `origin` fields on workstream records and the bot `external_key` column are ignored by older builds, but bots schema 4 makes the bots database read-only for them in the same way.

## Testing strategy

All tests run in CI only. Engine tests use a real in-memory issue store (`supportsInMemory`, `issue-store.ts:31`), the real `IssuesService`, a fake clock and in-memory launcher fakes that implement the port contracts. Nothing mocks SQL or the service, and nothing sleeps (`docs/reference/test-antipatterns.md`).

| File | Must cover |
|---|---|
| `src/shared/issues/workflows/workflow-yaml.test.ts` | round trip of the mock's YAML; each problem code from a minimal bad file, with line numbers; comment-preserving patch |
| `src/shared/issues/workflows/workflow-trigger-match.test.ts` | each criterion, the glob, and both time conditions at the boundary |
| `src/main/issues/workflows/workflow-detection.test.ts` | SC-1, SC-2, SC-3a, SC-7, SC-8, SC-9, SC-11, SC-14, SC-15, SC-16 through real service calls; a throwing hook leaves the issue write committed and a backlog row that the tick replays |
| `src/main/issues/workflows/workflow-run-engine.test.ts` | the gates in order; SC-18 with two concurrent approvals; SC-19 a and b; SC-20 to SC-25; SC-30; SC-31 a to c; SC-32; SC-33; SC-34; SC-36 keeps the slot; SC-37; manual runs and pre-approval (SC-3b, SC-6) |
| `src/main/issues/workflows/workflow-launch-reconcile.test.ts` | every row of the crash table, by a fake that performs its effect and then throws; assert one resource per step after recovery; Retry reuses or replaces as specified |
| `src/main/issues/workflows/workflow-branch-guard.test.ts` | SC-12 with a squash merge (review `merged`, not an ancestor); SC-13 a, b and c; filed on the base branch; folder project not held |
| `src/main/issues/workflows/workflow-tick.test.ts` | SC-4 including a crossing while the host was down; no backfill before `armed_at`; wait timeouts; queue drain |
| `src/main/issues/workflows/workflow-revisions.test.ts` | the review rule matrix (SC-42); one proposal at a time; accept and reject; stale `ifRevision` |
| `src/main/issues/workflows/workflow-file-store.test.ts` | in a temp directory: own write ignored, valid and invalid outside edits, restore, re-key move, `materialize` after a lost directory |
| `src/main/issues/issues-service.test.ts` (extend) | version 1 database upgraded to 2 with both backfills; engine writes do not move `last_external_touch_at`; re-key carries workflow rows |
| `src/main/fork-workstreams/workstream-one-off.test.ts`, `workstream-lifecycle.test.ts`, `workstream-service.test.ts` (extend) | origin stored and found; `discardIncomplete`; a pinned definition is the one applied; todo origin |
| `src/main/bots/bot-workflow-items.test.ts` | one item per external key; deliver once; the close listener fires once; cap reported |
| `src/main/runtime/rpc/methods/issue-workflows.test.ts` | caller matrix: a desktop save goes live, a `local-cli` save to an enabled workflow is proposed, `review` and `settings.set` refuse non-users, agents may approve |
| `src/cli/handlers/issue-workflow.test.ts` | exit codes for proposed, invalid, conflict and missing capability; `approve` sends the offered hash |
| `src/renderer/src/components/issues/workflows/workflow-canvas-layout.test.ts` | no overlap and every edge present, for the three starters and a branching graph |
| `src/renderer/src/store/slices/issue-workflows.test.ts` | refetch on `issuesChanged`; nothing fetched without the capability |
| `src/renderer/src/components/settings/pipelines/PipelinesSettingsSection.test.tsx` | passes unchanged |
| `mobile/src/needs-you/NeedsYouScreen.test.tsx` (extend) | workflow items in their own section; Approve and Dismiss send the right option; already-resolved text |
| `tests/e2e/issue-workflows-automation.spec.ts` | Automation view default, empty and paused; editor visual, YAML and invalid; banner states. Dispatched with `e2e.yml`, then recorded in `config/ui-scoreboard.json` (AGENTS.md). |

Acceptance bar: every scenario in the trace below has at least one assertion that fails if its Then is broken. Skip tests of private helpers, of capability constants, and of handler-manifest contents beyond what `handler-group-manifest.test.ts` already checks.

## Scenario trace

Every scenario maps to the section that implements it.

| Scenarios | Section |
|---|---|
| SC-1, SC-2, SC-3a, SC-5, SC-7, SC-8, SC-9, SC-11, SC-14, SC-15, SC-16 | [Recording changes and detecting matches](#recording-changes-and-detecting-matches) |
| SC-4 | Recording changes (time conditions), [the tick](#waits-completion-and-the-tick) |
| SC-3b, SC-6 | [Start-work gates](#start-work-gates) (manual runs), [RPC](#rpc) (`matches`, `runs.start`), [Mock gaps](#mock-gaps) |
| SC-10 | [Workflow definition and YAML](#workflow-definition-and-yaml) (`also_runs_starts_work`) |
| SC-12, SC-13 | [Branch guard](#branch-guard) |
| SC-17, SC-18 | [Start-work gates](#start-work-gates), [Launching and reconciling](#launching-and-reconciling), [Attention](#attention-notifications-needs-you-and-the-triage-badge), [Mobile](#mobile) |
| SC-19, SC-21, SC-22, SC-23, SC-24, SC-25 | [Start-work gates](#start-work-gates) |
| SC-20 | [Run interpreter](#run-interpreter) (`dismiss`) |
| SC-26 | [Feed workstream](#feed-workstream), Start-work gates (caps) |
| SC-27 | [Hand to bot](#hand-to-bot) |
| SC-28 | [Worktree run](#worktree-run), Start-work gates, Workflow definition (`pipeline_needs_git`), Branch guard |
| SC-29, SC-30 | [Waits, completion and the tick](#waits-completion-and-the-tick), the launcher status rules |
| SC-31, SC-32 | Waits, completion and the tick |
| SC-33, SC-34 | [Start-work gates](#start-work-gates) (`PlanFailure`), [Run interpreter](#run-interpreter) (failure streak) |
| SC-35 | [Launching and reconciling](#launching-and-reconciling) |
| SC-36 | Run interpreter (`cancel`), [Flows with no mock](#flows-with-no-mock) |
| SC-37, SC-38, SC-42 | [Workflow files and revisions](#workflow-files-and-revisions), [RPC](#rpc) |
| SC-39 | [Where each piece lives](#where-each-piece-lives) (editor sync), Workflow definition (codec) |
| SC-40 | [RPC](#rpc) (`test`), [Mock gaps](#mock-gaps) |
| SC-41 | [Mock gaps](#mock-gaps) (starter templates) |
| SC-43, SC-44 | [Run and step states](#run-and-step-states), [Where each piece lives](#where-each-piece-lives), [Mock gaps](#mock-gaps) |
| SC-45 | [Attention](#attention-notifications-needs-you-and-the-triage-badge), [Mobile](#mobile) |
| SC-46 | [CLI](#cli) |
| SC-47 | [RPC](#rpc) (capability), [Cross-cutting](#cross-cutting) |

## Non-goals

The logic spec's [non-goals](./logic.md#scope-and-non-goals) apply. Beyond them, this tech spec does not cover:

- a general event bus for workstreams or bots; only the listeners named here are added
- revisions for the pipeline library itself; the engine snapshots what it pins
- changes to how the PR linker links or closes issues
- a mobile Automation view, issue banner or workflow editor
- deleting a workflow (see the open questions)
- a `workstream` or `bot` kind of issue link; the run's resource is the link
- migrating Automations or their scheduler

## Open questions for the logic spec

These need the owner's answer. Where the build cannot wait, the choice made above is stated. None of them was resolved by editing `logic.md`.

1. **A pipeline has no failed state.** [SC-29](./logic.md#while-a-run-is-in-progress) says a worktree run takes Failed when "its pipeline fails". `PipelineRunStatus` is `'running' | 'completed' | 'stopped'` (`workstream-pipeline-types.ts:114`); a stage that runs out of attempts waits on you and the run stays `running`. Chosen: Failed means could not start, stopped, or worktree removed. A stuck pipeline stays active and keeps its slot until someone acts on it.
2. **The worktree run launcher does not exist as one piece.** [Data flow](./logic.md#data-flow) says the launchers already exist. A one-off run attaches to an existing workspace and creates no worktree. Chosen: the engine creates the worktree first, then starts the one-off on it, as two reconciled effects.
3. **Pipelines have no revisions.** [SC-17](./logic.md#starting-work) and [SC-19](./logic.md#starting-work) show "bug-fix rev 7". Chosen: the engine numbers the definitions it has seen, per pipeline, in its own snapshot table. The number means "the 7th version this host's workflows have seen", and the Pipelines settings page will not show it.
4. **Bots do not run under `quirky serve`, and only a bot opens its own items.** [SC-27](./logic.md#starting-work) cannot work on a serve host. Chosen: `hand_to_bot` is a validation error there, and the host gains a way to open an item for a bot on the desktop.
5. **A todo cannot be removed.** [SC-26](./logic.md#starting-work) says the step is Failed "if the todo is removed". There is no remove operation for todos. Chosen: the rule is implemented and can only fire through the workstream being archived, until a remove exists.
6. **Does a skipped match use up the automatic run?** Chosen: yes. The skip is the workflow's automatic run in state `skipped`, so it never fires on its own for that issue later, which fits "you can start it by hand later" in [SC-8](./logic.md#choosing-the-workflow).
7. **Start work by hand while a run has not launched.** [Firing once and guardrails](./logic.md#firing-once-and-guardrails) says manual Start work counts as a claim, and [SC-9](./logic.md#choosing-the-workflow) covers a match arriving second. The reverse order is not specified. Chosen: Start work proceeds, and a claiming run that has not launched ends `dropped` with "you started work yourself". A run that has launched is left running.
8. **A person at a terminal is treated as an agent.** [SC-46](./logic.md#where-you-see-it) names "a person, script or agent" and [SC-42](./logic.md#editing-workflows) applies review to agents. The host cannot tell a person's shell from an agent's, so every CLI caller gets the review rule. A person enables a workflow from the CLI and then accepts it in the app.
9. **A valid edit made outside Quirky to an enabled workflow.** The logic spec covers only the invalid case. Chosen: it becomes a proposed revision, because its author cannot be shown to be a person.
10. **Deleting a workflow.** No scenario, verb or screen covers it. Chosen: v1 has no delete. A deleted file is offered Restore and the workflow keeps running; disable it to stop it.
11. **Does feeding a workstream count toward the host max?** [SC-24](./logic.md#starting-work) counts "start-work steps". Chosen: no. A todo can sit for weeks and is not work this host is running, and [SC-26](./logic.md#starting-work) already exempts it from the workflow cap.
12. **"Linked to the workstream"** in [SC-26](./logic.md#starting-work). The issue's linked work has no workstream kind, and adding one breaks older builds. Chosen: the link is the run's resource, shown on the banner and in the run view. The issue's own linked-work list gains nothing for a workstream or a bot item.
