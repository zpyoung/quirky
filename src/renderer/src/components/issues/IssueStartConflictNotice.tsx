import React from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { IssueStartConflictError } from './issue-start-reservation'

type IssueStartConflictNoticeProps = {
  conflict: IssueStartConflictError
  onOpenRun: (runId: string) => void
}

/** Says why Start work was refused, and links to the workflow run that holds the issue. */
export function IssueStartConflictNotice({
  conflict,
  onOpenRun
}: IssueStartConflictNoticeProps): React.JSX.Element {
  const { runId } = conflict
  return (
    <div
      role="alert"
      data-slot="issue-start-conflict"
      className="flex items-center gap-2 text-xs text-destructive"
    >
      <span className="min-w-0 flex-1">
        {conflict.reason === 'workflow_running'
          ? conflict.workflowName
            ? translate(
                'issues.workflows.startWork.workflowRunning',
                'Workflow {{name}} is already working this issue',
                { name: conflict.workflowName }
              )
            : translate(
                'issues.workflows.startWork.workflowRunningUnnamed',
                'A workflow is already working this issue'
              )
          : translate(
              'issues.workflows.startWork.startInProgress',
              'Someone is already starting work on this issue'
            )}
      </span>
      {conflict.reason === 'workflow_running' && runId ? (
        <Button variant="outline" size="xs" onClick={() => onOpenRun(runId)}>
          {translate('issues.workflows.banner.openRun', 'Open workflow run')}
        </Button>
      ) : null}
    </div>
  )
}
