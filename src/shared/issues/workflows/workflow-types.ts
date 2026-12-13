import type { IssueKind, IssuePriority, IssueRelationKind, IssueStatus } from '../issue-types'

/** A step id, or `end` to finish the run. */
export type StepRef = string
export type Approval = 'ask' | 'auto'

export const WORKFLOW_END_STEP = 'end'
export const WORKFLOW_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const WORKFLOW_TEMPLATE_TOKEN_PATTERN =
  /\{\{\s*(issue\.(id|title|kind|priority)|run\.pr|step\.error|workflow\.name)\s*\}\}/
export const WORKFLOW_TIMEOUT_PATTERN = /^[1-9]\d*[dh]$/
export const WORKFLOW_DEFAULT_TIMEOUT = '7d'
export const WORKFLOW_DEFAULT_MAX_ACTIVE = 1
export const WORKFLOW_MAX_ACTIVE_LIMIT = 20
export const WORKFLOW_TIME_CONDITION_MAX_DAYS = 365
export const WORKFLOW_START_WORK_ACTIONS = [
  'worktree_run',
  'new_workstream',
  'feed_workstream',
  'hand_to_bot'
] as const
export type StartWorkAction = (typeof WORKFLOW_START_WORK_ACTIONS)[number]
export const WORKFLOW_WAIT_KINDS = ['pr_merged', 'branch_merged', 'approval', 'days'] as const
export type WorkflowWaitKind = (typeof WORKFLOW_WAIT_KINDS)[number]
export const WORKFLOW_NOTIFY_TARGETS = ['desktop', 'mobile'] as const
export type WorkflowNotifyTarget = (typeof WORKFLOW_NOTIFY_TARGETS)[number]

export type IssueCriteria = {
  kind?: IssueKind[]
  priority?: IssuePriority[]
  status?: IssueStatus[]
  labelsAny?: string[]
  labelsAll?: string[]
  labelsNone?: string[]
  /** `agent` covers actor kinds `agent` and `unknown-agent`. */
  filedBy?: ('human' | 'agent')[]
  /** Glob over `IssueLocation.path`. */
  location?: string
}

export type WorkflowTrigger = {
  /** The only value v1 accepts; the field is what later triggers extend. */
  type: 'issue'
  match: IssueCriteria
  /** 1..365 */
  untouchedDays?: number
  /** 1..365 */
  inStatusDays?: number
  acceptAutomationFiled: boolean
}

export type StartWorkStep =
  | {
      type: 'action'
      action: 'worktree_run'
      pipeline?: string
      repo?: string
      base?: string
      orchestrator?: string
      approval?: Approval
      done: StepRef
      failed?: StepRef
    }
  | {
      type: 'action'
      action: 'new_workstream'
      pipeline?: string
      repo?: string
      base?: string
      orchestrator?: string
      approval?: Approval
      done: StepRef
      failed?: StepRef
    }
  | {
      type: 'action'
      action: 'feed_workstream'
      workstream: string
      done: StepRef
      failed?: StepRef
    }
  | {
      type: 'action'
      action: 'hand_to_bot'
      bot: string
      approval?: Approval
      done: StepRef
      failed?: StepRef
    }

export type IssueActionSet = {
  status?: IssueStatus
  priority?: IssuePriority
  kind?: IssueKind
  addLabels?: string[]
  removeLabels?: string[]
}

export type IssueActionFile = {
  kind: IssueKind
  title: string
  description?: string
  priority?: IssuePriority
  labels?: string[]
}

export type WorkflowStep =
  | { type: 'condition'; when: IssueCriteria; yes: StepRef; no: StepRef }
  | StartWorkStep
  | {
      type: 'wait'
      for: WorkflowWaitKind
      days?: number
      /** `<n>d` or `<n>h`. */
      timeout: string
      met: StepRef
      notMet?: StepRef
    }
  | {
      type: 'issue_action'
      comment?: string
      set?: IssueActionSet
      file?: IssueActionFile
      /** Relates the issue to the one this step filed. */
      relate?: { relation: IssueRelationKind; to: 'filed' }
      next: StepRef
      failed?: StepRef
    }
  | { type: 'notify'; to: WorkflowNotifyTarget[]; text?: string; next: StepRef }

export type WorkflowDefinition = {
  /** Slug; equals the file name without `.yaml`. */
  id: string
  name: string
  /** False is "also runs". */
  claimsIssue: boolean
  approval: Approval
  /** 1..20 */
  maxActive: number
  trigger: WorkflowTrigger
  start: StepRef
  steps: Record<string, WorkflowStep>
}

export type WorkflowProblemCode =
  | 'invalid_id'
  | 'yaml_syntax'
  | 'yaml_not_mapping'
  | 'schema'
  | 'unknown_step'
  | 'unknown_action'
  | 'cycle'
  | 'no_path_to_end'
  | 'unreachable_step'
  | 'also_runs_starts_work'
  | 'pipeline_not_found'
  | 'pipeline_invalid'
  | 'pipeline_needs_git'
  | 'repo_required'
  | 'repo_not_found'
  | 'workstream_not_found'
  | 'bot_not_found'
  | 'bots_unavailable'
  | 'unknown_template_token'

/**
 * `field` is the dotted YAML path below the step (`wait.timeout`, `done`), or below the document
 * when `stepId` is absent (`trigger.match.kind`, `start`).
 */
export type WorkflowProblem = {
  code: WorkflowProblemCode
  message: string
  stepId?: string
  field?: string
  line?: number
  column?: number
}

/** Codes that leave no usable definition behind. */
export const WORKFLOW_STRUCTURAL_PROBLEM_CODES: readonly WorkflowProblemCode[] = [
  'invalid_id',
  'yaml_syntax',
  'yaml_not_mapping',
  'schema'
]

export function isValidWorkflowId(id: string): boolean {
  return WORKFLOW_ID_PATTERN.test(id)
}

export function isStartWorkStep(step: WorkflowStep): step is StartWorkStep {
  return step.type === 'action'
}

/** The step's outgoing references, keyed by the YAML field that holds each. */
export function workflowStepOutputs(step: WorkflowStep): { field: string; target: StepRef }[] {
  switch (step.type) {
    case 'condition':
      return [
        { field: 'yes', target: step.yes },
        { field: 'no', target: step.no }
      ]
    case 'action':
      return withOptional([{ field: 'done', target: step.done }], 'failed', step.failed)
    case 'wait':
      return withOptional([{ field: 'met', target: step.met }], 'not_met', step.notMet)
    case 'issue_action':
      return withOptional([{ field: 'next', target: step.next }], 'failed', step.failed)
    case 'notify':
      return [{ field: 'next', target: step.next }]
  }
}

function withOptional(
  outputs: { field: string; target: StepRef }[],
  field: string,
  target: StepRef | undefined
): { field: string; target: StepRef }[] {
  return target === undefined ? outputs : [...outputs, { field, target }]
}
