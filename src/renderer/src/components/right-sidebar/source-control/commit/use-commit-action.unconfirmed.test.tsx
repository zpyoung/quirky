// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '@/runtime/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from '@/runtime/runtime-rpc-client'

vi.mock('@/lib/connection-context', () => ({ getConnectionId: () => undefined }))

import { useSourceControlCommitAction } from './use-commit-action'

const originalApi = window.api

beforeEach(() => {
  clearRuntimeCompatibilityCacheForTests()
  Object.assign(window, {
    api: {
      runtimeEnvironments: {
        call: async (args: RuntimeEnvironmentCallRequest) =>
          createCompatibleRuntimeStatusResponseIfNeeded(args) ?? {
            id: 'rpc-1',
            ok: false,
            error: {
              code: 'runtime_timeout',
              message: 'Timed out waiting for the remote Quirky runtime to respond.'
            },
            _meta: { runtimeId: 'remote-runtime' }
          }
      }
    }
  })
})

afterEach(() => {
  Object.assign(window, { api: originalApi })
})

it('says a commit the host never answered is unconfirmed and re-reads the branch', async () => {
  const setCommitErrorForWorktree = vi.fn<(worktreeId: string, message: string | null) => void>()
  const refreshStatus = vi.fn(async () => {})
  const refreshHistory = vi.fn(async () => {})
  const { result } = renderHook(() =>
    useSourceControlCommitAction({
      activeRepoTarget: { kind: 'environment', environmentId: 'env-1' },
      activeWorktree: null,
      activeWorktreeId: 'wt-1',
      beginGitBranchCompareRequest: () => {},
      commitInFlightRef: { current: {} },
      commitMessage: 'feat: test',
      compareBaseRef: null,
      refreshActiveGitStatusAfterMutation: refreshStatus,
      refreshBranchCompareRef: { current: async () => {} },
      refreshGitHistoryRef: { current: refreshHistory },
      setCommitErrorForWorktree,
      setCommitInFlightByWorktree: () => {},
      stagedCount: 1,
      unresolvedConflictCount: 0,
      updateCommitDrafts: () => {},
      worktreePath: '/repo'
    })
  )

  await act(async () => {
    expect(await result.current.handleCommit()).toBe(false)
  })

  expect(setCommitErrorForWorktree).toHaveBeenLastCalledWith(
    'wt-1',
    expect.stringContaining('has not confirmed this commit')
  )
  expect(refreshStatus).toHaveBeenCalledOnce()
  expect(refreshHistory).toHaveBeenCalledOnce()
})
