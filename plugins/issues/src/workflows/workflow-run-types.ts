import type { WorkspaceKey } from '../projects'
import type { IssueActor, IssueKind, IssuePriority, IssueStatus } from '../issue-types'
import type { WorkflowDefinition, WorkflowProblem } from './workflow-types'

export const WORKFLOW_RUN_STATES = [
  'review',
  'held',
  'advancing',
  'pending',
  'queued',
  'launching',
  'active',
  'waiting',
  'done',
  'failed',
  'not_met',
  'dropped',
  'dismissed',
  'canceled'
] as const
/** `held` has rows in workflow_run_holds, `advancing` is between steps, `pending` has an open offer. */
export type WorkflowRunState = (typeof WORKFLOW_RUN_STATES)[number]

/** The states that count for claim exclusivity; they match the `workflow_runs_one_claim` index. */
export const WORKFLOW_IN_FLIGHT_RUN_STATES: readonly WorkflowRunState[] = [
  'held',
  'advancing',
  'pending',
  'queued',
  'launching',
  'active',
  'waiting'
]

export type WorkflowHoldReason = 'branch' | 'paused' | 'workflow-paused' | 'chain-depth'

export type WorkflowStepState =
  | 'review'
  | 'approval'
  | 'queued'
  | 'launching'
  | 'reconciling'
  | 'active'
  | 'waiting'
  | 'done'
  | 'failed'

export type WorkflowStepOutput = 'next' | 'yes' | 'no' | 'done' | 'failed' | 'met' | 'not_met'

export type WorkflowStepKind =
  | 'condition'
  | 'worktree_run'
  | 'new_workstream'
  | 'feed_workstream'
  | 'hand_to_bot'
  | 'wait'
  | 'issue_action'
  | 'notify'

export type WorkflowNeedsAttention = 'stuck-pipeline' | 'launch-uncertain'

/** Where a piece of launched work came from. `depth` is the depth of issues this work files. */
export type WorkflowLineage = { runId: string; stepId: string; depth: number }

/** Passed to a launcher so what it creates carries the step's identity. */
export type WorkflowOrigin = {
  /** `<runId>/<stepId>`; the same on every retry. */
  stepKey: string
  attempt: number
  lineage: WorkflowLineage
}

export type PinnedPlan = {
  action: 'worktree_run' | 'new_workstream' | 'feed_workstream' | 'hand_to_bot'
  pipelineId: string | null
  /** `workflow_pipeline_snapshots.rev` */
  pipelineRev: number | null
  pipelineHash: string | null
  pipelineName: string | null
  repoId: string | null
  baseRef: string | null
  /** Set for a folder project: the folder itself. */
  workspaceKey: WorkspaceKey | null
  orchestratorAgent: string | null
  orchestratorModel: string | null
  /** `feed_workstream` target */
  workstreamId: string | null
  botId: string | null
  /** For example 'Worktree run · bug-fix · quirky/main · Claude Opus orchestrator'. */
  summary: string
  /** sha256 over every field above except `summary`. */
  hash: string
}

export type WorkflowOffer = {
  id: string
  kind: 'start-work' | 'wait'
  workflowRev: number
  /** Null for kind `wait`. */
  plan: PinnedPlan | null
  status: 'review' | 'open' | 'approved' | 'dismissed' | 'superseded' | 'ended'
  createdAt: number
  /** The offer this one superseded. */
  replaces: string | null
}

export type StepResource =
  | {
      kind: 'one-off'
      workstreamId: string
      worktreeId: string | null
      workspaceKey: WorkspaceKey
      label: string
    }
  | { kind: 'workstream'; workstreamId: string; label: string }
  | { kind: 'todo'; workstreamId: string; todoId: string; label: string }
  | { kind: 'bot-item'; botId: string; itemId: string; label: string }

export type WorkflowEventKind =
  | 'matched'
  | 'skipped'
  | 'not-applicable'
  | 'held'
  | 'released'
  | 'approval-requested'
  | 'offer-superseded'
  | 'approved'
  | 'dismissed'
  | 'queued'
  | 'launched'
  | 'reconciling'
  | 'needs-attention'
  | 'step-done'
  | 'step-failed'
  | 'wait-met'
  | 'wait-not-met'
  | 'wait-overridden'
  | 'dropped'
  | 'retried'
  | 'canceled'
  | 'run-done'
  | 'run-failed'
  | 'workflow-paused'
  | 'workflow-archived'
  | 'workflow-restored'
  | 'revision-proposed'
  | 'revision-accepted'
  | 'revision-rejected'

/** One row of `workflow_events`: the audit trail behind activity, Timeline and Recent. */
export type WorkflowEvent = {
  id: number
  projectKey: string
  /** Null for workflow-level events. */
  issueUid: string | null
  issueId: string | null
  runId: string | null
  workflowUid: string | null
  stepId: string | null
  at: number
  kind: WorkflowEventKind
  actor: IssueActor
  /** The sentence shown in activity, Timeline and Recent. */
  summary: string
  data: Record<string, unknown> | null
}

/** What the trigger matcher reads; the store captures it before and after every issue write. */
export type IssueMatchFacts = {
  uid: string
  projectKey: string
  kind: IssueKind
  priority: IssuePriority
  status: IssueStatus
  /** Lowercased names. */
  labels: string[]
  filedBy: 'human' | 'agent'
  locationPath: string | null
  lastExternalTouchAt: number
  statusChangedAt: number
  automationDepth: number
  workedByKind: IssueActor['kind'] | null
}

export type WorkflowHostSettings = {
  paused: boolean
  hostMaxActive: number
  activeOnHost: number
  heldByPause: number
}

export type WorkflowFileState = 'ok' | 'invalid' | 'missing'

export type WorkflowSummary = {
  uid: string
  slug: string
  name: string
  position: number
  enabled: boolean
  archivedAt: number | null
  pausedReason: 'failures' | null
  claimsIssue: boolean
  approval: 'ask' | 'auto'
  maxActive: number
  active: number
  liveRev: number | null
  proposedRev: number | null
  fileState: WorkflowFileState
  matchesToday: number
  triggerSummary: string
}

export type WorkflowRevisionStatus = 'live' | 'superseded' | 'proposed' | 'rejected'

export type WorkflowDetail = WorkflowSummary & {
  /** Every stored revision in rev order; an older host leaves it out. */
  revisions?: { rev: number; status: WorkflowRevisionStatus }[]
  yaml: string
  definition: WorkflowDefinition
  problems: WorkflowProblem[]
  proposed: {
    rev: number
    yaml: string
    contentHash: string
    author: IssueActor
    proposesEnable: boolean
    createdAt: number
  } | null
}

export type SaveWorkflowResult =
  | { status: 'saved'; workflow: WorkflowDetail }
  | { status: 'proposed'; workflow: WorkflowDetail; proposedRev: number }

export type WorkflowRunSummary = {
  id: string
  workflowUid: string
  workflowName: string
  workflowRev: number
  issueId: string
  issueTitle: string
  origin: 'automatic' | 'manual'
  claiming: boolean
  state: WorkflowRunState
  holds: { reason: WorkflowHoldReason; detail: string | null }[]
  stateReason: string | null
  cursorStepId: string | null
  stepIndex: number
  stepCount: number
  queuePosition: number | null
  offer: WorkflowOffer | null
  needsAttention: WorkflowNeedsAttention | null
  failure: { stepId: string; reason: string } | null
  resource: StepResource | null
  guard: { branch: string; status: string } | null
  createdAt: number
  updatedAt: number
}

export type WorkflowStepView = {
  stepId: string
  kind: WorkflowStepKind
  state: WorkflowStepState
  output: WorkflowStepOutput | null
  outputReason: string | null
  needsAttention: WorkflowNeedsAttention | null
  plan: PinnedPlan | null
  resource: StepResource | null
  result: { prUrl?: string; filedIssueId?: string; error?: string } | null
  waitUntil: number | null
  attempts: {
    attempt: number
    startedAt: number
    endedAt: number | null
    outcome: string | null
    reason: string | null
  }[]
}

export type WorkflowRunDetail = WorkflowRunSummary & {
  definition: WorkflowDefinition
  steps: WorkflowStepView[]
  events: WorkflowEvent[]
}

/** The first start-work step an issue would reach, and the plan a manual run would pin. */
export type WorkflowRunPreview = {
  issueId: string
  title: string
  priority: IssuePriority
  matchesNow: boolean
  startable: boolean
  blockedBy: string | null
  heldBy: 'branch' | null
  branch: string | null
  stepId: string | null
  plan: PinnedPlan | null
}

export type CapSummary = {
  workflowActive: number
  workflowMax: number
  hostActive: number
  hostMax: number
}

export type WorkflowDryRun = {
  winner: { slug: string; position: number; matching: number } | null
  alsoRuns: string[]
  skip: string | null
  guard: string
  path: { stepId: string; output: string; explanation: string }[]
  approval: { mode: 'ask' | 'auto'; summary: string } | null
  cap: string
  hold: string | null
}

/** Work a canceled run left running, with the way to stop it. */
export type ContinuingWork = {
  label: string
  stop: { kind: 'one-off' | 'workstream' | 'bot-item' | 'todo'; id: string }
}
