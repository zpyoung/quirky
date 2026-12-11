import React from 'react'
import {
  getWorkItemStateTone,
  WorkItemStateBadge as SharedWorkItemStateBadge
} from '@/components/github/work-item-state-badge'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'

export function getStateTone(item: GitHubWorkItem): string {
  return getWorkItemStateTone(item, 'destructive')
}

/** Filled counterpart of `getStateTone` for high-emphasis surfaces like the PR page header. */
export function getSolidStateTone(item: GitHubWorkItem): string {
  if (item.type === 'pr') {
    if (item.state === 'merged') {
      return 'bg-status-completed-background text-status-completed'
    }
    if (item.state === 'draft') {
      return 'bg-muted text-muted-foreground'
    }
  }
  return item.state === 'closed'
    ? 'bg-destructive text-destructive-foreground'
    : 'bg-agent-done-text text-primary-foreground'
}

export function WorkItemStateBadge({
  item,
  className
}: {
  item: GitHubWorkItem
  className?: string
}): React.JSX.Element {
  return <SharedWorkItemStateBadge item={item} className={className} closedIssue="destructive" />
}
