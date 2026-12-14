import type { FlowNodeStatus } from '../../flow-canvas/FlowNodeBox'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type WorkflowRunDetail
} from '../../../../../shared/issues/workflows/workflow-run-types'

function stepStatus(step: WorkflowRunDetail['steps'][number]): FlowNodeStatus {
  if (step.state === 'failed' || step.output === 'failed') {
    return 'failed'
  }
  return step.state === 'done' ? 'done' : 'active'
}

/**
 * How each step of a run's pinned definition is drawn: visited steps by outcome, and, once the
 * run has ended, the steps it never reached as untaken.
 */
export function workflowRunNodeStatus(run: WorkflowRunDetail): Map<string, FlowNodeStatus> {
  const status = new Map<string, FlowNodeStatus>()
  for (const step of run.steps) {
    status.set(step.stepId, stepStatus(step))
  }
  if (!WORKFLOW_IN_FLIGHT_RUN_STATES.includes(run.state)) {
    for (const stepId of Object.keys(run.definition.steps)) {
      if (!status.has(stepId)) {
        status.set(stepId, 'untaken')
      }
    }
  }
  return status
}
