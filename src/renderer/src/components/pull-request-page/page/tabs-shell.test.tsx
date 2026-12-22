// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'

vi.mock('../checks/tab', () => ({
  ChecksTab: ({ item }: { item: GitHubWorkItem }) => <div>{item.branchName ?? 'no branch'}</div>
}))
vi.mock('../files/combined-diff-viewer', () => ({ PRFilesCombinedDiffViewer: () => null }))
vi.mock('../reviewers/panel', () => ({ PRReviewersPanel: () => null }))
vi.mock('@/components/github/PRAssigneesPanel', () => ({ PRAssigneesPanel: () => null }))
vi.mock('@/components/github/work-item-detail/conversation/tab', () => ({
  ConversationTab: () => null
}))
vi.mock('@/components/github/work-item-detail/details-cache', () => ({
  patchCachedPRChecks: vi.fn(),
  patchCachedPRReviewRequests: vi.fn()
}))

import { PullRequestPageTabs } from './tabs-shell'

afterEach(cleanup)

const rowItem: GitHubWorkItem = {
  id: 'pr:7',
  repoId: 'repo-1',
  type: 'pr',
  number: 7,
  title: 'Merge surfaces',
  state: 'open',
  url: 'https://github.com/acme/widgets/pull/7',
  labels: [],
  updatedAt: '2026-12-21T00:00:00Z',
  author: null
}

it('hands the Checks tab the loaded pull request, which fixing checks starts from', () => {
  render(
    <PullRequestPageTabs
      tab="checks"
      onTabChange={vi.fn()}
      workItem={rowItem}
      displayWorkItem={{ ...rowItem, branchName: 'feature/x' }}
      repoPath="/repo"
      effectiveRepoId="repo-1"
      projectOrigin={undefined}
      loading={false}
      detailsLoaded
      details={null}
      detailsCacheKey={null}
      pendingViewedPaths={new Set()}
      refreshingDetails={false}
      refreshDetails={vi.fn()}
      invalidateCurrentDetailsCache={vi.fn()}
      appendOptimisticComment={vi.fn()}
      handlePRFileViewedChange={vi.fn()}
    />
  )
  expect(screen.getByText('feature/x')).toBeTruthy()
})
