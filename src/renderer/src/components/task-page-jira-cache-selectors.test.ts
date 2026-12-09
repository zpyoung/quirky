import { describe, expect, it } from 'vitest'
import type { CacheEntry } from '@/store/github/cache-model'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../shared/task-source-context'
import type { JiraIssue } from '../../../shared/jira-types'
import { findTaskPageJiraIssue, resolveTaskPageJiraIssues } from './task-page-jira-cache-selectors'

function jiraSourceContext(environmentId: string): TaskSourceContext {
  return {
    kind: 'task-source',
    provider: 'jira',
    projectId: 'logical-project',
    hostId: `runtime:${environmentId}`,
    providerIdentity: {
      provider: 'jira',
      siteId: 'site-1'
    }
  }
}

function jiraIssue(key: string, title: string, siteId = 'site-1'): JiraIssue {
  return {
    id: `${siteId}:${key}`,
    key,
    title,
    url: `https://example.atlassian.net/browse/${key}`,
    siteId,
    siteName: 'Example Jira',
    project: { id: '10000', key: 'ALP', name: 'Alpha', siteId },
    issueType: { id: '10001', name: 'Bug' },
    status: { id: '1', name: 'Todo', categoryKey: 'new', categoryName: 'To Do' },
    labels: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

describe('findTaskPageJiraIssue', () => {
  it('keeps same-key Jira issues separated by source context', () => {
    const localSource = jiraSourceContext('local-runtime')
    const remoteSource = jiraSourceContext('remote-runtime')
    const localScope = getTaskSourceCacheScope(localSource)
    const remoteScope = getTaskSourceCacheScope(remoteSource)

    const found = findTaskPageJiraIssue(
      {
        [`${localScope}::site-1::ALP-1`]: {
          data: jiraIssue('ALP-1', 'Local issue'),
          fetchedAt: Date.now()
        }
      },
      {
        [`${remoteScope}::site-1::list::assigned::30`]: {
          data: [jiraIssue('ALP-1', 'Remote issue')],
          fetchedAt: Date.now()
        }
      },
      'ALP-1',
      {
        sourceContext: remoteSource,
        siteId: 'site-1'
      }
    )

    expect(found?.title).toBe('Remote issue')
  })

  it('filters same-key Jira issues by site id', () => {
    const source = jiraSourceContext('remote-runtime')
    const scope = getTaskSourceCacheScope(source)

    const found = findTaskPageJiraIssue(
      {},
      {
        [`${scope}::site-1::list::assigned::30`]: {
          data: [jiraIssue('ALP-1', 'Site one issue', 'site-1')],
          fetchedAt: Date.now()
        },
        [`${scope}::site-2::list::assigned::30`]: {
          data: [jiraIssue('ALP-1', 'Site two issue', 'site-2')],
          fetchedAt: Date.now()
        }
      },
      'ALP-1',
      {
        sourceContext: source,
        siteId: 'site-2'
      }
    )

    expect(found?.title).toBe('Site two issue')
  })
})

describe('newest cached Jira issue copy', () => {
  const entry = <T>(data: T): CacheEntry<T> => ({ data, fetchedAt: 1 })
  const withUpdate = (issue: JiraIssue, updatedAt: string, statusName: string): JiraIssue => ({
    ...issue,
    updatedAt,
    status: { ...issue.status, name: statusName }
  })

  it('prefers the copy with the latest updatedAt and keeps the issue cache on ties', () => {
    const base = jiraIssue('ALP-1', 'Alpha')
    const older = withUpdate(base, '2026-01-02T00:00:00.000Z', 'Todo')
    const newer = withUpdate(base, '2026-01-03T00:00:00.000Z', 'Done')
    expect(
      findTaskPageJiraIssue({}, { a: entry([older]), b: entry([newer]) }, 'ALP-1')?.status.name
    ).toBe('Done')
    const optimistic = withUpdate(base, '2026-01-02T00:00:00.000Z', 'Doing')
    expect(
      findTaskPageJiraIssue({ i: entry(optimistic) }, { a: entry([older]) }, 'ALP-1')?.status.name
    ).toBe('Doing')
  })

  it('lets a refreshed row win over an older cached copy', () => {
    const base = jiraIssue('ALP-1', 'Alpha')
    const cached = withUpdate(base, '2026-01-02T00:00:00.000Z', 'Todo')
    const fetched = withUpdate(base, '2026-01-04T00:00:00.000Z', 'Done')
    expect(resolveTaskPageJiraIssues([fetched], {}, { a: entry([cached]) })[0].status.name).toBe(
      'Done'
    )
  })
})
