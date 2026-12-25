import { t } from './editor-text'
import {
  WORKFLOW_DEFAULT_TIMEOUT,
  WORKFLOW_END_STEP,
  WORKFLOW_START_WORK_ACTIONS,
  workflowStepOutputs,
  type IssueCriteria,
  type StartWorkAction,
  type StepRef,
  type WorkflowDefinition,
  type WorkflowStep
} from '../../workflows/workflow-types'

export const WORKFLOW_TRIGGER_ID = 'trigger'
/** The id a draft uses until its file declares one. */
export const NEW_WORKFLOW_ID = 'new-workflow'

export type WorkflowPaletteKind = 'condition' | StartWorkAction | 'wait' | 'issue_action' | 'notify'

export type WorkflowPaletteGroup = 'conditions' | 'startWork' | 'waits' | 'issueActions' | 'notify'

export const WORKFLOW_PALETTE: readonly {
  group: WorkflowPaletteGroup
  kind: WorkflowPaletteKind
}[] = [
  { group: 'conditions', kind: 'condition' },
  ...WORKFLOW_START_WORK_ACTIONS.map((kind) => ({ group: 'startWork' as const, kind })),
  { group: 'waits', kind: 'wait' },
  { group: 'issueActions', kind: 'issue_action' },
  { group: 'notify', kind: 'notify' }
]

export function isStartWorkKind(kind: string): boolean {
  return WORKFLOW_START_WORK_ACTIONS.some((action) => action === kind)
}

export function workflowPaletteGroupLabel(group: WorkflowPaletteGroup): string {
  switch (group) {
    case 'conditions':
      return t('Conditions')
    case 'startWork':
      return t('Start work')
    case 'waits':
      return t('Waits')
    case 'issueActions':
      return t('Issue actions')
    case 'notify':
      return t('Notify')
  }
}

/** The short name of a node kind: a palette item, a canvas node's top line and an inspector header. */
export function workflowKindLabel(kind: string): string {
  switch (kind) {
    case 'trigger':
      return t('Trigger')
    case 'condition':
      return t('Condition')
    case 'worktree_run':
      return t('Worktree run')
    case 'new_workstream':
      return t('New workstream')
    case 'feed_workstream':
      return t('Feed workstream')
    case 'hand_to_bot':
      return t('Hand to bot')
    case 'wait':
      return t('Wait')
    case 'issue_action':
      return t('Issue action')
    case 'notify':
      return t('Notify')
    case 'end':
      return t('End')
    default:
      return t('Unknown step')
  }
}

export function workflowOutputFieldLabel(field: string): string {
  switch (field) {
    case 'yes':
      return t('Yes')
    case 'no':
      return t('No')
    case 'done':
      return t('Done')
    case 'failed':
      return t('Failed')
    case 'met':
      return t('Met')
    case 'not_met':
      return t('Not met')
    case 'start':
      return t('Start')
    default:
      return t('Next')
  }
}

export function workflowCriteriaSummary(criteria: IssueCriteria): string {
  const parts = [
    criteria.kind?.join(', '),
    criteria.priority?.join(', '),
    criteria.status?.join(', '),
    criteria.labelsAny ? `+${criteria.labelsAny.join(', +')}` : undefined,
    criteria.labelsAll ? `+${criteria.labelsAll.join(' +')}` : undefined,
    criteria.labelsNone ? `-${criteria.labelsNone.join(' -')}` : undefined,
    criteria.filedBy?.join(', '),
    criteria.location
  ].filter((part): part is string => part !== undefined && part.length > 0)
  return parts.length > 0 ? parts.join(' · ') : t('Any issue')
}

function waitSummary(step: Extract<WorkflowStep, { type: 'wait' }>): string {
  switch (step.for) {
    case 'pr_merged':
      return t('PR merges')
    case 'branch_merged':
      return t('Branch merges')
    case 'approval':
      return t('Approval')
    case 'days':
      return t('{days} days', {
        days: step.days ?? 0
      })
  }
}

function issueActionSummary(step: Extract<WorkflowStep, { type: 'issue_action' }>): string {
  if (step.file) {
    return t('File {kind}', {
      kind: step.file.kind
    })
  }
  if (step.comment !== undefined) {
    return t('Comment')
  }
  return t('Set fields')
}

function actionSummary(step: Extract<WorkflowStep, { type: 'action' }>): string {
  switch (step.action) {
    case 'worktree_run':
      return step.pipeline ?? t('Default pipeline')
    case 'new_workstream':
      return step.repo ?? t("The project's only repo")
    case 'feed_workstream':
      return step.workstream
    case 'hand_to_bot':
      return step.bot
  }
}

/** The bold second line of a canvas node. */
export function workflowStepSummary(step: WorkflowStep): string {
  switch (step.type) {
    case 'condition':
      return workflowCriteriaSummary(step.when)
    case 'action':
      return actionSummary(step)
    case 'wait':
      return waitSummary(step)
    case 'issue_action':
      return issueActionSummary(step)
    case 'notify':
      return step.to
        .map((target) => (target === 'desktop' ? t('Desktop') : t('Mobile')))
        .join(' + ')
  }
}

/** The top line of a canvas node: the kind, with a wait's timeout beside it. */
export function workflowStepKindLine(step: WorkflowStep): string {
  const kind = step.type === 'action' ? step.action : step.type
  if (step.type === 'wait') {
    return t('Wait · {timeout}', {
      timeout: step.timeout
    })
  }
  return workflowKindLabel(kind)
}

const PALETTE_ID_BASE: Record<WorkflowPaletteKind, string> = {
  condition: 'condition',
  worktree_run: 'worktree-run',
  new_workstream: 'new-workstream',
  feed_workstream: 'feed-workstream',
  hand_to_bot: 'hand-to-bot',
  wait: 'wait',
  issue_action: 'issue-action',
  notify: 'notify'
}

export function uniqueStepId(base: string, steps: Record<string, WorkflowStep>): string {
  if (!Object.hasOwn(steps, base) && base !== WORKFLOW_END_STEP) {
    return base
  }
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!Object.hasOwn(steps, candidate)) {
      return candidate
    }
  }
}

/** A new step of `kind` whose main outputs lead to `next`; failure outputs stay unset so a failure ends the run. */
export function newWorkflowStep(kind: WorkflowPaletteKind, next: StepRef): WorkflowStep {
  switch (kind) {
    case 'condition':
      return { type: 'condition', when: {}, yes: next, no: next }
    case 'worktree_run':
    case 'new_workstream':
      return { type: 'action', action: kind, done: next }
    case 'feed_workstream':
      return { type: 'action', action: kind, workstream: '', done: next }
    case 'hand_to_bot':
      return { type: 'action', action: kind, bot: '', done: next }
    case 'wait':
      return { type: 'wait', for: 'pr_merged', timeout: WORKFLOW_DEFAULT_TIMEOUT, met: next }
    case 'issue_action':
      return { type: 'issue_action', comment: '{{workflow.name}}: {{issue.id}}', next }
    case 'notify':
      return { type: 'notify', to: ['desktop'], next }
  }
}

/** Points one output of a step (or the whole workflow's start) somewhere else; `undefined` clears an optional output. */
export function setStepOutput(
  step: WorkflowStep,
  field: string,
  target: StepRef | undefined
): WorkflowStep {
  switch (step.type) {
    case 'condition': {
      if (target === undefined) {
        return step
      }
      if (field === 'yes') {
        return { ...step, yes: target }
      }
      return field === 'no' ? { ...step, no: target } : step
    }
    case 'action': {
      if (field === 'done' && target !== undefined) {
        return { ...step, done: target }
      }
      if (field === 'failed') {
        const next = { ...step }
        if (target === undefined) {
          delete next.failed
        } else {
          next.failed = target
        }
        return next
      }
      return step
    }
    case 'wait': {
      if (field === 'met' && target !== undefined) {
        return { ...step, met: target }
      }
      if (field === 'not_met') {
        const next = { ...step }
        if (target === undefined) {
          delete next.notMet
        } else {
          next.notMet = target
        }
        return next
      }
      return step
    }
    case 'issue_action': {
      if (field === 'next' && target !== undefined) {
        return { ...step, next: target }
      }
      if (field === 'failed') {
        const next = { ...step }
        if (target === undefined) {
          delete next.failed
        } else {
          next.failed = target
        }
        return next
      }
      return step
    }
    case 'notify':
      return field === 'next' && target !== undefined ? { ...step, next: target } : step
  }
}

export type WorkflowEdgeRef = { from: string; output: string }

const TRIGGER_OUTPUT = 'start'

/** A step may be named `trigger`, so only the trigger's own `start` output counts as the trigger's edge. */
function isTriggerEdge(edge: WorkflowEdgeRef): boolean {
  return edge.from === WORKFLOW_TRIGGER_ID && edge.output === TRIGGER_OUTPUT
}

function retargetEdge(
  definition: WorkflowDefinition,
  edge: WorkflowEdgeRef,
  target: StepRef
): WorkflowDefinition {
  if (isTriggerEdge(edge)) {
    return { ...definition, start: target }
  }
  const step = definition.steps[edge.from]
  return step
    ? {
        ...definition,
        steps: { ...definition.steps, [edge.from]: setStepOutput(step, edge.output, target) }
      }
    : definition
}

function edgeTarget(definition: WorkflowDefinition, edge: WorkflowEdgeRef): StepRef {
  if (isTriggerEdge(edge)) {
    return definition.start
  }
  const step = definition.steps[edge.from]
  return (
    (step
      ? workflowStepOutputs(step).find(({ field }) => field === edge.output)?.target
      : undefined) ?? WORKFLOW_END_STEP
  )
}

/** Splices a new step into an edge: the edge now leads to the new step, which leads where the edge led. */
export function insertStepOnEdge(
  definition: WorkflowDefinition,
  edge: WorkflowEdgeRef,
  kind: WorkflowPaletteKind
): { definition: WorkflowDefinition; stepId: string } {
  const stepId = uniqueStepId(PALETTE_ID_BASE[kind], definition.steps)
  const withStep: WorkflowDefinition = {
    ...definition,
    steps: { ...definition.steps, [stepId]: newWorkflowStep(kind, edgeTarget(definition, edge)) }
  }
  return { definition: retargetEdge(withStep, edge, stepId), stepId }
}

/** The edge a toolbar insert uses: the selected step's first output, or the trigger's start. */
export function primaryEdgeOf(
  definition: WorkflowDefinition,
  selectedId: string | null
): WorkflowEdgeRef {
  const step = selectedId ? definition.steps[selectedId] : undefined
  const first = step ? workflowStepOutputs(step)[0] : undefined
  return step && first
    ? { from: selectedId ?? WORKFLOW_TRIGGER_ID, output: first.field }
    : { from: WORKFLOW_TRIGGER_ID, output: TRIGGER_OUTPUT }
}

function retargetReferences(
  definition: WorkflowDefinition,
  from: StepRef,
  to: StepRef
): WorkflowDefinition {
  const steps = Object.fromEntries(
    Object.entries(definition.steps).map(([stepId, step]) => [
      stepId,
      workflowStepOutputs(step).reduce<WorkflowStep>(
        (current, output) =>
          output.target === from ? setStepOutput(current, output.field, to) : current,
        step
      )
    ])
  )
  return { ...definition, start: definition.start === from ? to : definition.start, steps }
}

export function renameStep(
  definition: WorkflowDefinition,
  from: string,
  to: string
): WorkflowDefinition {
  if (
    from === to ||
    to === WORKFLOW_END_STEP ||
    !Object.hasOwn(definition.steps, from) ||
    Object.hasOwn(definition.steps, to)
  ) {
    return definition
  }
  const retargeted = retargetReferences(definition, from, to)
  const steps = Object.fromEntries(
    Object.entries(retargeted.steps).map(([stepId, step]) => [stepId === from ? to : stepId, step])
  )
  return { ...retargeted, steps }
}

/** Removes a step and sends everything that led to it to where its main output led. */
export function removeStep(definition: WorkflowDefinition, stepId: string): WorkflowDefinition {
  const step = definition.steps[stepId]
  if (!step) {
    return definition
  }
  const successor = workflowStepOutputs(step)[0]?.target ?? WORKFLOW_END_STEP
  const retargeted = retargetReferences(
    definition,
    stepId,
    successor === stepId ? WORKFLOW_END_STEP : successor
  )
  const steps = { ...retargeted.steps }
  delete steps[stepId]
  return { ...retargeted, steps }
}

/** Swaps a step with its neighbour; the file's step order is also the canvas row order. */
export function moveStep(
  definition: WorkflowDefinition,
  stepId: string,
  delta: -1 | 1
): WorkflowDefinition {
  const entries = Object.entries(definition.steps)
  const from = entries.findIndex(([id]) => id === stepId)
  const to = from + delta
  const moved = entries[from]
  const other = entries[to]
  if (!moved || !other) {
    return definition
  }
  entries[from] = other
  entries[to] = moved
  return { ...definition, steps: Object.fromEntries(entries) }
}
