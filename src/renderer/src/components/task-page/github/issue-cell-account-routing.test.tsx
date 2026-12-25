// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import type { Repo } from '../../../../../shared/repo-types'
import type { TaskPageGitHubWorkItemMutationRunner } from '../../task-page-linear-jira-list-model'
import { GHAssigneesCell } from './AssigneesCell'
import { GHStatusCell } from './StatusCell'

const state = vi.hoisted(() => ({ repos: [], workItemsCache: {} }))
vi.mock('@/store', () => ({
  useAppStore: (select: (value: typeof state) => unknown) => select(state)
}))

const repo: Repo = {
  id: 'repo-1',
  path: '/work/widgets',
  displayName: 'Widgets',
  badgeColor: '#000',
  addedAt: 1,
  ghAccount: { host: 'github.com', user: 'work' }
}
const item: GitHubWorkItem = {
  id: 'issue:7',
  type: 'issue',
  number: 7,
  title: 'Broken widget',
  state: 'open',
  url: 'https://github.com/acme/widgets/issues/7',
  labels: [],
  updatedAt: '',
  author: null,
  repoId: 'repo-1',
  assignees: [{ login: 'left-the-org', name: null, avatarUrl: '' }]
}
const ownerRepo = { owner: 'acme', repo: 'widgets', host: 'github.com' }

const updateIssue = vi.fn()
const updateIssueBySlug = vi.fn()
const listAssignableUsers = vi.fn()
const workItemMutation: TaskPageGitHubWorkItemMutationRunner = {
  run: async ({ mutate }) => {
    await mutate()
    return 'confirmed'
  },
  isIntentPending: () => false
}

beforeEach(() => {
  updateIssue.mockReset().mockResolvedValue({ ok: true })
  updateIssueBySlug.mockReset().mockResolvedValue({ ok: true })
  listAssignableUsers
    .mockReset()
    .mockResolvedValue([{ login: 'octo-dev', name: null, avatarUrl: '' }])
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      runtime: localRuntimeApi({
        'github.updateIssue': updateIssue,
        'github.project.updateIssueBySlug': updateIssueBySlug,
        'github.listAssignableUsers': listAssignableUsers
      })
    }
  })
})

afterEach(cleanup)

async function closeAsCompleted(rowRepo: Repo | null): Promise<void> {
  render(<GHStatusCell item={item} repo={rowRepo} workItemMutation={workItemMutation} />)
  fireEvent.click(screen.getByRole('button', { name: 'Open' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Close as completed' }))
}

describe('issue cells of a project with its own GitHub account', () => {
  it('closes the issue through the project', async () => {
    await closeAsCompleted(repo)

    await waitFor(() =>
      expect(updateIssue).toHaveBeenCalledExactlyOnceWith({
        repo: 'path:/work/widgets',
        number: 7,
        updates: { state: 'closed', stateReason: 'completed' },
        ownerRepo
      })
    )
    expect(updateIssueBySlug).not.toHaveBeenCalled()
  })

  it('lists and changes assignees through the project', async () => {
    render(<GHAssigneesCell item={item} repo={repo} workItemMutation={workItemMutation} />)
    fireEvent.click(screen.getByRole('button', { name: 'Assigned to left-the-org' }))

    fireEvent.click(await screen.findByText('octo-dev'))

    await waitFor(() =>
      expect(updateIssue).toHaveBeenCalledExactlyOnceWith({
        repo: 'path:/work/widgets',
        number: 7,
        updates: { addAssignees: ['octo-dev'] },
        ownerRepo
      })
    )
    expect(listAssignableUsers).toHaveBeenCalledExactlyOnceWith({
      repo: 'path:/work/widgets',
      ownerRepo
    })
    expect(screen.getByText('left-the-org')).toBeTruthy()
    expect(updateIssueBySlug).not.toHaveBeenCalled()
  })

  it('closes an issue with no project by its repository', async () => {
    await closeAsCompleted(null)

    await waitFor(() =>
      expect(updateIssueBySlug).toHaveBeenCalledExactlyOnceWith({
        ...ownerRepo,
        number: 7,
        updates: { state: 'closed', stateReason: 'completed' }
      })
    )
    expect(updateIssue).not.toHaveBeenCalled()
  })
})
