import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitPushTarget } from '../../shared/worktree/types'
import type { Repo } from '../../shared/repo-types'
import type { Store } from '../persistence'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'

const { materializeLocalMock } = vi.hoisted(() => ({
  materializeLocalMock: vi.fn()
}))
vi.mock('../ipc/worktree-remote', () => ({
  materializeWorktreePushTargetRemote: materializeLocalMock
}))

import { triggerTerminalSpawnPushTargetMaterialization } from './runtime-terminal-spawn-push-target-materialization'

const WORKTREE_PATH = '/repo/worktree'
const FORK_URL = 'git@github.com:contributor/quirky.git'
const REPO_ID = 'repo-1'
const STORE = {} as Store
const LOCAL_REPO = { id: REPO_ID, path: '/repo', connectionId: null } as unknown as Repo
const SSH_REPO = { id: REPO_ID, path: '/repo', connectionId: 'conn-1' } as unknown as Repo

function forkTarget(overrides: Partial<GitPushTarget> = {}): GitPushTarget {
  return {
    remoteName: 'pr-contributor-quirky',
    branchName: 'contributor/fix',
    remoteUrl: FORK_URL,
    ...overrides
  }
}

// Flush the fire-and-forget microtask queue so assertions see the dispatched call.
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('triggerTerminalSpawnPushTargetMaterialization', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    materializeLocalMock.mockReset().mockResolvedValue(undefined)
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('is a no-op when there is no push target', () => {
    triggerTerminalSpawnPushTargetMaterialization(WORKTREE_PATH, undefined, LOCAL_REPO, STORE)
    expect(materializeLocalMock).not.toHaveBeenCalled()
  })

  it('is a no-op for a same-repo push target with no remoteUrl', () => {
    triggerTerminalSpawnPushTargetMaterialization(
      WORKTREE_PATH,
      forkTarget({ remoteUrl: undefined }),
      LOCAL_REPO,
      STORE
    )
    expect(materializeLocalMock).not.toHaveBeenCalled()
  })

  it('is a no-op when the target already reports remoteCreated', () => {
    triggerTerminalSpawnPushTargetMaterialization(
      WORKTREE_PATH,
      forkTarget({ remoteCreated: true }),
      LOCAL_REPO,
      STORE
    )
    expect(materializeLocalMock).not.toHaveBeenCalled()
  })

  it('is a no-op for an SSH repo, never materializing on this machine', () => {
    triggerTerminalSpawnPushTargetMaterialization(WORKTREE_PATH, forkTarget(), SSH_REPO, STORE)
    // A row stamped with a remote host but no connection id is just as remote.
    const stampedOnly: Repo = { ...LOCAL_REPO, executionHostId: 'ssh:box' }
    triggerTerminalSpawnPushTargetMaterialization(WORKTREE_PATH, forkTarget(), stampedOnly, STORE)
    expect(materializeLocalMock).not.toHaveBeenCalled()
  })

  it("records on a server's own runtime-stamped row, whose git runs here", () => {
    const serverRow: Repo = { ...LOCAL_REPO, executionHostId: 'runtime:env-1' }
    triggerTerminalSpawnPushTargetMaterialization(
      WORKTREE_PATH,
      forkTarget(),
      serverRow,
      STORE,
      REPO_ID,
      'worktree-1'
    )
    expect(materializeLocalMock.mock.calls[0]?.[4]).toEqual(
      hostWorktreeTarget({ id: 'worktree-1', hostId: 'runtime:env-1' })
    )
  })

  it('swallows a materialize rejection instead of crashing the caller', async () => {
    materializeLocalMock.mockRejectedValue(new Error('remote add failed'))
    expect(() =>
      triggerTerminalSpawnPushTargetMaterialization(WORKTREE_PATH, forkTarget(), LOCAL_REPO, STORE)
    ).not.toThrow()
    await flush()
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed to materialize push target remote'),
      expect.any(Error)
    )
  })
})
