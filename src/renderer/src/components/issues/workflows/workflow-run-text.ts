import { translate } from '@/i18n/i18n'
import type {
  WorkflowRunSummary,
  WorkflowStepOutput
} from '../../../../../shared/issues/workflows/workflow-run-types'

export const WORKFLOW_BADGE_WARNING_CLASS =
  'border-status-warning-border bg-status-warning-background text-status-warning-foreground'

/** One sentence per hold, so a held run lists every reason it waits. */
export function workflowHoldText(
  hold: WorkflowRunSummary['holds'][number],
  run: Pick<WorkflowRunSummary, 'guard'>
): string {
  switch (hold.reason) {
    case 'branch': {
      const branch = run.guard?.branch ?? hold.detail ?? ''
      return run.guard?.status === 'abandoned'
        ? translate(
            'issues.workflows.hold.branchAbandoned',
            'The branch {{branch}} was closed without merging',
            { branch }
          )
        : translate('issues.workflows.hold.branch', 'Waiting for branch {{branch}} to merge', {
            branch
          })
    }
    case 'chain-depth':
      return translate(
        'issues.workflows.hold.chainDepth',
        'Filed by an automated run, so it waits for you'
      )
    case 'paused':
      return translate('issues.workflows.hold.paused', 'Automation is paused')
    case 'workflow-paused':
      return translate(
        'issues.workflows.hold.workflowPaused',
        'This workflow paused itself after repeated failures'
      )
  }
}

/** The label for the output a step took. */
export function workflowStepOutputLabel(output: WorkflowStepOutput): string {
  switch (output) {
    case 'yes':
      return translate('issues.workflows.output.yes', 'Yes')
    case 'no':
      return translate('issues.workflows.output.no', 'No')
    case 'done':
      return translate('issues.workflows.output.done', 'Done')
    case 'failed':
      return translate('issues.workflows.output.failed', 'Failed')
    case 'met':
      return translate('issues.workflows.output.met', 'Met')
    case 'not_met':
      return translate('issues.workflows.output.notMet', 'Not met')
    case 'next':
      return translate('issues.workflows.output.next', 'Next')
  }
}
