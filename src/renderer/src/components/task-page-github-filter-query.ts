import type { PRFilterChange } from '@/components/github/PRFilterSections'
import { parseTaskQuery, serializeTaskQuery, withQualifier } from '../../../shared/task-query'

/** Patch the query's qualifiers, keeping every other filter and free text. */
export function patchGitHubTaskQuery(query: string, change: PRFilterChange): string {
  let next = query
  if (change.selection) {
    const { qualifier, value, selected } = change.selection
    const parsed = parseTaskQuery(next)
    const selectedKey = value.toLowerCase()
    const values = parsed[qualifier].filter((entry) => entry.toLowerCase() !== selectedKey)
    if (selected) {
      values.push(value)
    }
    parsed[qualifier] = values
    next = serializeTaskQuery(parsed)
  }
  if ('authors' in change) {
    next = withQualifier(next, 'authors', change.authors ?? [])
  }
  if ('assignee' in change) {
    next = withQualifier(next, 'assignee', change.assignee ?? null)
  }
  if ('labels' in change) {
    next = withQualifier(next, 'labels', change.labels ?? [])
  }
  if ('state' in change && change.state) {
    next = withQualifier(next, 'state', change.state)
    if (change.state !== 'open') {
      next = withQualifier(next, 'draft', null)
    }
  }
  if ('draft' in change) {
    next = withQualifier(next, 'draft', change.draft ? 'true' : 'false')
  }
  if ('reviewer' in change) {
    // Why: the two reviewer qualifiers are mutually exclusive, so clear the other whenever one is set so the chip matches the query.
    const reviewer = change.reviewer ?? null
    if (reviewer === null) {
      next = withQualifier(next, 'reviewRequested', null)
      next = withQualifier(next, 'reviewedBy', null)
    } else if (reviewer.kind === 'requested') {
      next = withQualifier(next, 'reviewedBy', null)
      next = withQualifier(next, 'reviewRequested', reviewer.login)
    } else {
      next = withQualifier(next, 'reviewRequested', null)
      next = withQualifier(next, 'reviewedBy', reviewer.login)
    }
  }
  return next
}
