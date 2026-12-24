import { describe, expect, it, vi } from 'vitest'
import { gitHubTaskToMergeFirst } from './github-task-merge-target'
import { getGitHubMergeLabel } from './mobile-tasks-hosted-review'
import type { DetailPayload, GitHubWorkItem } from './mobile-tasks-provider-detail-types'

vi.mock('./mobile-tasks-dependencies', () => import('../theme/mobile-theme'))

const parent = { number: 37, headRefName: 'feature/parent' }

const waitingRow: GitHubWorkItem = {
  id: 'pr:38',
  type: 'pr',
  number: 38,
  title: 'Dependent change',
  state: 'open',
  url: 'https://github.com/acme/widgets/pull/38',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: null,
  repoId: 'repo',
  repoName: 'widgets',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  baseRefName: 'feature/parent',
  mergeDependency: parent
}

function details(
  target: Pick<GitHubWorkItem, 'baseRefName' | 'mergeDependency'>
): Extract<DetailPayload, { provider: 'github' }> {
  return {
    provider: 'github',
    body: '',
    comments: [],
    labels: [],
    assignees: [],
    reviewRequests: [],
    latestReviews: [],
    files: [],
    checks: [],
    ...target
  }
}

describe('a GitHub task that targets another open PR', () => {
  it('waits on the row alone, before details load', () => {
    expect(gitHubTaskToMergeFirst(waitingRow, null)).toEqual(parent)
    expect(getGitHubMergeLabel(waitingRow)).toBe('Waiting for #37')
  })

  it('believes loaded details over the row, which cannot tell a stacked PR apart', () => {
    expect(
      gitHubTaskToMergeFirst(waitingRow, details({ baseRefName: 'feature/parent' }))
    ).toBeNull()
    expect(
      gitHubTaskToMergeFirst(
        { state: 'open' },
        details({ baseRefName: 'feature/parent', mergeDependency: parent })
      )
    ).toEqual(parent)
  })

  it('keeps the merge label of a host that sends no dependency', () => {
    const { mergeDependency: _dependency, ...olderHost } = waitingRow
    expect(gitHubTaskToMergeFirst(olderHost, null)).toBeNull()
    expect(getGitHubMergeLabel(olderHost)).not.toContain('Waiting')
  })
})
