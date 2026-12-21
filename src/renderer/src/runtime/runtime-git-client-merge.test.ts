import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from './runtime-compatibility-test-fixture'
import { localRuntimeApi } from './local-runtime-call.test-fixture'
import { abortRuntimeGitMerge, abortRuntimeGitRebase } from './runtime-git-sync-client'
import { clearRuntimeCompatibilityCacheForTests } from './runtime-rpc-client'

const answer = vi.fn<(method: string, params: unknown) => unknown>()

beforeEach(() => {
  clearRuntimeCompatibilityCacheForTests()
  answer.mockReset()
  vi.stubGlobal('window', {
    api: {
      runtime: localRuntimeApi({
        'git.abortMerge': (params: unknown) => answer('git.abortMerge', params),
        'git.abortRebase': (params: unknown) => answer('git.abortRebase', params)
      }),
      runtimeEnvironments: {
        call: async (args: RuntimeEnvironmentCallRequest) =>
          createCompatibleRuntimeStatusResponseIfNeeded(args) ?? {
            id: 'rpc-1',
            ok: true,
            result: answer(args.method, args.params),
            _meta: { runtimeId: 'remote-runtime' }
          }
      }
    }
  })
})

describe('runtime git client merge operations', () => {
  it.each([
    { host: 'this machine', target: { kind: 'local' as const } },
    { host: 'a paired host', target: { kind: 'environment' as const, environmentId: 'env-1' } }
  ])('aborts a merge or rebase on $host', async ({ target }) => {
    const context = { target, worktreeId: 'wt-1', worktreePath: '/repo' }

    await abortRuntimeGitMerge(context)
    await abortRuntimeGitRebase(context)

    expect(answer.mock.calls).toEqual([
      ['git.abortMerge', { worktree: 'id:wt-1' }],
      ['git.abortRebase', { worktree: 'id:wt-1' }]
    ])
  })
})
