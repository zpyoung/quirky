import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { IssueLinkedWork, IssueRecord } from '../../../../shared/issues/issue-types'
import { issueActorLabel } from './issue-display'

type PullRequestLink = Extract<IssueLinkedWork, { kind: 'pr' }>

export function openPullRequestOf(issue: IssueRecord): PullRequestLink | null {
  for (const work of issue.linkedWork) {
    if (work.kind === 'pr' && (work.state === 'open' || work.state === 'draft')) {
      return work
    }
  }
  return null
}

function checksText(checks: PullRequestLink['checks']): string | null {
  if (checks === 'success') {
    return translate('issues.marker.checksPassing', 'checks passing')
  }
  if (checks === 'failure') {
    return translate('issues.marker.checksFailing', 'checks failing')
  }
  if (checks === 'pending') {
    return translate('issues.marker.checksRunning', 'checks running')
  }
  return null
}

const CHECKS_TONE = {
  success: 'text-agent-done-text',
  failure: 'text-agent-failed',
  pending: 'text-agent-working'
} as const

/** Shows live work on an issue: an open PR with its checks, or the agent working it. */
export function IssueLiveMarker({ issue }: { issue: IssueRecord }): React.JSX.Element | null {
  const pullRequest = openPullRequestOf(issue)
  if (pullRequest) {
    const checks = checksText(pullRequest.checks)
    const tone =
      pullRequest.checks === 'success' ||
      pullRequest.checks === 'failure' ||
      pullRequest.checks === 'pending'
        ? CHECKS_TONE[pullRequest.checks]
        : 'text-muted-foreground'
    return (
      <span className={cn('inline-flex shrink-0 items-center gap-1 text-2xs', tone)}>
        <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
        {checks
          ? translate('issues.marker.pullRequestChecks', 'PR #{{number}} · {{checks}}', {
              number: pullRequest.number,
              checks
            })
          : translate('issues.marker.pullRequest', 'PR #{{number}}', {
              number: pullRequest.number
            })}
      </span>
    )
  }
  if (issue.status === 'in_progress' && issue.workedBy?.kind === 'agent') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-agent-working">
        <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
        {translate('issues.marker.working', '{{agent}} working', {
          agent: issueActorLabel(issue.workedBy)
        })}
      </span>
    )
  }
  return null
}
