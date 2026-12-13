import type { z } from 'zod'
import {
  WORKFLOW_DEFAULT_MAX_ACTIVE,
  WORKFLOW_DEFAULT_TIMEOUT,
  WORKFLOW_END_STEP,
  WORKFLOW_ID_PATTERN,
  WORKFLOW_START_WORK_ACTIONS,
  type IssueActionFile,
  type IssueActionSet,
  type IssueCriteria,
  type StartWorkAction,
  type WorkflowDefinition,
  type WorkflowStep,
  type WorkflowTrigger
} from './workflow-types'
import {
  conditionSchema,
  feedWorkstreamSchema,
  handToBotSchema,
  isPlainRecord,
  issueActionSchema,
  newWorkstreamSchema,
  notifySchema,
  reportZodIssues,
  rootSchema,
  waitSchema,
  worktreeRunSchema,
  type criteriaSchema,
  type ProblemReporter,
  type YamlPath
} from './workflow-yaml-schema'

const MAX_ACTION_SUGGESTION_DISTANCE = 2
const HOURS_PER_DAY = 24
const STEP_KIND_KEYS = ['condition', 'action', 'wait', 'issue_action', 'notify'] as const

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row]
    for (let column = 1; column <= b.length; column += 1) {
      const substitution = previous[column - 1] + (a[row - 1] === b[column - 1] ? 0 : 1)
      current.push(Math.min(previous[column] + 1, current[column - 1] + 1, substitution))
    }
    previous = current
  }
  return previous[b.length]
}

function suggestAction(value: string): StartWorkAction | null {
  let best: StartWorkAction | null = null
  let bestDistance = MAX_ACTION_SUGGESTION_DISTANCE + 1
  for (const action of WORKFLOW_START_WORK_ACTIONS) {
    const distance = editDistance(value, action)
    if (distance < bestDistance) {
      best = action
      bestDistance = distance
    }
  }
  return best
}

function criteriaFromYaml(raw: z.infer<typeof criteriaSchema>): IssueCriteria {
  return {
    ...(raw.kind !== undefined ? { kind: raw.kind } : {}),
    ...(raw.priority !== undefined ? { priority: raw.priority } : {}),
    ...(raw.status !== undefined ? { status: raw.status } : {}),
    ...(raw.labels_any !== undefined ? { labelsAny: raw.labels_any } : {}),
    ...(raw.labels_all !== undefined ? { labelsAll: raw.labels_all } : {}),
    ...(raw.labels_none !== undefined ? { labelsNone: raw.labels_none } : {}),
    ...(raw.filed_by !== undefined ? { filedBy: raw.filed_by } : {}),
    ...(raw.location !== undefined ? { location: raw.location } : {})
  }
}

function launchFieldsFromYaml(raw: Omit<z.infer<typeof worktreeRunSchema>, 'action'>) {
  return {
    ...(raw.pipeline !== undefined ? { pipeline: raw.pipeline } : {}),
    ...(raw.repo !== undefined ? { repo: raw.repo } : {}),
    ...(raw.base !== undefined ? { base: raw.base } : {}),
    ...(raw.orchestrator !== undefined ? { orchestrator: raw.orchestrator } : {}),
    ...(raw.approval !== undefined ? { approval: raw.approval } : {}),
    done: raw.done,
    ...(raw.failed !== undefined ? { failed: raw.failed } : {})
  }
}

function readCondition(raw: unknown, path: YamlPath, report: ProblemReporter): WorkflowStep | null {
  const parsed = conditionSchema.safeParse(raw)
  if (!parsed.success) {
    reportZodIssues(parsed.error, path, report)
    return null
  }
  return {
    type: 'condition',
    when: criteriaFromYaml(parsed.data.condition),
    yes: parsed.data.yes,
    no: parsed.data.no
  }
}

function readAction(
  raw: Record<string, unknown>,
  path: YamlPath,
  report: ProblemReporter
): WorkflowStep | null {
  const action = raw.action
  const actionPath = [...path, 'action']
  if (typeof action !== 'string') {
    report('schema', 'action must be text', actionPath)
    return null
  }
  switch (action) {
    case 'worktree_run': {
      const parsed = worktreeRunSchema.safeParse(raw)
      if (!parsed.success) {
        reportZodIssues(parsed.error, path, report)
        return null
      }
      return { type: 'action', action: 'worktree_run', ...launchFieldsFromYaml(parsed.data) }
    }
    case 'new_workstream': {
      const parsed = newWorkstreamSchema.safeParse(raw)
      if (!parsed.success) {
        reportZodIssues(parsed.error, path, report)
        return null
      }
      return { type: 'action', action: 'new_workstream', ...launchFieldsFromYaml(parsed.data) }
    }
    case 'feed_workstream': {
      const parsed = feedWorkstreamSchema.safeParse(raw)
      if (!parsed.success) {
        reportZodIssues(parsed.error, path, report)
        return null
      }
      return {
        type: 'action',
        action: 'feed_workstream',
        workstream: parsed.data.workstream,
        done: parsed.data.done,
        ...(parsed.data.failed !== undefined ? { failed: parsed.data.failed } : {})
      }
    }
    case 'hand_to_bot': {
      const parsed = handToBotSchema.safeParse(raw)
      if (!parsed.success) {
        reportZodIssues(parsed.error, path, report)
        return null
      }
      return {
        type: 'action',
        action: 'hand_to_bot',
        bot: parsed.data.bot,
        ...(parsed.data.approval !== undefined ? { approval: parsed.data.approval } : {}),
        done: parsed.data.done,
        ...(parsed.data.failed !== undefined ? { failed: parsed.data.failed } : {})
      }
    }
    default: {
      const suggestion = suggestAction(action)
      report(
        'unknown_action',
        suggestion
          ? `Unknown action "${action}"; did you mean "${suggestion}"?`
          : `Unknown action "${action}"`,
        actionPath
      )
      return null
    }
  }
}

function timeoutHours(timeout: string): number {
  const amount = Number.parseInt(timeout, 10)
  return timeout.endsWith('d') ? amount * HOURS_PER_DAY : amount
}

function readWait(raw: unknown, path: YamlPath, report: ProblemReporter): WorkflowStep | null {
  const parsed = waitSchema.safeParse(raw)
  if (!parsed.success) {
    reportZodIssues(parsed.error, path, report)
    return null
  }
  const { wait } = parsed.data
  if (wait.for === 'days' && wait.days === undefined) {
    report('schema', 'days is required when waiting for days', [...path, 'wait'])
    return null
  }
  if (wait.for !== 'days' && wait.days !== undefined) {
    report('schema', 'days only applies when waiting for days', [...path, 'wait', 'days'])
    return null
  }
  const timeout = wait.timeout ?? WORKFLOW_DEFAULT_TIMEOUT
  if (wait.days !== undefined && timeoutHours(timeout) < wait.days * HOURS_PER_DAY) {
    report(
      'schema',
      `timeout ${timeout} ends before the ${wait.days} days being waited, so the wait could never be met`,
      [...path, 'wait', 'timeout']
    )
    return null
  }
  return {
    type: 'wait',
    for: wait.for,
    ...(wait.days !== undefined ? { days: wait.days } : {}),
    timeout,
    met: parsed.data.met,
    ...(parsed.data.not_met !== undefined ? { notMet: parsed.data.not_met } : {})
  }
}

function readIssueAction(
  raw: unknown,
  path: YamlPath,
  report: ProblemReporter
): WorkflowStep | null {
  const parsed = issueActionSchema.safeParse(raw)
  if (!parsed.success) {
    reportZodIssues(parsed.error, path, report)
    return null
  }
  const body = parsed.data.issue_action
  const actionPath = [...path, 'issue_action']
  if (
    body.comment === undefined &&
    body.set === undefined &&
    body.file === undefined &&
    body.relate === undefined
  ) {
    report('schema', 'issue_action needs at least one of comment, set, file or relate', actionPath)
    return null
  }
  if (body.relate !== undefined && body.file === undefined) {
    report('schema', 'relate needs a file in the same step', [...actionPath, 'relate'])
    return null
  }
  const set: IssueActionSet | undefined = body.set && {
    ...(body.set.status !== undefined ? { status: body.set.status } : {}),
    ...(body.set.priority !== undefined ? { priority: body.set.priority } : {}),
    ...(body.set.kind !== undefined ? { kind: body.set.kind } : {}),
    ...(body.set.add_labels !== undefined ? { addLabels: body.set.add_labels } : {}),
    ...(body.set.remove_labels !== undefined ? { removeLabels: body.set.remove_labels } : {})
  }
  const file: IssueActionFile | undefined = body.file && {
    kind: body.file.kind,
    title: body.file.title,
    ...(body.file.description !== undefined ? { description: body.file.description } : {}),
    ...(body.file.priority !== undefined ? { priority: body.file.priority } : {}),
    ...(body.file.labels !== undefined ? { labels: body.file.labels } : {})
  }
  return {
    type: 'issue_action',
    ...(body.comment !== undefined ? { comment: body.comment } : {}),
    ...(set !== undefined ? { set } : {}),
    ...(file !== undefined ? { file } : {}),
    ...(body.relate !== undefined ? { relate: body.relate } : {}),
    next: parsed.data.next,
    ...(parsed.data.failed !== undefined ? { failed: parsed.data.failed } : {})
  }
}

function readNotify(raw: unknown, path: YamlPath, report: ProblemReporter): WorkflowStep | null {
  const parsed = notifySchema.safeParse(raw)
  if (!parsed.success) {
    reportZodIssues(parsed.error, path, report)
    return null
  }
  const { notify } = parsed.data
  return {
    type: 'notify',
    to: notify.to,
    ...(notify.text !== undefined ? { text: notify.text } : {}),
    next: parsed.data.next
  }
}

function readStep(raw: unknown, path: YamlPath, report: ProblemReporter): WorkflowStep | null {
  if (!isPlainRecord(raw)) {
    report('schema', 'A step must be a mapping', path)
    return null
  }
  const kinds = STEP_KIND_KEYS.filter((key) => Object.hasOwn(raw, key))
  if (kinds.length !== 1) {
    report(
      'schema',
      kinds.length === 0
        ? 'A step needs one of condition, action, wait, issue_action or notify'
        : `A step has exactly one of condition, action, wait, issue_action or notify, found ${kinds.join(', ')}`,
      path
    )
    return null
  }
  switch (kinds[0]) {
    case 'condition':
      return readCondition(raw, path, report)
    case 'action':
      return readAction(raw, path, report)
    case 'wait':
      return readWait(raw, path, report)
    case 'issue_action':
      return readIssueAction(raw, path, report)
    case 'notify':
      return readNotify(raw, path, report)
  }
}

/**
 * Turns the parsed YAML mapping into a definition, reporting each problem with the path of the
 * node it belongs to. Returns null when any problem was reported.
 */
export function readWorkflowDefinition(
  id: string,
  raw: Record<string, unknown>,
  report: ProblemReporter
): WorkflowDefinition | null {
  const reported: string[] = []
  const track: ProblemReporter = (code, message, path) => {
    reported.push(message)
    report(code, message, path)
  }

  const root = rootSchema.safeParse(raw)
  if (!root.success) {
    reportZodIssues(root.error, [], track)
  }
  if (raw.id !== undefined && typeof raw.id === 'string' && raw.id !== id) {
    track('schema', `id "${raw.id}" does not match the file name "${id}"`, ['id'])
  }

  const steps: Record<string, WorkflowStep> = {}
  if (isPlainRecord(raw.steps)) {
    const entries = Object.entries(raw.steps)
    if (entries.length === 0) {
      track('schema', 'A workflow needs at least one step', ['steps'])
    }
    for (const [stepId, rawStep] of entries) {
      const path: YamlPath = ['steps', stepId]
      if (!WORKFLOW_ID_PATTERN.test(stepId) || stepId === WORKFLOW_END_STEP) {
        track(
          'schema',
          stepId === WORKFLOW_END_STEP
            ? '"end" is reserved for finishing a run'
            : `Step id "${stepId}" must match ${WORKFLOW_ID_PATTERN.source}`,
          path
        )
      }
      const step = readStep(rawStep, path, track)
      if (step) {
        steps[stepId] = step
      }
    }
  }

  if (reported.length > 0 || !root.success) {
    return null
  }
  const trigger: WorkflowTrigger = {
    type: 'issue',
    match: root.data.trigger.match ? criteriaFromYaml(root.data.trigger.match) : {},
    ...(root.data.trigger.untouched_days !== undefined
      ? { untouchedDays: root.data.trigger.untouched_days }
      : {}),
    ...(root.data.trigger.in_status_days !== undefined
      ? { inStatusDays: root.data.trigger.in_status_days }
      : {}),
    acceptAutomationFiled: root.data.trigger.accept_automation_filed ?? false
  }
  return {
    id,
    name: root.data.name,
    claimsIssue: root.data.claims_issue ?? true,
    approval: root.data.approval ?? 'ask',
    maxActive: root.data.max_active ?? WORKFLOW_DEFAULT_MAX_ACTIVE,
    trigger,
    start: root.data.start,
    steps
  }
}
