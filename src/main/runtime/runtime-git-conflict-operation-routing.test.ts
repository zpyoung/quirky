import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GitStatusModule from '../git/status'

const detectConflictOperationMock = vi.hoisted(() => vi.fn())

vi.mock('../git/status', async () => ({
  ...(await vi.importActual<typeof GitStatusModule>('../git/status')),
  detectConflictOperation: detectConflictOperationMock
}))

import { RuntimeGitStatusCommands } from './runtime-git-status-commands'

describe('getRuntimeGitConflictOperation', () => {
  beforeEach(() => {
    detectConflictOperationMock.mockReset()
    detectConflictOperationMock.mockResolvedValue('merge')
  })

  it("probes the local target's worktree", async () => {
    const commands = new RuntimeGitStatusCommands({
      resolveRuntimeGitTarget: async () => ({
        worktree: { path: '/home/me/repo/feature' },
        executionHostId: 'local',
        localGitOptions: {}
      })
    } as never)

    await expect(commands.getRuntimeGitConflictOperation('id:wt-1')).resolves.toBe('merge')

    expect(detectConflictOperationMock).toHaveBeenCalledWith('/home/me/repo/feature')
  })
})
