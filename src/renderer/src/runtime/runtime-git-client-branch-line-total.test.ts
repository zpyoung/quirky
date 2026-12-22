import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRuntimeGitStatus } from './runtime-git-status-client'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from './runtime-compatibility-test-fixture'
import { localRuntimeApi } from './local-runtime-call.test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from './runtime-rpc-client'

const MERGE_BASE = '1f3c0d9a5b6e7f8091a2b3c4d5e6f708192a3b4c'
const TARGETS = [
  { host: 'this machine', target: { kind: 'local' as const } },
  { host: 'a paired host', target: { kind: 'environment' as const, environmentId: 'env-1' } }
]

const gitStatus = vi.fn()

beforeEach(() => {
  clearRuntimeCompatibilityCacheForTests()
  gitStatus.mockReset()
  gitStatus.mockReturnValue({ entries: [], conflictOperation: 'unknown' })
  vi.stubGlobal('window', {
    api: {
      runtime: localRuntimeApi({ 'git.status': gitStatus }),
      runtimeEnvironments: {
        call: async (args: RuntimeEnvironmentCallRequest) =>
          createCompatibleRuntimeStatusResponseIfNeeded(args) ?? {
            id: 'rpc-1',
            ok: true,
            result: gitStatus(args.params),
            _meta: { runtimeId: 'remote-runtime' }
          }
      }
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('branch line total merge base on git status requests', () => {
  // Why: an old server must see the exact params it already understands, and a hidden chip must not cost a diff.
  it.each(TARGETS)(
    'sends $host the merge base only when the chip asked for it',
    async ({ target }) => {
      const context = { target, worktreeId: 'wt-1', worktreePath: '/repo' }

      await getRuntimeGitStatus(context, { branchLineTotalMergeBase: MERGE_BASE })
      await getRuntimeGitStatus(context, {})
      await getRuntimeGitStatus(context)

      expect(gitStatus.mock.calls).toStrictEqual([
        [{ worktree: 'id:wt-1', branchLineTotalMergeBase: MERGE_BASE }],
        [{ worktree: 'id:wt-1' }],
        [{ worktree: 'id:wt-1' }]
      ])
    }
  )

  it.each(TARGETS)(
    'keeps the merge base alongside reuse and cache-bypass flags for $host',
    async ({ target }) => {
      await getRuntimeGitStatus(
        { target, worktreeId: 'wt-1', worktreePath: '/repo' },
        {
          reuseLineStats: true,
          bypassEffectiveUpstreamNegativeCache: true,
          branchLineTotalMergeBase: MERGE_BASE
        }
      )

      expect(gitStatus).toHaveBeenCalledWith({
        worktree: 'id:wt-1',
        bypassEffectiveUpstreamNegativeCache: true,
        reuseLineStats: true,
        branchLineTotalMergeBase: MERGE_BASE
      })
    }
  )
})
