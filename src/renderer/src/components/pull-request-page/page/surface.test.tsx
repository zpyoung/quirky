// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import type { GitHubWorkItemProjectOrigin } from '@/components/github/github-work-item-identity'

const loaded = vi.hoisted((): { current: GitHubWorkItem | null } => ({ current: null }))

vi.mock('@/components/github/work-item-detail/use-work-item-details', () => ({
  useGitHubWorkItemDetails: () => ({
    details: null,
    displayWorkItem: loaded.current,
    localState: 'open'
  })
}))
vi.mock('@/components/github/work-item-detail/use-attached-workspace', () => ({
  useGitHubAttachedWorkspace: () => ({ attachedWorkspace: null, attachedWorkspaceLabel: null })
}))
vi.mock('@/fork-hosted-review-sitter/HostedReviewSitterPullRequestPanel', () => ({
  HostedReviewSitterPullRequestPanel: () => <div data-testid="pr-sitter" />
}))
vi.mock('../actions/panel', () => ({ PRActionsPanel: () => null }))
vi.mock('./tabs-shell', () => ({ PullRequestPageTabs: () => null }))
vi.mock('./viewed-sync', () => ({ syncPullRequestFileViewed: vi.fn() }))
vi.mock('@/components/github/work-item-detail/link-buttons', () => ({
  GitHubLinkButtons: () => null
}))
vi.mock('@/components/workspace-start-button', () => ({ WorkspaceStartButton: () => null }))
vi.mock('@/components/github/github-user-avatar', () => ({ GitHubUserAvatar: () => null }))

import PullRequestPage from './surface'

afterEach(cleanup)

// The shape a Project row supplies: no branches and no author.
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
const projectOrigin: GitHubWorkItemProjectOrigin = {
  owner: 'acme',
  repo: 'widgets',
  number: 7,
  type: 'pr',
  projectId: 'project',
  projectItemId: 'row-7',
  cacheKey: 'project-cache'
}

function renderPage(origin?: GitHubWorkItemProjectOrigin): void {
  loaded.current = { ...rowItem, author: 'octo', branchName: 'feature/x', baseRefName: 'main' }
  render(
    <PullRequestPage
      workItem={rowItem}
      repoPath="/repo"
      projectOrigin={origin}
      onUse={vi.fn()}
      onClose={vi.fn()}
    />
  )
}

it('names the branches and author of the loaded pull request', () => {
  renderPage(projectOrigin)
  expect(screen.getByText('main')).toBeTruthy()
  expect(screen.getByText('feature/x')).toBeTruthy()
  expect(screen.getByText('octo')).toBeTruthy()
  expect(screen.queryByText('base branch')).toBeNull()
  expect(screen.queryByText('head branch')).toBeNull()
})

it('offers PR Sitter from Tasks but not from a Project view', () => {
  renderPage(projectOrigin)
  expect(screen.queryByTestId('pr-sitter')).toBeNull()
  cleanup()
  renderPage()
  expect(screen.getByTestId('pr-sitter')).toBeTruthy()
})
