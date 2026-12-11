import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '../../../shared/github/work-item-types'

export type GitHubWorkItemStatusItem = Pick<GitHubWorkItem, 'type' | 'state'>

export function getTaskPageGitHubWorkItemStateLabel(item: GitHubWorkItemStatusItem): string {
  if (item.type === 'pr') {
    if (item.state === 'merged') {
      return translate('auto.components.github.pr.merge.state.83ecdbb4a6', 'Merged')
    }
    if (item.state === 'draft') {
      return translate('auto.components.TaskPage.054bf695cc', 'Draft')
    }
    if (item.state === 'closed') {
      return translate('auto.components.TaskPage.d09bf34db7', 'Closed')
    }
    return translate('auto.components.TaskPage.606a85c774', 'Open')
  }

  return item.state === 'closed'
    ? translate('auto.components.TaskPage.d09bf34db7', 'Closed')
    : translate('auto.components.TaskPage.606a85c774', 'Open')
}

// Why: use the same muted pill tones as merge/check badges — light washes with
// readable foreground text in both themes. Draft stays neutral gray because
// it's a non-actionable meta state.
export function getTaskPageGitHubWorkItemStateTone(item: GitHubWorkItemStatusItem): string {
  if (item.type === 'pr') {
    if (item.state === 'merged') {
      return 'border-status-completed-border bg-status-completed-background text-status-completed'
    }
    if (item.state === 'draft') {
      return 'border-border/60 bg-muted-foreground/70 text-background dark:bg-muted-foreground/60 dark:text-foreground'
    }
    if (item.state === 'closed') {
      return 'border-destructive/30 bg-destructive/10 text-destructive'
    }
    return 'border-status-success-border bg-status-success-background text-status-success-foreground'
  }

  if (item.state === 'closed') {
    return 'border-destructive/30 bg-destructive/10 text-destructive'
  }
  return 'border-status-success-border bg-status-success-background text-status-success-foreground'
}

export function isTaskPageGitHubDraftPR(item: GitHubWorkItemStatusItem): boolean {
  return item.type === 'pr' && item.state === 'draft'
}

export function getTaskPageGitHubPRIconTone(item: GitHubWorkItemStatusItem): string {
  if (item.type !== 'pr') {
    return 'text-muted-foreground'
  }

  switch (item.state) {
    case 'draft':
      return 'text-muted-foreground'
    case 'open':
      return 'text-status-success-foreground'
    case 'merged':
      return 'text-status-completed'
    case 'closed':
      return 'text-destructive'
  }
}
