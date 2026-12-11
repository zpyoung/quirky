import type { CacheEntry } from '@/store/github/cache-model'
import type { LinearIssue } from '../../../shared/linear/issue-types'
import type { LinearCollectionResult } from '../../../shared/linear/workspace-types'

type LinearIssueCache = Record<string, CacheEntry<LinearIssue>>
type LinearSearchCache = Record<string, CacheEntry<LinearIssue[]>>
type LinearListCache = Record<string, CacheEntry<LinearCollectionResult<LinearIssue>>>

function linearIssueKey(issue: LinearIssue): string {
  return `${issue.workspaceId ?? ''}\0${issue.id}`
}

export function reconcileTaskPageLinearIssuesAfterLandingRefresh(
  currentIssues: LinearIssue[],
  refreshedIssues: LinearIssue[]
): LinearIssue[] {
  if (currentIssues.length !== refreshedIssues.length) {
    return refreshedIssues
  }
  const refreshedByKey = new Map(refreshedIssues.map((issue) => [linearIssueKey(issue), issue]))
  if (currentIssues.some((issue) => !refreshedByKey.has(linearIssueKey(issue)))) {
    return refreshedIssues
  }
  return overlayTaskPageLinearReadRows(currentIssues, refreshedByKey, false)
}

/** The matching collection can patch visible rows, but cannot supply membership or order. */
export function projectTaskPageLinearReadRows(
  rows: LinearIssue[],
  cachedRows: LinearIssue[] | undefined
): LinearIssue[] {
  if (!cachedRows?.length || !rows.length || rows === cachedRows) {
    return rows
  }
  return overlayTaskPageLinearReadRows(
    rows,
    new Map(cachedRows.map((issue) => [linearIssueKey(issue), issue])),
    true
  )
}

function overlayTaskPageLinearReadRows(
  rows: LinearIssue[],
  byKey: ReadonlyMap<string, LinearIssue>,
  ignoreOlder: boolean
): LinearIssue[] {
  let result: LinearIssue[] | undefined
  for (const [index, row] of rows.entries()) {
    const next = byKey.get(linearIssueKey(row))
    if (next && next !== row && (!ignoreOlder || next.updatedAt >= row.updatedAt)) {
      result ??= rows.slice()
      result[index] = next
    }
  }
  return result ?? rows
}

export function findTaskPageLinearIssue(
  linearIssueCache: LinearIssueCache,
  linearSearchCache: LinearSearchCache,
  linearListCache: LinearListCache,
  linearIssueId: string | null,
  cacheScope?: string | null
): LinearIssue | null {
  if (!linearIssueId) {
    return null
  }
  const prefix = cacheScope ? `${cacheScope}::` : null
  for (const [key, entry] of Object.entries(linearIssueCache)) {
    if (prefix && !key.startsWith(prefix)) {
      continue
    }
    if (entry?.data?.id === linearIssueId) {
      return entry.data
    }
  }
  for (const [key, entry] of Object.entries(linearSearchCache)) {
    if (prefix && !key.startsWith(prefix)) {
      continue
    }
    const found = entry?.data?.find((issue) => issue.id === linearIssueId)
    if (found) {
      return found
    }
  }
  for (const [key, entry] of Object.entries(linearListCache)) {
    if (prefix && !key.startsWith(prefix)) {
      continue
    }
    const found = entry?.data?.items.find((issue) => issue.id === linearIssueId)
    if (found) {
      return found
    }
  }
  return null
}

export const findTaskPageLinearDrawerIssue = findTaskPageLinearIssue
