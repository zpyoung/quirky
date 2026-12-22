import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type WorkflowRunDetail,
  type WorkflowRunSummary,
  type WorkflowStepOutput,
  type WorkflowStepState
} from '../../workflows/workflow-run-types'
import { t } from './editor-text'

export type RunNodeStatus = 'done' | 'failed' | 'active' | 'untaken'

function stepStatus(step: WorkflowRunDetail['steps'][number]): RunNodeStatus {
  if (step.state === 'failed' || step.output === 'failed') {
    return 'failed'
  }
  return step.state === 'done' ? 'done' : 'active'
}

/**
 * How each step of a run's pinned definition is drawn: visited steps by outcome, and, once the
 * run has ended, the steps it never reached as untaken.
 */
export function workflowRunNodeStatus(run: WorkflowRunDetail): Map<string, RunNodeStatus> {
  const status = new Map<string, RunNodeStatus>()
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

/** The icon and words a node carries, so its status never rests on color alone. */
export function runStatusBadge(status: RunNodeStatus): { icon: string; label: string } {
  switch (status) {
    case 'done':
      return { icon: '✓', label: t('Done') }
    case 'failed':
      return { icon: '✕', label: t('Failed') }
    case 'active':
      return { icon: '●', label: t('In progress') }
    case 'untaken':
      return { icon: '–', label: t('Not taken') }
  }
}

/** One sentence per hold, so a held run lists every reason it waits. */
export function workflowHoldText(
  hold: WorkflowRunSummary['holds'][number],
  run: Pick<WorkflowRunSummary, 'guard'>
): string {
  switch (hold.reason) {
    case 'branch': {
      const branch = run.guard?.branch ?? hold.detail ?? ''
      return run.guard?.status === 'abandoned'
        ? t('The branch {branch} was closed without merging', { branch })
        : t('Waiting for branch {branch} to merge', { branch })
    }
    case 'chain-depth':
      return t('Filed by an automated run, so it waits for you')
    case 'paused':
      return t('Automation is paused')
    case 'workflow-paused':
      return t('This workflow paused itself after repeated failures')
  }
}

export function workflowStepOutputLabel(output: WorkflowStepOutput): string {
  switch (output) {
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
    case 'next':
      return t('Next')
  }
}

export function workflowStepStateLabel(state: WorkflowStepState): string {
  switch (state) {
    case 'review':
      return t('Waiting for review')
    case 'approval':
      return t('Waiting for approval')
    case 'queued':
      return t('Queued')
    case 'launching':
      return t('Starting')
    case 'reconciling':
      return t('Checking whether it started')
    case 'active':
      return t('Running')
    case 'waiting':
      return t('Waiting')
    case 'done':
      return t('Done')
    case 'failed':
      return t('Failed')
  }
}
