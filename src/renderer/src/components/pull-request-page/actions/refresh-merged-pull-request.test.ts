import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repo-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host'
import { createGlobalSettingsFixture } from '../../../../../shared/global-settings-test-fixture'
import { getGitHubPRCacheKey } from '../../../../../shared/github/github-cache-key'
import {
  createTestStore,
  githubSourceContext,
  makePR,
  mockApi,
  resetRemoteRuntimeMocks,
  runtimeEnvironmentCall
} from '@/store/slices/github-slice-test-harness'
import { persistGitHubCacheChanges } from '@/store/github/cache-persistence'
import { refreshMergedPullRequest } from './refresh-merged-pull-request'

const item: GitHubWorkItem = {
  id: 'pr:7',
  repoId: 'repo-1',
  type: 'pr',
  number: 7,
  title: 'Shopping mode',
  state: 'open',
  branchName: 'feature/shopping',
  url: 'https://github.com/acme/shop/pull/7',
  labels: [],
  updatedAt: '',
  author: null
}
const baseRepo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'Shop',
  badgeColor: '',
  addedAt: 1,
  kind: 'git'
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  resetRemoteRuntimeMocks()
  mockApi.gh.refreshPRNow.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
})

it.each([
  { name: 'local', repo: baseRepo, target: { kind: 'local' } },
  {
    name: 'SSH',
    repo: { ...baseRepo, connectionId: 'ssh-1' },
    target: { kind: 'local' }
  },
  {
    name: 'runtime',
    repo: { ...baseRepo, executionHostId: 'runtime:server-1' },
    target: { kind: 'environment', environmentId: 'server-1' }
  }
] satisfies { name: string; repo: Repo; target: RuntimeClientTarget }[])(
  'refreshes and persists the merged PR and its branch aliases on $name without an active worktree',
  async ({ repo, target }) => {
    const store = createTestStore()
    const hostId = getRepoExecutionHostId(repo)
    const keyFor = (branch: string) =>
      getGitHubPRCacheKey(
        repo.path,
        repo.id,
        branch,
        null,
        repo.connectionId,
        repo.executionHostId,
        true
      )
    const openPR = makePR({
      number: item.number,
      url: item.url,
      checksStatus: 'success',
      mergeable: 'MERGEABLE'
    })
    const mergedPR = { ...openPR, state: 'merged' as const }
    const headKey = keyFor('feature/shopping')
    const aliasKey = keyFor('shopping-workspace')
    const otherRepoKey = keyFor('other-repository-pr')
    const otherHostKey = `runtime:other-server::${repo.id}::other-host-branch`
    store.setState({
      repos: [repo, { ...baseRepo, executionHostId: 'runtime:other-server' }],
      activeWorktreeId: null,
      worktreesByRepo: {},
      settings: createGlobalSettingsFixture({
        activeRuntimeEnvironmentId: 'unrelated-focused-server'
      }),
      prCache: {
        [headKey]: { data: openPR, fetchedAt: Date.now() },
        [aliasKey]: { data: openPR, fetchedAt: Date.now() },
        [otherRepoKey]: {
          data: { ...openPR, url: 'https://github.com/other/shop/pull/7' },
          fetchedAt: 1
        },
        [otherHostKey]: { data: openPR, fetchedAt: 1 }
      }
    })
    const outcome = { kind: 'found', pr: mergedPR, fetchedAt: Date.now() + 1 }
    mockApi.gh.refreshPRNow.mockResolvedValue(outcome)
    runtimeEnvironmentCall.mockResolvedValue({
      id: 'refresh',
      ok: true,
      result: outcome,
      _meta: { runtimeId: 'server-1' }
    })
    persistGitHubCacheChanges(store)

    await refreshMergedPullRequest(store.getState(), {
      item,
      repoId: repo.id,
      sourceContext: githubSourceContext(hostId, repo.id),
      mergeTarget: target
    })
    await vi.advanceTimersByTimeAsync(1_000)

    expect(store.getState().prCache[headKey]?.data?.state).toBe('merged')
    expect(store.getState().prCache[aliasKey]?.data?.state).toBe('merged')
    expect(store.getState().prCache[otherRepoKey]?.data?.state).toBe('open')
    expect(store.getState().prCache[otherHostKey]?.data?.state).toBe('open')
    expect(mockApi.cache.setGitHub).toHaveBeenLastCalledWith({
      cache: { pr: store.getState().prCache, issue: store.getState().issueCache }
    })
    if (target.kind === 'environment') {
      expect(mockApi.gh.refreshPRNow).not.toHaveBeenCalled()
      expect(runtimeEnvironmentCall).toHaveBeenCalledWith(
        expect.objectContaining({
          selector: 'server-1',
          method: 'github.prForBranch',
          params: expect.objectContaining({ fallbackPRNumber: 7, acceptMergedFallbackPR: true })
        })
      )
    } else {
      expect(runtimeEnvironmentCall).not.toHaveBeenCalled()
      expect(mockApi.gh.refreshPRNow).toHaveBeenCalledWith(
        expect.objectContaining({
          candidate: expect.objectContaining({
            connectionId: repo.connectionId ?? null,
            fallbackPRNumber: 7
          })
        })
      )
    }
  }
)

it('supersedes a pre-merge refresh and ignores its late open-PR result', async () => {
  const store = createTestStore()
  const openPR = makePR({ number: item.number, url: item.url })
  const mergedPR = { ...openPR, state: 'merged' as const }
  const key = `${baseRepo.id}::${item.branchName}`
  store.setState({
    repos: [baseRepo],
    worktreesByRepo: {},
    prCache: { [key]: { data: openPR, fetchedAt: 1 } }
  })
  const previous = Promise.withResolvers<{
    kind: 'found'
    pr: typeof openPR
    fetchedAt: number
  }>()
  mockApi.gh.refreshPRNow.mockReturnValueOnce(previous.promise).mockResolvedValueOnce({
    kind: 'found',
    pr: mergedPR,
    fetchedAt: 3
  })
  const beforeMerge = store.getState().fetchPRForBranch(baseRepo.path, 'feature/shopping', {
    force: true,
    repoId: baseRepo.id,
    fallbackPRNumber: item.number
  })

  await refreshMergedPullRequest(store.getState(), {
    item,
    repoId: baseRepo.id,
    mergeTarget: { kind: 'local' }
  })
  expect(store.getState().prCache[key]?.data?.state).toBe('merged')
  previous.resolve({ kind: 'found', pr: openPR, fetchedAt: 2 })
  await beforeMerge
  expect(store.getState().prCache[key]?.data?.state).toBe('merged')
})

it('does not guess between hosts or try to refresh a plain folder as git', async () => {
  const store = createTestStore()
  store.setState({
    repos: [baseRepo, { ...baseRepo, executionHostId: 'runtime:server-1' }]
  })
  const args = { item, repoId: baseRepo.id, mergeTarget: { kind: 'local' } as const }
  await refreshMergedPullRequest(store.getState(), args)
  store.setState({ repos: [{ ...baseRepo, kind: 'folder' }] })
  await refreshMergedPullRequest(store.getState(), args)
  expect(mockApi.gh.refreshPRNow).not.toHaveBeenCalled()
  expect(runtimeEnvironmentCall).not.toHaveBeenCalled()
})
