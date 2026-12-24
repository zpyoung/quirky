import './runtime/rpc/unused-default-rpc-methods.test-fixture'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import {
  type AvatarWorktreeRemovalCandidate,
  avatarWorktreeRemovalFingerprint
} from '../shared/avatar/avatar-worktree-removal'
import { RpcDispatcher } from './runtime/rpc/dispatcher'
import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import { WORKTREE_METHODS } from './runtime/rpc/methods/worktree'

const { scan } = vi.hoisted(() => ({ scan: vi.fn() }))
vi.mock('./workspace-cleanup-runner-registry', () => ({
  ensureWorkspaceCleanupRunner: async () => ({ scan })
}))

const ID = 'repo-1::/workspace/finished'
function candidate(): AvatarWorktreeRemovalCandidate {
  return {
    worktreeId: ID,
    repoId: 'repo-1',
    repoName: 'Runewright',
    displayName: 'Finished',
    branch: 'finished',
    path: '/workspace/finished',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    removalSafetyChecked: true,
    fingerprint: 'finished|head-1|clean',
    blockers: [],
    localContext: { diffCommentCount: 0 },
    git: {
      clean: true,
      checkedAt: 100,
      merge: { headInDefaultBranch: true },
      atRiskLocalFiles: { count: 0, complete: true }
    }
  }
}

function setup() {
  const removeManagedWorktree = vi.fn(async () => ({}))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this dispatcher fixture supplies every runtime member reached by the host-qualified removal method.
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    listRepos: () => [],
    removeManagedWorktree
  } as unknown as QuirkyRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
  const approved = candidate()
  const dispatch = (extra: Record<string, unknown> = {}, signal?: AbortSignal) =>
    dispatcher.dispatch(
      {
        id: 'reviewed-removal',
        authToken: 'test',
        method: 'worktree.rm',
        params: {
          worktree: `id:${ID}`,
          hostId: LOCAL_EXECUTION_HOST_ID,
          cleanupFingerprint: avatarWorktreeRemovalFingerprint(approved),
          waitForBackgroundRemoval: true,
          ...extra
        }
      },
      { signal }
    )
  return { approved, dispatch, removeManagedWorktree }
}

beforeEach(() => {
  scan.mockReset()
})

describe('reviewed removal on the owning host', () => {
  it.each([2, undefined])(
    'keeps review notes added after approval or an unknown count: %s',
    async (diffCommentCount) => {
      const { approved, dispatch, removeManagedWorktree } = setup()
      scan.mockResolvedValue({
        candidates: [
          {
            ...approved,
            localContext: diffCommentCount === undefined ? undefined : { diffCommentCount }
          }
        ]
      })
      expect(await dispatch()).toMatchObject({ ok: false })
      expect(removeManagedWorktree).not.toHaveBeenCalled()
    }
  )

  it('removes only after a fresh matching lossless scan', async () => {
    const { approved, dispatch, removeManagedWorktree } = setup()
    scan.mockResolvedValue({ candidates: [approved] })
    expect(await dispatch()).toMatchObject({ ok: true, result: { removed: true } })
    expect(scan).toHaveBeenCalledWith(
      { worktreeIds: [ID], forRemoval: true },
      { signal: undefined }
    )
    expect(removeManagedWorktree).toHaveBeenCalledWith(
      `id:${ID}`,
      expect.objectContaining({
        force: false,
        runHooks: false,
        hostId: LOCAL_EXECUTION_HOST_ID,
        waitForBackgroundRemoval: true
      })
    )
  })

  it.each([
    'new-commit',
    'renamed',
    'dirty-files',
    'dirty-editor-buffer',
    'live-agent',
    'running-terminal',
    'terminal-liveness-unknown',
    'folder-repo',
    'main-worktree',
    'ignored-files',
    'unmerged',
    'unknown-ignored-files',
    'new-ignored-notes',
    'old-host',
    'wrong-host',
    'missing'
  ])('leaves %s alone without invoking deletion', async (change) => {
    const { approved, dispatch, removeManagedWorktree } = setup()
    const fresh = structuredClone(approved)
    switch (change) {
      case 'new-commit':
        fresh.fingerprint = 'finished|head-2|clean'
        break
      case 'renamed':
        fresh.displayName = 'Still working'
        break
      case 'unmerged':
        fresh.git.merge = { headInDefaultBranch: false }
        break
      case 'unknown-ignored-files':
        fresh.git.atRiskLocalFiles = null
        break
      case 'new-ignored-notes':
        fresh.git.atRiskLocalFiles = { count: 1, paths: ['.memsearch/'], complete: true }
        break
      case 'old-host':
      case 'wrong-host':
      case 'missing':
        break
      default:
        fresh.blockers = [change]
    }
    const value: unknown =
      change === 'old-host'
        ? { ...fresh, removalSafetyChecked: undefined }
        : change === 'wrong-host'
          ? { ...fresh, executionHostId: 'runtime:other' }
          : fresh
    scan.mockResolvedValue({ candidates: change === 'missing' ? [] : [value] })
    expect(await dispatch()).toMatchObject({ ok: false })
    expect(removeManagedWorktree).not.toHaveBeenCalled()
  })

  it.each(['force', 'runHooks', 'allowUnverifiedPtyStop', 'allowFailedArchiveHook'])(
    'refuses the %s waiver',
    async (option) => {
      const { approved, dispatch, removeManagedWorktree } = setup()
      scan.mockResolvedValue({ candidates: [approved] })
      expect(await dispatch({ [option]: true })).toMatchObject({ ok: false })
      expect(removeManagedWorktree).not.toHaveBeenCalled()
    }
  )

  it('does not delete when cancellation arrives during the owner-host recheck', async () => {
    const { approved, dispatch, removeManagedWorktree } = setup()
    const controller = new AbortController()
    scan.mockImplementation(async () => {
      controller.abort()
      return { candidates: [approved] }
    })
    expect(await dispatch({}, controller.signal)).toMatchObject({ ok: false })
    expect(removeManagedWorktree).not.toHaveBeenCalled()
  })

  it('does not treat a queued background removal as completed', async () => {
    const { approved, dispatch, removeManagedWorktree } = setup()
    scan.mockResolvedValue({ candidates: [approved] })
    removeManagedWorktree.mockResolvedValue({ removing: true })
    expect(await dispatch()).toMatchObject({ ok: true, result: { removed: false, removing: true } })
  })
})
