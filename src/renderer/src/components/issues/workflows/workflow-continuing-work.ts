import type {
  ContinuingWork,
  StepResource,
  WorkflowRunSummary
} from '../../../../../shared/issues/workflows/workflow-run-types'

/**
 * The work a cancel would leave running, read from the step that holds a slot. Only a run that has
 * launched keeps work going; every other state cancels cleanly.
 */
export function continuingWorkOfRun(
  run: Pick<WorkflowRunSummary, 'state' | 'resource'>
): ContinuingWork[] {
  if ((run.state !== 'launching' && run.state !== 'active') || !run.resource) {
    return []
  }
  return [continuingWorkOfResource(run.resource)]
}

function continuingWorkOfResource(resource: StepResource): ContinuingWork {
  switch (resource.kind) {
    case 'one-off':
      return { label: resource.label, stop: { kind: 'one-off', id: resource.workstreamId } }
    case 'workstream':
      return { label: resource.label, stop: { kind: 'workstream', id: resource.workstreamId } }
    case 'todo':
      return { label: resource.label, stop: { kind: 'todo', id: resource.workstreamId } }
    case 'bot-item':
      return { label: resource.label, stop: { kind: 'bot-item', id: resource.botId } }
  }
}
