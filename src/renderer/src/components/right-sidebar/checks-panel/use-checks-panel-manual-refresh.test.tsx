// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '@/runtime/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import type * as HostedReviewCardRefresh from '@/store/slices/hosted-review-card-refresh'

const refresh = vi.hoisted(() => ({ calls: [] as string[] }))

vi.mock('@/store/slices/hosted-review-card-refresh', async (importOriginal) => {
  const original = await importOriginal<typeof HostedReviewCardRefresh>()
  return {
    ...original,
    refreshHostedReviewCard: vi.fn(async () => {
      refresh.calls.push('hosted-review')
      return null
    })
  }
})

import { useChecksPanelManualRefresh } from './use-checks-panel-manual-refresh'

type RefreshInput = Parameters<typeof useChecksPanelManualRefresh>[0]

afterEach(() => {
  cleanup()
  refresh.calls.length = 0
  useAppStore.setState({ repos: [], prCache: {} })
  clearRuntimeCompatibilityCacheForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useChecksPanelManualRefresh', () => {
  function makeInput(): RefreshInput {
    const refreshedPR = {
      number: 42,
      state: 'open',
      title: 'Current review',
      headSha: 'head-2',
      prRepo: { owner: 'quirky', repo: 'app', host: 'github.com' }
    } as NonNullable<RefreshInput['pr']>
    const setChecksLoading: RefreshInput['setChecksLoading'] = vi.fn((loading) => {
      refresh.calls.push(`checks-loading:${String(loading)}`)
    })
    const setCommentsLoading: RefreshInput['setCommentsLoading'] = vi.fn((loading) => {
      refresh.calls.push(`comments-loading:${String(loading)}`)
    })
    return {
      activeConnectionId: null,
      activeGitLabReview: null,
      activeWorktreeId: null,
      activeWorktreePath: null,
      activeWorktreePushTarget: null,
      asyncResultKeyRef: { current: 'cache::main::42' },
      branch: 'main',
      expireGitHubPRRefreshState: vi.fn(),
      fallbackGitHubPRNumber: null,
      fetchGitLabDetails: vi.fn(),
      fetchHostedReviewForBranch: vi.fn(),
      fetchPRChecks: vi.fn(async () => {
        refresh.calls.push('checks')
        return []
      }),
      fetchPRComments: vi.fn(async () => {
        refresh.calls.push('comments')
        return []
      }),
      fetchPRForBranch: vi.fn(async () => {
        refresh.calls.push('review')
        return refreshedPR
      }),
      gitStatusSnapshot: null,
      isCurrentAsyncResult: () => true,
      isFolder: false,
      isGitLabReviewContext: false,
      linkedGitLabMR: null,
      linkedPR: null,
      ownerTarget: { kind: 'local' },
      panelContextKey: 'repo-1::worktree-1::main',
      panelContextKeyRef: { current: 'repo-1::worktree-1::main' },
      pollIntervalRef: { current: 30_000 },
      pr: refreshedPR,
      prCacheKey: 'cache',
      prNumber: 42,
      prevChecksRef: { current: '' },
      refreshInFlightRef: { current: false },
      refreshRequestKeyRef: { current: '' },
      repo: { id: 'repo-1', path: '/workspace/repo' } as NonNullable<RefreshInput['repo']>,
      setChecks: vi.fn(),
      setChecksError: vi.fn(),
      setChecksLoading,
      setComments: vi.fn(),
      setCommentsError: vi.fn(),
      setCommentsLoading,
      setEligibilityRefreshNonce: vi.fn(),
      setGitStatusSnapshot: vi.fn(),
      setIsRefreshing: vi.fn((loading) => {
        refresh.calls.push(`refreshing:${String(loading)}`)
      }),
      updateWorktreeGitIdentity: vi.fn()
    }
  }

  it('refreshes review identity before starting checks and comments, then clears loading', async () => {
    const input = makeInput()
    const { result } = renderHook(() => useChecksPanelManualRefresh(input))

    await act(async () => result.current.handleRefresh())

    expect(refresh.calls).toEqual([
      'refreshing:true',
      'review',
      'hosted-review',
      'checks',
      'checks-loading:true',
      'comments-loading:true',
      'comments',
      'checks-loading:false',
      'comments-loading:false',
      'refreshing:false'
    ])
    expect(input.fetchPRForBranch).toHaveBeenCalledWith('/workspace/repo', 'main', {
      force: true,
      repoId: 'repo-1',
      repoOwnerExecutionHostId: 'local',
      worktreeId: undefined,
      linkedPRNumber: null,
      fallbackPRNumber: null,
      reason: 'manual'
    })
  })

  it('reports a failed checks read and keeps the checks already shown', async () => {
    const input = makeInput()
    useAppStore.setState({ repos: input.repo ? [input.repo] : [] })
    vi.stubGlobal('api', {
      runtime: localRuntimeApi({
        'github.prChecks': () => {
          throw new Error('error connecting to api.github.com')
        }
      })
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    input.fetchPRChecks = useAppStore.getState().fetchPRChecks
    const { result } = renderHook(() => useChecksPanelManualRefresh(input))

    await act(async () => result.current.handleRefresh())

    expect(input.setChecksError).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('error connecting to api.github.com')
    )
    expect(input.setChecks).not.toHaveBeenCalled()
    expect(input.setChecksLoading).toHaveBeenLastCalledWith(false)
  })

  it('reports failed comments beside refreshed checks and keeps the comments shown', async () => {
    const input = makeInput()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    input.fetchPRComments = vi.fn().mockRejectedValue(new Error('comments offline'))
    const { result } = renderHook(() => useChecksPanelManualRefresh(input))

    await act(async () => result.current.handleRefresh())

    expect(input.setCommentsError).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('comments offline')
    )
    expect(input.setComments).not.toHaveBeenCalled()
    expect(input.setCommentsLoading).toHaveBeenLastCalledWith(false)
    expect(input.setChecks).toHaveBeenCalledOnce()
    expect(input.setChecksError).not.toHaveBeenCalled()
  })

  it('reports each error when checks and comments both fail, then loads both on retry', async () => {
    const input = makeInput()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    input.fetchPRChecks = vi
      .fn()
      .mockRejectedValueOnce(new Error('checks offline'))
      .mockResolvedValue([])
    input.fetchPRComments = vi
      .fn()
      .mockRejectedValueOnce(new Error('comments offline'))
      .mockResolvedValue([])
    const { result } = renderHook(() => useChecksPanelManualRefresh(input))

    await act(async () => result.current.handleRefresh())

    expect(input.setChecksError).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('checks offline')
    )
    expect(input.setCommentsError).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('comments offline')
    )
    expect(input.setChecks).not.toHaveBeenCalled()
    expect(input.setComments).not.toHaveBeenCalled()
    expect(input.setChecksLoading).toHaveBeenLastCalledWith(false)
    expect(input.setCommentsLoading).toHaveBeenLastCalledWith(false)

    await act(async () => result.current.handleRefresh())

    expect(input.setChecks).toHaveBeenCalledOnce()
    expect(input.setComments).toHaveBeenCalledOnce()
  })

  it('ignores failures that arrive after the panel moved to another PR', async () => {
    const input = makeInput()
    input.isCurrentAsyncResult = (requestKey) => requestKey === input.asyncResultKeyRef.current
    input.fetchPRChecks = vi.fn().mockRejectedValue(new Error('checks offline'))
    input.fetchPRComments = vi.fn(async () => {
      input.asyncResultKeyRef.current = 'cache::main::43'
      throw new Error('comments offline')
    })
    const { result } = renderHook(() => useChecksPanelManualRefresh(input))

    await act(async () => result.current.handleRefresh())

    expect(input.setChecksError).not.toHaveBeenCalled()
    expect(input.setCommentsError).not.toHaveBeenCalled()
  })

  describe('on a paired server', () => {
    function makePairedServerInput(
      answer: (args: RuntimeEnvironmentCallRequest) => Promise<unknown>
    ): RefreshInput {
      const input = makeInput()
      const repo = {
        ...input.repo,
        executionHostId: 'runtime:env-1'
      } as NonNullable<RefreshInput['repo']>
      const prCacheKey = 'runtime:env-1::repo-1::main'
      useAppStore.setState({
        repos: [repo],
        prCache: { [prCacheKey]: { data: input.pr, fetchedAt: 1 } }
      })
      vi.stubGlobal('api', { runtimeEnvironments: { call: vi.fn(answer) } })
      const { fetchPRForBranch, fetchPRChecks } = useAppStore.getState()
      return { ...input, repo, prCacheKey, fetchPRForBranch, fetchPRChecks }
    }

    it('reports an unreachable server and keeps the checks already shown', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const input = makePairedServerInput(() => Promise.reject(new Error('server unreachable')))
      const { result } = renderHook(() => useChecksPanelManualRefresh(input))

      await act(async () => result.current.handleRefresh())

      expect(input.setChecksError).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('server unreachable')
      )
      expect(input.setChecks).not.toHaveBeenCalled()
      expect(input.setChecksLoading).toHaveBeenLastCalledWith(false)
    })

    it('clears the checks when the server answers that the branch has no PR', async () => {
      const input = makePairedServerInput(async (args) => {
        return (
          createCompatibleRuntimeStatusResponseIfNeeded(args) ?? {
            id: 'pr',
            ok: true,
            result: { kind: 'no-pr', fetchedAt: Date.now() },
            _meta: { runtimeId: 'remote-runtime' }
          }
        )
      })
      const { result } = renderHook(() => useChecksPanelManualRefresh(input))

      await act(async () => result.current.handleRefresh())

      expect(input.setChecks).toHaveBeenCalledExactlyOnceWith([])
      expect(input.setChecksError).not.toHaveBeenCalled()
    })
  })
})
