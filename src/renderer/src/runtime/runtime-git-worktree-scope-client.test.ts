import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GIT_STAGE_WORKTREE_SCOPE_UNSUPPORTED_MESSAGE } from '../../../shared/git-stage-worktree-scope'

const mocks = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))

vi.mock('./runtime-rpc-client', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  callRuntimeRpc: mocks.callRuntimeRpc
}))

import { stageRuntimeGitWorktreeScope } from './runtime-git-working-tree-client'

const REMOTE = {
  target: { kind: 'environment' as const, environmentId: 'env-1' },
  worktreeId: 'wt-1',
  worktreePath: '/repo'
}

beforeEach(() => {
  mocks.callRuntimeRpc.mockReset()
})

describe('stageRuntimeGitWorktreeScope', () => {
  it.each([
    { host: 'this machine', target: { kind: 'local' as const } },
    { host: 'a paired host', target: REMOTE.target }
  ])(
    'sends $host no paths, so an older runtime that strips the scope stages nothing',
    async ({ target }) => {
      mocks.callRuntimeRpc.mockResolvedValue({ ok: true, stagedScope: 'all' })

      await stageRuntimeGitWorktreeScope({ ...REMOTE, target }, 'all')

      expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
        target,
        'git.bulkStage',
        { worktree: 'id:wt-1', filePaths: [], scope: 'all' },
        { timeoutMs: 15_000 }
      )
    }
  )

  it('rejects a reply from an older runtime that carries no receipt', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ ok: true })

    await expect(stageRuntimeGitWorktreeScope(REMOTE, 'all')).rejects.toThrow(
      GIT_STAGE_WORKTREE_SCOPE_UNSUPPORTED_MESSAGE
    )
  })
})
