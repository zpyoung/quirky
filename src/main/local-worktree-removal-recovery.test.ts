import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  listWorktreesStrictMock,
  removeLocalWorktreePathMock,
  deleteBranchOfUnregisteredWorktreeMock,
  removeMissingWorktreeRegistrationMock,
  isWorktreePathMissingMock
} = vi.hoisted(() => ({
  listWorktreesStrictMock: vi.fn(),
  removeLocalWorktreePathMock: vi.fn(),
  deleteBranchOfUnregisteredWorktreeMock: vi.fn(),
  removeMissingWorktreeRegistrationMock: vi.fn(),
  isWorktreePathMissingMock: vi.fn()
}))

vi.mock('./local-worktree-filesystem', () => ({
  removeLocalWorktreePath: removeLocalWorktreePathMock
}))

vi.mock('./git/worktree', () => ({
  listWorktreesStrict: listWorktreesStrictMock
}))

vi.mock('./git/worktree-removal', () => ({
  deleteBranchOfUnregisteredWorktree: deleteBranchOfUnregisteredWorktreeMock,
  removeMissingWorktreeRegistration: removeMissingWorktreeRegistrationMock
}))

vi.mock('./worktree-removal-safety', () => ({
  assertWorktreeDoesNotContainRegisteredWorktree: vi.fn(),
  isWorktreePathMissing: isWorktreePathMissingMock
}))

import {
  recoverPartialLocalWorktreeRemoval,
  removeStaleLocalWorktreeRegistration
} from './local-worktree-removal-recovery'

const registeredWorktree = { branch: 'refs/heads/feature', head: 'abc123' }

describe('recoverPartialLocalWorktreeRemoval', () => {
  beforeEach(() => {
    listWorktreesStrictMock.mockReset().mockResolvedValue([])
    removeLocalWorktreePathMock.mockReset().mockResolvedValue(undefined)
    deleteBranchOfUnregisteredWorktreeMock.mockReset().mockResolvedValue({})
  })

  function recover(overrides: Record<string, unknown> = {}) {
    return recoverPartialLocalWorktreeRemoval({
      error: new Error('git worktree remove failed'),
      force: false,
      canonicalWorktreePath: '/work/feature',
      repoPath: '/repo',
      localWorktreeGitOptions: {},
      registeredWorktree,
      deleteBranch: true,
      closeWatcher: vi.fn().mockResolvedValue(undefined),
      ...overrides
    })
  }

  it('finishes a delete Git left half-done once Git no longer lists the checkout', async () => {
    const closeWatcher = vi.fn().mockResolvedValue(undefined)

    await recover({ closeWatcher })

    expect(closeWatcher).toHaveBeenCalledWith('/work/feature')
    expect(removeLocalWorktreePathMock).toHaveBeenCalledWith('/work/feature', {})
    expect(deleteBranchOfUnregisteredWorktreeMock).toHaveBeenCalledWith(
      '/repo',
      '/work/feature',
      { name: 'feature', head: 'abc123' },
      { deleteBranch: true }
    )
  })

  it('leaves a checkout alone while Git still lists it', async () => {
    listWorktreesStrictMock.mockResolvedValue([{ path: '/work/feature' }])

    await expect(recover()).resolves.toBeUndefined()

    expect(removeLocalWorktreePathMock).not.toHaveBeenCalled()
  })

  it('leaves an orphan error to the proven-orphan cleanup', async () => {
    await expect(
      recover({ error: new Error("fatal: '/work/feature' is not a working tree") })
    ).resolves.toBeUndefined()

    expect(removeLocalWorktreePathMock).not.toHaveBeenCalled()
  })

  it('refuses to recover while Git holds a lock', async () => {
    await expect(
      recover({ registeredWorktree: { ...registeredWorktree, locked: true } })
    ).rejects.toThrow('Worktree is locked by Git')

    expect(removeLocalWorktreePathMock).not.toHaveBeenCalled()
  })

  it('does not delete files while watcher teardown is unconfirmed', async () => {
    const watcherError = new Error('file watcher did not exit')

    await expect(recover({ closeWatcher: vi.fn().mockRejectedValue(watcherError) })).rejects.toBe(
      watcherError
    )

    expect(removeLocalWorktreePathMock).not.toHaveBeenCalled()
  })
})

describe('removeStaleLocalWorktreeRegistration', () => {
  beforeEach(() => {
    listWorktreesStrictMock.mockReset().mockResolvedValue([])
    removeMissingWorktreeRegistrationMock.mockReset().mockResolvedValue(undefined)
    isWorktreePathMissingMock.mockReset().mockResolvedValue(true)
  })

  const args = {
    canonicalWorktreePath: '/work/feature',
    repoPath: '/repo',
    localWorktreeGitOptions: {},
    registeredWorktree,
    deleteBranch: true
  }

  it('unregisters only that worktree and keeps the branch', async () => {
    const result = await removeStaleLocalWorktreeRegistration(args)

    expect(removeMissingWorktreeRegistrationMock).toHaveBeenCalledExactlyOnceWith(
      '/repo',
      '/work/feature',
      {}
    )
    expect(result.preservedBranch).toEqual({ branchName: 'feature', head: 'abc123' })
  })

  it('refuses a checkout that still exists on disk', async () => {
    isWorktreePathMissingMock.mockResolvedValue(false)

    await expect(removeStaleLocalWorktreeRegistration(args)).rejects.toThrow('still exists on disk')
    expect(removeMissingWorktreeRegistrationMock).not.toHaveBeenCalled()
  })

  it('does not override a locked registration', async () => {
    await expect(
      removeStaleLocalWorktreeRegistration({
        ...args,
        registeredWorktree: { ...registeredWorktree, locked: true, lockReason: 'active agent' }
      })
    ).rejects.toThrow('Worktree is locked by Git')
    expect(removeMissingWorktreeRegistrationMock).not.toHaveBeenCalled()
  })

  it('does not report success when Git still lists the registration', async () => {
    listWorktreesStrictMock.mockResolvedValue([{ path: '/work/feature' }])

    await expect(removeStaleLocalWorktreeRegistration(args)).rejects.toThrow(
      'Git still has stale worktree registration'
    )
  })
})
