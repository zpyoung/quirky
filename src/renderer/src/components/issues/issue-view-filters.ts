import type {
  IssueRecord,
  IssueSavedView,
  IssueSavedViewFilter,
  IssueStatus
} from '../../../../shared/issues/issue-types'

export type BuiltInIssuesViewId = 'active' | 'backlog' | 'agents' | 'all'

export const BUILT_IN_ISSUES_VIEW_IDS: readonly BuiltInIssuesViewId[] = [
  'active',
  'backlog',
  'agents',
  'all'
]

const ACTIVE_STATUSES: IssueStatus[] = ['todo', 'in_progress']

export function isBuiltInIssuesViewId(viewId: string): viewId is BuiltInIssuesViewId {
  return viewId === 'active' || viewId === 'backlog' || viewId === 'agents' || viewId === 'all'
}

export function savedViewId(view: IssueSavedView): string {
  return `saved:${view.id}`
}

/** The status filter a view stands for; saved views carry the whole filter they were saved with. */
export function viewBaseFilter(
  viewId: string,
  savedViews: readonly IssueSavedView[]
): IssueSavedViewFilter {
  switch (viewId) {
    case 'active':
      return { status: ACTIVE_STATUSES }
    case 'backlog':
      return { status: ['backlog'] }
    case 'agents':
      return { status: ['in_progress'] }
    case 'triage':
      return { status: ['triage'] }
    case 'all':
      return {}
  }
  return savedViews.find((view) => savedViewId(view) === viewId)?.filter ?? {}
}

function isAgentWorking(issue: IssueRecord): boolean {
  return issue.status === 'in_progress' && issue.workedBy?.kind === 'agent'
}

function touchesWorktree(issue: IssueRecord, worktreeId: string): boolean {
  const filedHere = issue.filedBy.kind !== 'human' && issue.filedBy.worktreeId === worktreeId
  const workedHere =
    issue.workedBy !== null &&
    issue.workedBy.kind !== 'human' &&
    issue.workedBy.worktreeId === worktreeId
  return (
    filedHere ||
    workedHere ||
    issue.linkedWork.some((work) => work.kind === 'worktree' && work.worktreeId === worktreeId)
  )
}

function matchesChips(issue: IssueRecord, filter: IssueSavedViewFilter): boolean {
  if (filter.status && !filter.status.includes(issue.status)) {
    return false
  }
  if (filter.kind && !filter.kind.includes(issue.kind)) {
    return false
  }
  if (filter.priority && !filter.priority.includes(issue.priority)) {
    return false
  }
  if (filter.label && filter.label.length > 0) {
    const wanted = new Set(filter.label.map((name) => name.toLowerCase()))
    if (!issue.labels.some((label) => wanted.has(label.name.toLowerCase()))) {
      return false
    }
  }
  if (filter.filedBy && filter.filedBy.length > 0) {
    const filer = issue.filedBy.kind === 'human' ? 'human' : 'agent'
    if (!filter.filedBy.includes(filer)) {
      return false
    }
  }
  if (filter.worktreeId && !touchesWorktree(issue, filter.worktreeId)) {
    return false
  }
  if (filter.text) {
    const needle = filter.text.toLowerCase()
    const haystack = `${issue.id} ${issue.title} ${issue.description}`.toLowerCase()
    if (!haystack.includes(needle)) {
      return false
    }
  }
  return true
}

/** Applies the selected view, then the toolbar chips on top of it. */
export function filterIssuesForView(
  issues: readonly IssueRecord[],
  viewId: string,
  savedViews: readonly IssueSavedView[],
  chips: IssueSavedViewFilter
): IssueRecord[] {
  const base = viewBaseFilter(viewId, savedViews)
  return issues.filter(
    (issue) =>
      matchesChips(issue, base) &&
      matchesChips(issue, { ...chips, status: undefined }) &&
      (viewId !== 'agents' || isAgentWorking(issue))
  )
}

/** The filter a "Save current view" click stores: the view's base merged with the chips. */
export function effectiveViewFilter(
  viewId: string,
  savedViews: readonly IssueSavedView[],
  chips: IssueSavedViewFilter
): IssueSavedViewFilter {
  return { ...viewBaseFilter(viewId, savedViews), ...chips }
}

export function countIssuesForView(
  issues: readonly IssueRecord[],
  viewId: string,
  savedViews: readonly IssueSavedView[]
): number {
  return filterIssuesForView(issues, viewId, savedViews, {}).length
}

export { touchesWorktree as issueTouchesWorktree }

export function hasActiveChips(chips: IssueSavedViewFilter): boolean {
  return Boolean(
    chips.kind?.length ||
    chips.priority?.length ||
    chips.label?.length ||
    chips.filedBy?.length ||
    chips.worktreeId ||
    chips.text
  )
}
