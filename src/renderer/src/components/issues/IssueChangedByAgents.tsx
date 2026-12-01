import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import {
  ISSUE_CANCEL_REASONS,
  ISSUE_STATUSES,
  type IssueActivity,
  type IssueTriageResult
} from '../../../../shared/issues/issue-types'
import { issueActorLabel, issueCancelReasonLabel, issueStatusLabel } from './issue-display'

type AgentChange = IssueTriageResult['changedByAgents'][number]

function changeSummary(activity: IssueActivity, issueId: string): string {
  const who = issueActorLabel(activity.actor)
  const status = ISSUE_STATUSES.find((candidate) => candidate === activity.to?.status)
  const reason = ISSUE_CANCEL_REASONS.find((candidate) => candidate === activity.to?.cancelReason)
  if (status === 'canceled') {
    return translate('issues.triage.changeCanceled', '{{id}} canceled, {{reason}}, by {{who}}', {
      id: issueId,
      reason: (reason
        ? issueCancelReasonLabel(reason)
        : issueStatusLabel('canceled')
      ).toLowerCase(),
      who
    })
  }
  if (status === 'done') {
    return translate('issues.triage.changeDone', '{{id}} closed as Done by {{who}}', {
      id: issueId,
      who
    })
  }
  return translate('issues.triage.changeAccepted', '{{id}} accepted to {{status}} by {{who}}', {
    id: issueId,
    status: status ? issueStatusLabel(status) : '',
    who
  })
}

type IssueChangedByAgentsProps = {
  changes: readonly AgentChange[]
  disabled: boolean
  onUndo: (activityId: string) => void
  onOpenIssue: (issueId: string) => void
}

/** What agents moved or closed since the last visit, each with a one-click undo. */
export function IssueChangedByAgents({
  changes,
  disabled,
  onUndo,
  onOpenIssue
}: IssueChangedByAgentsProps): React.JSX.Element | null {
  if (changes.length === 0) {
    return null
  }
  return (
    <section aria-label={translate('issues.triage.changedByAgents', 'Changed by agents')}>
      <h3 className="px-3 pt-3 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {translate(
          'issues.triage.changedByAgentsCount',
          'Changed by agents since you looked · {{count}}',
          {
            count: changes.length
          }
        )}
      </h3>
      <ul className="flex flex-col">
        {changes.map(({ activity, issue }) => (
          <li
            key={activity.id}
            className="flex items-center gap-2 px-3 py-1 text-[13px] hover:bg-accent/50"
          >
            <button
              type="button"
              onClick={() => onOpenIssue(issue.id)}
              className="min-w-0 flex-1 truncate text-left outline-none focus-visible:underline"
              title={issue.title}
            >
              {changeSummary(activity, issue.id)}
            </button>
            <Button
              variant="ghost"
              size="xs"
              disabled={disabled}
              onClick={() => onUndo(activity.id)}
            >
              {translate('issues.triage.undo', 'Undo')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
