export function getJiraStatusTone(categoryKey: string): string {
  if (categoryKey === 'done') {
    return 'border-status-success-border bg-status-success-background text-status-success-foreground'
  }
  if (categoryKey === 'indeterminate') {
    return 'border-status-info-border bg-status-info-background text-status-info'
  }
  return 'border-border/50 bg-muted/40 text-muted-foreground'
}

export function getJiraPriorityTone(priorityName: string | undefined): string {
  switch (priorityName?.toLowerCase()) {
    case 'highest':
    case 'blocker':
    case 'critical':
    case 'high':
    case 'major':
      return 'text-jira-priority-high'
    case 'medium':
    case 'normal':
      return 'text-jira-priority-medium'
    case 'low':
    case 'minor':
    case 'lowest':
    case 'trivial':
      return 'text-jira-priority-low'
    case undefined:
    default:
      return 'text-muted-foreground'
  }
}
