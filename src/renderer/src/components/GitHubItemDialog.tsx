import React from 'react'
import PullRequestPage from '@/components/PullRequestPage'
import type { GitHubWorkItemDetailProps } from '@/components/github/work-item-detail/detail-props'
import { GitHubIssueDetail } from './github-item-dialog/open-dialog/github-issue-detail'

/** Framed detail for one issue or pull request; pull requests render the Tasks page's surface. */
export default function GitHubItemDialog({
  workItem,
  ...props
}: GitHubWorkItemDetailProps): React.JSX.Element {
  return (
    // Why: rendered inline (not a Radix dialog), so e2e needs a stable hook to scope assertions to this detail surface.
    <div
      data-testid="github-item-detail"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-border/50 bg-background shadow-sm"
    >
      {workItem?.type === 'pr' ? (
        <PullRequestPage workItem={workItem} {...props} />
      ) : workItem ? (
        <GitHubIssueDetail workItem={workItem} {...props} />
      ) : null}
    </div>
  )
}
