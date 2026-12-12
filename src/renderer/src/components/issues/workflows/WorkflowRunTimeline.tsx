import React from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { WorkflowEvent } from '../../../../../shared/issues/workflows/workflow-run-types'
import { formatIssueAge, issueActorLabel } from '../issue-display'

type WorkflowRunTimelineProps = {
  events: readonly WorkflowEvent[]
  /** The step the run is at now, marked as current. */
  cursorStepId: string | null
}

/** A run's history in order, one row per event, in the row style of the issue activity feed. */
export function WorkflowRunTimeline({
  events,
  cursorStepId
}: WorkflowRunTimelineProps): React.JSX.Element {
  if (events.length === 0) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {translate('issues.workflows.timeline.empty', 'Nothing has happened in this run yet.')}
      </p>
    )
  }
  const lastIndexOfCursor = events.findLastIndex(
    (event) => cursorStepId !== null && event.stepId === cursorStepId
  )
  return (
    <ol
      data-slot="workflow-run-timeline"
      aria-label={translate('issues.workflows.timeline.label', 'Run history')}
      className="flex max-w-2xl flex-col gap-1.5 p-4"
    >
      {events.map((event, index) => (
        <li
          key={event.id}
          data-event-kind={event.kind}
          data-current={index === lastIndexOfCursor ? 'true' : undefined}
          className={cn(
            'text-xs text-muted-foreground',
            index === lastIndexOfCursor && 'font-medium text-foreground'
          )}
        >
          <span className="text-foreground">{event.summary}</span>
          {' · '}
          {issueActorLabel(event.actor)}
          {' · '}
          {formatIssueAge(event.at)}
        </li>
      ))}
    </ol>
  )
}
