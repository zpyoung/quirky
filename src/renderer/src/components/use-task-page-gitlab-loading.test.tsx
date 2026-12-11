// @vitest-environment happy-dom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repo-types'
import type { GitLabMRInvolvement, GitLabTodo } from '../../../shared/gitlab-types'
import { TaskPageGitLabTodoList } from './task-page/gitlab/TodoList'

const rpc = vi.hoisted(() => ({ call: vi.fn() }))

const supportsCapability = vi.hoisted(() => vi.fn())

vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: rpc.call,
  runtimeEnvironmentSupportsCapability: supportsCapability
}))

import { GITLAB_TASK_FETCH_CONCURRENCY } from './task-page-gitlab-pages'
import { useTaskPageGitLabLoading } from './use-task-page-gitlab-loading'

const serverRepo: Repo = {
  id: 'server-repo',
  path: '/srv/app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 1,
  executionHostId: 'runtime:build-box'
}
const glListIssues = vi.fn()

beforeEach(() => {
  rpc.call.mockReset().mockResolvedValue({ items: [{ id: 'i1', updatedAt: '2026-10-01' }] })
  supportsCapability.mockReset().mockResolvedValue(true)
  glListIssues.mockReset().mockRejectedValue(new Error('Access denied: unknown repository path'))
  Object.assign(window, { api: { gl: { listIssues: glListIssues } } })
})

afterEach(cleanup)

describe('useTaskPageGitLabLoading', () => {
  it('lists a server-owned repo on its server (#14603)', async () => {
    const setGitlabItems = vi.fn()
    const setGitlabError = vi.fn()
    renderHook(() =>
      useTaskPageGitLabLoading({
        selectedRepos: [serverRepo],
        selectedReposKey: 'server-repo',
        primaryRepo: serverRepo,
        taskSource: 'gitlab',
        setGitlabItems,
        setGitlabLoading: vi.fn(),
        setGitlabError,
        gitlabRefreshNonce: 0,
        gitlabView: 'issues',
        setGitlabTodos: vi.fn(),
        setGitlabTodosLoading: vi.fn(),
        setGitlabTodosFailed: vi.fn(),
        activeGitlabFilter: 'opened',
        gitlabMRInvolvement: null,
        gitlabItems: [],
        gitlabError: null,
        gitlabLoading: false,
        displayedGitLabItems: [],
        gitlabListQueryKey: null,
        setGitlabListQueryKey: vi.fn()
      })
    )

    await waitFor(() => expect(setGitlabItems).toHaveBeenCalled())
    expect(glListIssues).not.toHaveBeenCalled()
    expect(rpc.call).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'build-box' },
      'gitlab.listIssues',
      expect.objectContaining({ repo: 'id:server-repo', state: 'opened' }),
      expect.anything()
    )
    expect(setGitlabItems).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: 'i1', repoId: 'server-repo' })
    ])
    expect(setGitlabError).not.toHaveBeenCalledWith(expect.stringContaining('Access denied'))
  })

  function manyServerRepos(count: number): Repo[] {
    return Array.from({ length: count }, (_, i) => ({
      ...serverRepo,
      id: `server-repo-${i}`,
      path: `/srv/app-${i}`,
      displayName: `app-${i}`
    }))
  }

  function renderIssuesHook(repos: Repo[], setGitlabItems = vi.fn()) {
    return renderHook(() =>
      useTaskPageGitLabLoading({
        selectedRepos: repos,
        selectedReposKey: repos.map((repo) => repo.id).join(','),
        primaryRepo: repos[0],
        taskSource: 'gitlab',
        setGitlabItems,
        setGitlabLoading: vi.fn(),
        setGitlabError: vi.fn(),
        gitlabRefreshNonce: 0,
        gitlabView: 'issues',
        setGitlabTodos: vi.fn(),
        setGitlabTodosLoading: vi.fn(),
        setGitlabTodosFailed: vi.fn(),
        activeGitlabFilter: 'opened',
        gitlabMRInvolvement: null,
        gitlabItems: [],
        gitlabError: null,
        gitlabLoading: false,
        displayedGitLabItems: [],
        gitlabListQueryKey: null,
        setGitlabListQueryKey: vi.fn()
      })
    )
  }

  it('bounds concurrent per-repo GitLab calls for large all-projects selections (#30133)', async () => {
    const repos = manyServerRepos(20)
    let inFlight = 0
    let maxInFlight = 0
    rpc.call.mockImplementation(async (_target, _method, params: { repo: string }) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 0))
      inFlight -= 1
      return { items: [{ id: `item-${params.repo}`, updatedAt: '2026-10-01' }] }
    })
    const setGitlabItems = vi.fn()

    renderIssuesHook(repos, setGitlabItems)

    await waitFor(() => expect(setGitlabItems).toHaveBeenCalled())
    expect(rpc.call).toHaveBeenCalledTimes(repos.length)
    expect(maxInFlight).toBe(GITLAB_TASK_FETCH_CONCURRENCY)
    expect(setGitlabItems.mock.lastCall?.[0]).toHaveLength(repos.length)
    expect(setGitlabItems).toHaveBeenLastCalledWith(
      expect.arrayContaining(repos.map((repo) => expect.objectContaining({ repoId: repo.id })))
    )
  })

  it("stamps each twin row's items with the host that returned them", async () => {
    const twinOnOtherServer: Repo = { ...serverRepo, executionHostId: 'runtime:other-box' }
    rpc.call.mockImplementation(async (target: { environmentId: string }) => ({
      items: [{ id: `issue-on-${target.environmentId}`, updatedAt: '2026-10-01' }]
    }))
    const setGitlabItems = vi.fn()

    renderIssuesHook([serverRepo, twinOnOtherServer], setGitlabItems)

    await waitFor(() => expect(setGitlabItems).toHaveBeenCalled())
    expect(setGitlabItems.mock.lastCall?.[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'issue-on-build-box',
          repoId: 'server-repo',
          repoHostId: 'runtime:build-box'
        }),
        expect.objectContaining({
          id: 'issue-on-other-box',
          repoId: 'server-repo',
          repoHostId: 'runtime:other-box'
        })
      ])
    )
  })

  it('stops starting GitLab calls once the selection goes stale (#30133)', async () => {
    const repos = manyServerRepos(20)
    const pending: (() => void)[] = []
    rpc.call.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve({ items: [] }))
        })
    )
    const setGitlabItems = vi.fn()

    const { unmount } = renderIssuesHook(repos, setGitlabItems)

    await waitFor(() => expect(rpc.call).toHaveBeenCalledTimes(GITLAB_TASK_FETCH_CONCURRENCY))
    unmount()
    for (const resolve of pending.splice(0)) {
      resolve()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(rpc.call).toHaveBeenCalledTimes(GITLAB_TASK_FETCH_CONCURRENCY)
    expect(setGitlabItems).not.toHaveBeenCalled()
  })

  function renderMergeRequestsHook(
    involvement: GitLabMRInvolvement | null,
    setGitlabError = vi.fn()
  ) {
    return renderHook(() =>
      useTaskPageGitLabLoading({
        selectedRepos: [serverRepo],
        selectedReposKey: 'server-repo',
        primaryRepo: serverRepo,
        taskSource: 'gitlab',
        setGitlabItems: vi.fn(),
        setGitlabLoading: vi.fn(),
        setGitlabError,
        gitlabRefreshNonce: 0,
        gitlabView: 'mrs',
        setGitlabTodos: vi.fn(),
        setGitlabTodosLoading: vi.fn(),
        setGitlabTodosFailed: vi.fn(),
        activeGitlabFilter: 'opened',
        gitlabMRInvolvement: involvement,
        gitlabItems: [],
        gitlabError: null,
        gitlabLoading: false,
        displayedGitLabItems: [],
        gitlabListQueryKey: null,
        setGitlabListQueryKey: vi.fn()
      })
    )
  }

  it("asks the server for the signed-in user's merge requests when a who chip is lit", async () => {
    renderMergeRequestsHook('reviewing')

    await waitFor(() =>
      expect(rpc.call).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'build-box' },
        'gitlab.listMRs',
        expect.objectContaining({ involvement: 'reviewing' }),
        expect.anything()
      )
    )
  })

  it('loads a full MR page without total counts and stops after the exhaustion probe', async () => {
    const first = Array.from({ length: 50 }, (_, i) => ({ id: `mr-${i}`, updatedAt: '' }))
    rpc.call
      .mockResolvedValueOnce({ items: first, page: 1, totalCount: 0, totalPages: 2 })
      .mockResolvedValueOnce({ items: [], page: 2, totalCount: 0, totalPages: 2 })
    const { result } = renderMergeRequestsHook(null)
    await waitFor(() => expect(result.current.gitlabHasMore).toBe(true))
    await act(() => result.current.loadMoreGitLabItems())
    expect(rpc.call.mock.lastCall?.[2]).toMatchObject({ page: 2 })
    expect(result.current.gitlabHasMore).toBe(false)
  })

  it('refuses a who filter on a server that would drop it instead of listing everyone', async () => {
    supportsCapability.mockResolvedValue(false)
    const setGitlabError = vi.fn()

    renderMergeRequestsHook('authored', setGitlabError)

    await waitFor(() =>
      expect(setGitlabError).toHaveBeenCalledWith(expect.stringContaining('newer Quirky server'))
    )
    expect(rpc.call).not.toHaveBeenCalledWith(
      expect.anything(),
      'gitlab.listMRs',
      expect.anything(),
      expect.anything()
    )
  })

  it('shows a retry on failed todos and the empty state after a successful retry', async () => {
    rpc.call.mockRejectedValueOnce(new Error('not signed in')).mockResolvedValueOnce([])
    const listState = {
      selectedRepos: [serverRepo],
      selectedReposKey: 'server-repo',
      primaryRepo: serverRepo,
      taskSource: 'gitlab' as const,
      gitlabView: 'todos' as const,
      activeGitlabFilter: 'opened' as const,
      gitlabMRInvolvement: null,
      gitlabItems: [],
      gitlabError: null,
      gitlabLoading: false,
      displayedGitLabItems: [],
      gitlabListQueryKey: null,
      setGitlabItems: vi.fn(),
      setGitlabLoading: vi.fn(),
      setGitlabError: vi.fn(),
      setGitlabListQueryKey: vi.fn()
    }
    function TodoView(): React.JSX.Element {
      const [gitlabTodos, setGitlabTodos] = useState<GitLabTodo[]>([])
      const [gitlabTodosLoading, setGitlabTodosLoading] = useState(false)
      const [gitlabTodosFailed, setGitlabTodosFailed] = useState(false)
      const [gitlabRefreshNonce, setGitlabRefreshNonce] = useState(0)
      const model = useTaskPageGitLabLoading({
        ...listState,
        gitlabTodos,
        setGitlabTodos,
        gitlabTodosLoading,
        setGitlabTodosLoading,
        gitlabTodosFailed,
        setGitlabTodosFailed,
        gitlabRefreshNonce,
        setGitlabRefreshNonce
      })
      return <TaskPageGitLabTodoList model={model} />
    }

    render(<TodoView />)
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load GitLab todos.')
    expect(screen.queryByText(/caught up/i)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText(/caught up/i)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
