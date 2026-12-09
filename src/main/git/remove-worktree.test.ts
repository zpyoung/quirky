import { existsSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

vi.mock('../../shared/git-worktree-admin', () => ({
  isBranchReservedByWorktreeOperation: vi.fn().mockResolvedValue(false),
  findLinkedWorktreeGitDirectory: vi.fn().mockResolvedValue(null)
}))

const {
  gitExecFileAsyncMock,
  gitExecFileSyncMock,
  translateWslOutputPathsMock,
  statMock,
  readFileMock,
  resolveGitDirMock
} = vi.hoisted(() => ({
  gitExecFileAsyncMock: vi.fn(),
  gitExecFileSyncMock: vi.fn(),
  translateWslOutputPathsMock: vi.fn((output: string) => output),
  statMock: vi.fn(),
  readFileMock: vi.fn(),
  resolveGitDirMock: vi.fn()
}))

vi.mock('./runner', () => ({
  gitExecFileAsync: gitExecFileAsyncMock,
  gitExecFileSync: gitExecFileSyncMock,
  translateWslOutputPaths: translateWslOutputPathsMock
}))

vi.mock('./status', () => ({
  resolveGitDir: resolveGitDirMock,
  runWithGitReadCacheInvalidation: <T>(run: () => Promise<T>) => run()
}))

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof FsPromises>('fs/promises')
  return { ...actual, stat: statMock, readFile: readFileMock }
})

import {
  createGitCallReader,
  createGitCommandMocker,
  expectGitCallOrder,
  resetWorktreeGitMocks,
  resetWorktreeRemovalState
} from './remove-worktree-test-harness'

import { removeWorktree } from './worktree'
import {
  __getSparseCheckoutStateCacheSizeForTests,
  detectSparseCheckoutCached
} from './worktree-sparse-checkout-cache'

const mockGitCommands = createGitCommandMocker(gitExecFileAsyncMock)
const getGitCalls = createGitCallReader(gitExecFileAsyncMock)
const branchRef = 'refs/heads/feature/test'
const deleteRef = `git update-ref --no-deref -d ${branchRef} def456`
const mainCheckout = 'worktree /repo\nHEAD abc123\nbranch refs/heads/main\n'
const mergedBranchCommands = {
  'git worktree list --porcelain -z': {
    stdout: `${mainCheckout}\nworktree /repo-feature\nHEAD def456\nbranch ${branchRef}\n`
  },
  'git worktree list --porcelain': { stdout: mainCheckout },
  [`git rev-parse --verify --quiet ${branchRef}^{commit}`]: { stdout: 'def456\n' },
  'git rev-parse --verify --quiet HEAD^{commit}': { stdout: 'abc123\n' },
  'git merge-base abc123 def456': { stdout: 'def456\n' }
}

// Why: removal argv carries core.longpaths on Windows, so pin a non-Windows default or the
// exact-argv assertions below fail for a maintainer running vitest on Windows.
let platformSpy: MockInstance<() => NodeJS.Platform>

beforeEach(() => {
  resetWorktreeRemovalState()
  platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
})

afterEach(() => {
  platformSpy.mockRestore()
})

describe('removeWorktree', () => {
  beforeEach(() => {
    resetWorktreeGitMocks({
      gitExecFileAsyncMock,
      gitExecFileSyncMock,
      translateWslOutputPathsMock,
      statMock,
      readFileMock,
      resolveGitDirMock
    })
  })

  it('removes the worktree and deletes its local branch', async () => {
    mockGitCommands(mergedBranchCommands)

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })

    const calls = getGitCalls()
    expect(calls).toContain(deleteRef)
    expect(calls).not.toContain('git worktree prune')
    expectGitCallOrder(calls, 'git worktree remove /repo-feature', deleteRef)
  })

  it('preserves the branch when requested for a pre-existing local branch checkout', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      }
    })

    await removeWorktree('/repo', '/repo-feature', false, { deleteBranch: false })

    const calls = getGitCalls()
    expect(calls).toContain('git worktree remove /repo-feature')
    expect(calls).not.toContain('git worktree prune')
    expect(calls).not.toContain(deleteRef)
    expect(calls).not.toContain('git branch -d -- feature/test')
    expect(calls).not.toContain('git branch -D -- feature/test')
  })

  it('skips branch deletion when another worktree still points at the branch', async () => {
    mockGitCommands({
      ...mergedBranchCommands,
      'git worktree list --porcelain': {
        stdout: `${mainCheckout}\nworktree /repo-feature-copy\nHEAD def456\nbranch ${branchRef}\n`
      }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'checked-out'
    })
    expect(getGitCalls()).toContain('git worktree remove /repo-feature')
    expect(getGitCalls()).not.toContain(deleteRef)
    expect(getGitCalls()).not.toContain('git worktree prune')
    expect(getGitCalls()).not.toContain('git branch -D -- feature/test')
  })

  it('does not prune a missing sibling that still reserves the branch', async () => {
    const staleCheckout = `\nworktree /repo-stale\nHEAD def456\nbranch ${branchRef}\nprunable gitdir file points to non-existent location\n`
    mockGitCommands({
      ...mergedBranchCommands,
      'git worktree list --porcelain -z': {
        stdout: `${mergedBranchCommands['git worktree list --porcelain -z'].stdout}${staleCheckout}`
      },
      'git worktree list --porcelain': { stdout: `${mainCheckout}${staleCheckout}` }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'checked-out'
    })
    expect(getGitCalls()).toContain('git worktree remove /repo-feature')
    expect(getGitCalls()).not.toContain('git worktree remove /repo-stale')
    expect(getGitCalls()).not.toContain('git worktree prune')
    expect(getGitCalls()).not.toContain(deleteRef)
  })

  it('lets Git delete the checkout inline with no deadline', async () => {
    mockGitCommands(mergedBranchCommands)

    await removeWorktree('/repo', '/repo-feature')

    // A large checkout takes Git 30 s or more to delete; any timeout here would cut that short.
    // Exempt from general admission: deletes queue under their own limit instead.
    expect(gitExecFileAsyncMock).toHaveBeenCalledWith(['worktree', 'remove', '/repo-feature'], {
      cwd: '/repo',
      admissionExempt: true
    })
    expect(getGitCalls()).not.toContain('git worktree prune')
    expect(getGitCalls()).toContain(deleteRef)
  })

  it('lets a quit stop only the checkout delete, not the branch cleanup that holds ref locks', async () => {
    mockGitCommands(mergedBranchCommands)
    const stop = new AbortController()

    await removeWorktree('/repo', '/repo-feature', false, {
      checkoutDeleteSignal: stop.signal
    })

    const optionsOf = (command: string): { signal?: AbortSignal } | undefined =>
      gitExecFileAsyncMock.mock.calls.find((call) => call[0].join(' ') === command)?.[1]
    expect(optionsOf('worktree remove /repo-feature')?.signal).toBe(stop.signal)
    const branchMutation = optionsOf(deleteRef.slice('git '.length))
    expect(branchMutation).toBeDefined()
    expect(branchMutation?.signal).toBeUndefined()
  })

  it('never lets Git run an inherited yes/no prompt program during the delete', async () => {
    vi.stubEnv('GIT_ASK_YESNO', '/usr/local/bin/prompt')
    try {
      mockGitCommands({})

      await removeWorktree('/repo', '/repo-feature', false, {
        knownRemovedWorktree: { branch: '', head: '', locked: false }
      })

      const [, removeOptions] = gitExecFileAsyncMock.mock.calls[0]
      expect(removeOptions.env).toBeDefined()
      expect(removeOptions.env).not.toHaveProperty('GIT_ASK_YESNO')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('deletes what Git left of the checkout after a successful remove', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'quirky-remove-residue-'))
    const worktreePath = join(scratch, 'feature')
    // Git for Windows leaves junctions and the directories holding them behind yet exits 0.
    await mkdir(join(worktreePath, 'node_modules', 'left-behind'), { recursive: true })
    try {
      mockGitCommands({})

      await removeWorktree('/repo', worktreePath, false, {
        knownRemovedWorktree: { branch: '', head: '', locked: false }
      })

      expect(getGitCalls()).toEqual([`git worktree remove ${worktreePath}`])
      expect(existsSync(worktreePath)).toBe(false)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  it('leaves a WSL checkout that Git reported removed to the distro', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'quirky-remove-residue-wsl-'))
    const worktreePath = join(scratch, 'feature')
    await mkdir(worktreePath, { recursive: true })
    try {
      mockGitCommands({})

      await removeWorktree('/repo', worktreePath, false, {
        wslDistro: 'Ubuntu',
        knownRemovedWorktree: { branch: '', head: '', locked: false }
      })

      expect(existsSync(worktreePath)).toBe(true)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  it('leaves a dirty checkout to Git to refuse', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      },
      'git status --porcelain --untracked-files=all': { stdout: ' M src/app.ts\n' },
      'git worktree remove /repo-feature': {
        error: new Error('fatal: contains modified or untracked files, use --force to delete it')
      }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).rejects.toThrow(
      'contains modified or untracked files'
    )
    expect(getGitCalls()).not.toContain('git worktree remove --force /repo-feature')
  })

  it('deletes WSL-hosted checkouts in place inside the distro', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      },
      'git worktree list --porcelain#2': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main
`
      }
    })

    await removeWorktree('/repo', '/repo-feature', false, { wslDistro: 'Ubuntu' })

    expect(getGitCalls()).not.toContain('git status --porcelain --untracked-files=all')
    expect(getGitCalls()).toContain('git worktree remove /repo-feature')
  })

  it('removes a WSL checkout configured for a native Windows repo with Git alone', async () => {
    const worktreePath = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\feature'
    platformSpy.mockReturnValue('win32')
    mockGitCommands({})

    await removeWorktree('C:\\repo', worktreePath, false, {
      knownRemovedWorktree: { branch: '', head: '', locked: false }
    })

    expect(getGitCalls()).toEqual([`git -c core.longpaths=true worktree remove ${worktreePath}`])
  })

  it('passes one --force before the worktree path for dirty-file removal', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      },
      'git worktree list --porcelain#2': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main
`
      }
    })

    await removeWorktree('/repo', '/repo-feature', true)

    expect(getGitCalls()).toContain('git worktree remove --force /repo-feature')
  })

  it('preserves Git refusal even when parent status cannot reveal unpublished submodule commits', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      },
      'git worktree list --porcelain#2': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main
`
      },
      'git worktree remove /repo-feature': {
        error: new Error('git worktree remove failed'),
        stderr: 'fatal: working trees containing submodules cannot be moved or removed'
      },
      'git status --porcelain --untracked-files=all': { stdout: '' }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).rejects.toThrow(
      'git worktree remove failed'
    )
    expect(getGitCalls()).not.toContain('git worktree remove --force /repo-feature')
    expect(getGitCalls()).not.toContain(deleteRef)
    expect(getGitCalls()).not.toContain(`git rev-parse --verify --quiet ${branchRef}^{commit}`)
  })

  it('preserves Git refusal for a dirty submodule worktree', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      },
      'git worktree remove /repo-feature': {
        error: new Error('git worktree remove failed'),
        stderr: 'fatal: working trees containing submodules cannot be moved or removed'
      },
      'git status --porcelain --untracked-files=all': { stdout: ' M sub\n' }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).rejects.toThrow(
      'git worktree remove failed'
    )
    expect(getGitCalls()).not.toContain('git worktree remove --force /repo-feature')
  })

  it('does not force-retry when the caller already forced removal', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      },
      'git worktree remove --force /repo-feature': {
        error: new Error('git worktree remove failed'),
        stderr: 'fatal: working trees containing submodules cannot be moved or removed'
      }
    })

    await expect(removeWorktree('/repo', '/repo-feature', true)).rejects.toThrow()
    expect(
      getGitCalls().filter((call) => call === 'git worktree remove --force /repo-feature')
    ).toHaveLength(1)
  })

  it('does not force-retry unrelated non-force remove failures', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      },
      'git worktree remove /repo-feature': {
        error: new Error('git worktree remove failed'),
        stderr: 'fatal: contains modified or untracked files, use --force to delete it'
      }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).rejects.toThrow(
      'git worktree remove failed'
    )
    expect(getGitCalls()).not.toContain('git worktree remove --force /repo-feature')
    // An unrelated failure must not re-prove cleanliness.
    expect(getGitCalls()).not.toContain('git status --porcelain --untracked-files=all')
  })

  it('rejects a locked worktree with stable app-owned copy before invoking remove', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
locked active agent session
`
      }
    })

    await expect(removeWorktree('/repo', '/repo-feature', true)).rejects.toThrow(
      'Worktree is locked by Git. Lock reason: active agent session.'
    )
    expect(getGitCalls()).not.toContain('git worktree remove /repo-feature')
  })

  it('does not treat dirty-file force as permission to override a lock', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
locked active agent session
`
      }
    })

    await expect(removeWorktree('/repo', '/repo-feature', true)).rejects.toThrow(
      'Worktree is locked by Git. Lock reason: active agent session.'
    )
    expect(getGitCalls()).not.toContain('git worktree remove --force /repo-feature')
  })
})

describe('removeWorktree sparse-checkout cache invalidation', () => {
  beforeEach(() => {
    resetWorktreeGitMocks({
      gitExecFileAsyncMock,
      gitExecFileSyncMock,
      translateWslOutputPathsMock,
      statMock,
      readFileMock,
      resolveGitDirMock
    })
  })

  it('drops the removed worktree path so a re-created worktree at the same path is re-detected', async () => {
    await detectSparseCheckoutCached('/repo', '/repo-feature')
    expect(__getSparseCheckoutStateCacheSizeForTests()).toBe(1)

    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main

worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      }
    })

    await removeWorktree('/repo', '/repo-feature', false, { deleteBranch: false })

    // Why not assert size 0: the pre-removal `listWorktrees` lookup inside `performRemoveWorktree`
    // re-annotates every row it saw (including the untouched main worktree), caching a fresh entry
    // for `/repo`. Only the removed path's own entry must be gone, proven by a fresh stat call below.
    const statCallsBefore = statMock.mock.calls.length
    expect(await detectSparseCheckoutCached('/repo', '/repo-feature')).toBe(false)
    expect(statMock.mock.calls.length).toBeGreaterThan(statCallsBefore)
  })
})
