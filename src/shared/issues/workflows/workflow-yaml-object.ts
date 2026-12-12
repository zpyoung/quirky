import type {
  IssueActionSet,
  IssueCriteria,
  WorkflowDefinition,
  WorkflowStep
} from './workflow-types'

function criteriaToYaml(criteria: IssueCriteria): Record<string, unknown> {
  return {
    ...(criteria.kind !== undefined ? { kind: criteria.kind } : {}),
    ...(criteria.priority !== undefined ? { priority: criteria.priority } : {}),
    ...(criteria.status !== undefined ? { status: criteria.status } : {}),
    ...(criteria.labelsAny !== undefined ? { labels_any: criteria.labelsAny } : {}),
    ...(criteria.labelsAll !== undefined ? { labels_all: criteria.labelsAll } : {}),
    ...(criteria.labelsNone !== undefined ? { labels_none: criteria.labelsNone } : {}),
    ...(criteria.filedBy !== undefined ? { filed_by: criteria.filedBy } : {}),
    ...(criteria.location !== undefined ? { location: criteria.location } : {})
  }
}

function stepToYaml(step: WorkflowStep): Record<string, unknown> {
  switch (step.type) {
    case 'condition':
      return { condition: criteriaToYaml(step.when), yes: step.yes, no: step.no }
    case 'action':
      return actionToYaml(step)
    case 'wait':
      return {
        wait: {
          for: step.for,
          ...(step.days !== undefined ? { days: step.days } : {}),
          timeout: step.timeout
        },
        met: step.met,
        ...(step.notMet !== undefined ? { not_met: step.notMet } : {})
      }
    case 'issue_action':
      return {
        issue_action: {
          ...(step.comment !== undefined ? { comment: step.comment } : {}),
          ...(step.set !== undefined ? { set: setToYaml(step.set) } : {}),
          ...(step.file !== undefined ? { file: step.file } : {}),
          ...(step.relate !== undefined ? { relate: step.relate } : {})
        },
        next: step.next,
        ...(step.failed !== undefined ? { failed: step.failed } : {})
      }
    case 'notify':
      return {
        notify: { to: step.to, ...(step.text !== undefined ? { text: step.text } : {}) },
        next: step.next
      }
  }
}

function setToYaml(set: IssueActionSet): Record<string, unknown> {
  return {
    ...(set.status !== undefined ? { status: set.status } : {}),
    ...(set.priority !== undefined ? { priority: set.priority } : {}),
    ...(set.kind !== undefined ? { kind: set.kind } : {}),
    ...(set.addLabels !== undefined ? { add_labels: set.addLabels } : {}),
    ...(set.removeLabels !== undefined ? { remove_labels: set.removeLabels } : {})
  }
}

function actionToYaml(step: Extract<WorkflowStep, { type: 'action' }>): Record<string, unknown> {
  const failed = step.failed !== undefined ? { failed: step.failed } : {}
  switch (step.action) {
    case 'feed_workstream':
      return { action: step.action, workstream: step.workstream, done: step.done, ...failed }
    case 'hand_to_bot':
      return {
        action: step.action,
        bot: step.bot,
        ...(step.approval !== undefined ? { approval: step.approval } : {}),
        done: step.done,
        ...failed
      }
    case 'worktree_run':
    case 'new_workstream':
      return {
        action: step.action,
        ...(step.pipeline !== undefined ? { pipeline: step.pipeline } : {}),
        ...(step.repo !== undefined ? { repo: step.repo } : {}),
        ...(step.base !== undefined ? { base: step.base } : {}),
        ...(step.orchestrator !== undefined ? { orchestrator: step.orchestrator } : {}),
        ...(step.approval !== undefined ? { approval: step.approval } : {}),
        done: step.done,
        ...failed
      }
  }
}

/** The definition as the plain object the YAML file holds, in the file's key order. */
export function workflowToYamlObject(definition: WorkflowDefinition): Record<string, unknown> {
  const { trigger } = definition
  return {
    id: definition.id,
    name: definition.name,
    claims_issue: definition.claimsIssue,
    approval: definition.approval,
    max_active: definition.maxActive,
    trigger: {
      type: trigger.type,
      match: criteriaToYaml(trigger.match),
      ...(trigger.untouchedDays !== undefined ? { untouched_days: trigger.untouchedDays } : {}),
      ...(trigger.inStatusDays !== undefined ? { in_status_days: trigger.inStatusDays } : {}),
      accept_automation_filed: trigger.acceptAutomationFiled
    },
    start: definition.start,
    steps: Object.fromEntries(
      Object.entries(definition.steps).map(([stepId, step]) => [stepId, stepToYaml(step)])
    )
  }
}
