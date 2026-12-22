import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'

/** Filled counterpart of `getWorkItemStateTone` for the pull request header. */
export function getSolidStateTone(item: GitHubWorkItem): string {
  if (item.state === 'merged') {
    return 'bg-status-completed-background text-status-completed'
  }
  if (item.state === 'draft') {
    return 'bg-muted text-muted-foreground'
  }
  return item.state === 'closed'
    ? 'bg-destructive text-destructive-foreground'
    : 'bg-agent-done-text text-primary-foreground'
}
