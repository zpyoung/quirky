// Ref mutation tests use fictitious repositories; administrative reservations have real-Git coverage.
vi.mock('../../shared/git-worktree-admin', () => ({
  isBranchReservedByWorktreeOperation: vi.fn().mockResolvedValue(false)
}))

import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import * as keyedQueue from '../cli/keyed-promise-queue'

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

import { forceDeleteLocalBranch, removeWorktree } from './worktree'

const mockGitCommands = createGitCommandMocker(gitExecFileAsyncMock)
const branchRef = 'refs/heads/feature/test'
const readHead = `git rev-parse --verify --quiet ${branchRef}^{commit}`
const deleteRef = `git update-ref --no-deref -d ${branchRef} def456`
const mainCheckout = 'worktree /repo\nHEAD abc123\nbranch refs/heads/main\n'
const branchCleanupCommands = {
  'git worktree list --porcelain -z': {
    stdout: `${mainCheckout}\nworktree /repo-feature\nHEAD def456\nbranch ${branchRef}\n`
  },
  'git worktree list --porcelain': { stdout: mainCheckout },
  [readHead]: { stdout: 'def456\n' }
}
const deleted = { branchDeleted: true, branchDeleteOutcome: 'deleted' }
const preserved = {
  branchDeleted: false,
  branchDeleteOutcome: 'preserved',
  preservedBranch: { branchName: 'feature/test', head: 'def456' }
}
const getGitCalls = createGitCallReader(gitExecFileAsyncMock)

// Why: removal argv carries core.longpaths on Windows; pin a non-Windows default for exact argv.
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

  it('keeps removal successful when branch cleanup fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGitCommands({
      ...branchCleanupCommands,
      [readHead]: { error: new Error('could not read ref') }
    })

    try {
      await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual(preserved)

      expect(warnSpy).toHaveBeenCalledWith(
        '[git] Preserved local branch "feature/test" after removing worktree (not fully merged)',
        expect.any(Error)
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('deletes a squash-merged branch when merging it into the base is a no-op', async () => {
    mockGitCommands({
      ...branchCleanupCommands,
      'git config --get branch.feature/test.base': { stdout: 'refs/remotes/origin/main\n' },
      'git rev-parse --verify --quiet HEAD^{commit}': { stdout: 'base123\n' },
      'git merge-base base123 def456': { stdout: 'common123\n' },
      'git diff --name-only common123 def456': { stdout: 'work.txt\n' },
      'git merge-tree --write-tree base123 def456': { stdout: 'tree123\n' },
      'git rev-parse --verify --quiet base123^{tree}': { stdout: 'tree123\n' }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual(deleted)

    const calls = getGitCalls()
    expect(calls).toContain('git merge-tree --write-tree base123 def456')
    expect(calls).toContain(deleteRef)
    expect(calls).toContain('git config --remove-section branch.feature/test')
    expect(calls).not.toContain('git remote')
  })

  it('deletes a squash-merged branch with branch-only merge commits via expected head', async () => {
    mockGitCommands({
      ...branchCleanupCommands,
      'git config --get branch.feature/test.base': { stdout: 'refs/heads/main\n' },
      'git rev-parse --verify --quiet refs/heads/main^{commit}': { stdout: 'target123\n' },
      'git merge-base target123 def456': { stdout: 'base123\n' },
      'git diff --name-only base123 def456': { stdout: 'work.txt\n' },
      'git merge-tree --write-tree target123 def456': { stdout: 'merged-tree\n' },
      'git rev-parse --verify --quiet target123^{tree}': { stdout: 'target-tree\n' },
      'git rev-list --right-only --merges --count target123...def456': { stdout: '1\n' },
      'git diff base123 def456': { stdout: 'branch net diff\n' },
      'git patch-id --stable#1': {
        stdout: 'patch123 0000000000000000000000000000000000000000\n'
      },
      'git rev-list --ancestry-path --max-count=201 base123..target123': {
        stdout: 'squash123\n'
      },
      'git show --no-show-signature --format= squash123': {
        stdout: 'squash diff\n'
      },
      'git patch-id --stable#2': {
        stdout: 'patch123 squash123\n'
      },
      'git merge-tree --write-tree squash123 def456': {
        stdout: 'squash-tree\n'
      },
      'git rev-parse --verify --quiet squash123^{tree}': {
        stdout: 'squash-tree\n'
      }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual(deleted)

    const calls = getGitCalls()
    expect(calls).toContain(deleteRef)
    expect(calls).toContain('git config --remove-section branch.feature/test')
    expect(gitExecFileAsyncMock.mock.calls).toContainEqual([
      ['patch-id', '--stable'],
      { cwd: '/repo', stdin: 'branch net diff\n' }
    ])
    expect(gitExecFileAsyncMock.mock.calls).toContainEqual([
      ['patch-id', '--stable'],
      { cwd: '/repo', stdin: 'squash diff\n' }
    ])
  })

  it('refreshes the saved remote base before proving and deleting a branch', async () => {
    mockGitCommands({
      ...branchCleanupCommands,
      'git config --get branch.feature/test.base': { stdout: 'refs/remotes/origin/main\n' },
      'git remote': { stdout: 'origin\n' },
      'git config --get-all remote.origin.fetch': {
        stdout: '+refs/heads/*:refs/remotes/origin/*\n'
      },
      'git rev-parse --verify --quiet refs/remotes/origin/main^{commit}': { stdout: 'base123\n' },
      'git merge-base base123 def456': { stdout: 'common123\n' },
      'git diff --name-only common123 def456': { stdout: 'work.txt\n' },
      'git merge-tree --write-tree base123 def456': { stdout: 'tree123\n' },
      'git rev-parse --verify --quiet base123^{tree}': { stdout: 'tree123\n' }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual(deleted)

    const calls = getGitCalls()
    const mergeTreeCall = 'git merge-tree --write-tree base123 def456'
    expect(calls.filter((call) => call === mergeTreeCall)).toHaveLength(1)
    expectGitCallOrder(
      calls,
      'git fetch --no-tags --no-prune --refmap= origin +refs/heads/main:refs/remotes/origin/main',
      mergeTreeCall
    )
    expectGitCallOrder(calls, mergeTreeCall, deleteRef)
  })

  it('preserves an already-merged branch when cleanup races after worktree removal', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGitCommands({
      ...branchCleanupCommands,
      [`${readHead}#2`]: { stdout: 'new456\n' },
      'git rev-parse --verify --quiet HEAD^{commit}': { stdout: 'abc123\n' },
      'git merge-base abc123 def456': { stdout: 'def456\n' },
      [deleteRef]: { error: new Error('cannot lock ref') }
    })

    try {
      await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual({
        ...preserved,
        preservedBranch: { branchName: 'feature/test', head: 'new456' }
      })
      expect(getGitCalls()).toContain(deleteRef)
      expect(getGitCalls()).not.toContain('git config --remove-section branch.feature/test')
      expect(warnSpy).toHaveBeenCalledWith(
        '[git] Preserved local branch "feature/test" after removing worktree (not fully merged)',
        expect.any(Error)
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('force-deletes a preserved branch only at its saved head', async () => {
    mockGitCommands({})

    await forceDeleteLocalBranch('/repo', 'feature/test', 'def456')

    const calls = getGitCalls()
    expect(calls).toContain('git worktree list --porcelain')
    expect(calls).toContain(deleteRef)
    expect(calls).toContain('git config --remove-section branch.feature/test')
  })

  it('refuses to force-delete a preserved branch that is checked out again', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo-feature
HEAD def456
branch refs/heads/feature/test
`
      }
    })

    await expect(forceDeleteLocalBranch('/repo', 'feature/test', 'def456')).rejects.toThrow(
      'checked out in another worktree'
    )
    expect(getGitCalls()).not.toContain(deleteRef)
  })

  it('restores a preserved branch when a concurrent checkout wins after deletion', async () => {
    mockGitCommands({
      'git worktree list --porcelain': {
        stdout: `worktree /repo
HEAD abc123
branch refs/heads/main
`
      },
      'git worktree list --porcelain#2': {
        stdout: `worktree /repo-feature
HEAD 0000000000000000000000000000000000000000
branch refs/heads/feature/test
`
      }
    })

    await expect(forceDeleteLocalBranch('/repo', 'feature/test', 'def456')).rejects.toThrow(
      'checked out in another worktree'
    )
    expect(gitExecFileAsyncMock.mock.calls.map((call) => call[0])).toContainEqual([
      'update-ref',
      '--no-deref',
      'refs/heads/feature/test',
      'def456',
      ''
    ])
  })

  it('refuses to force-delete a preserved branch after its head changes', async () => {
    mockGitCommands({
      [deleteRef]: {
        error: new Error('cannot lock ref')
      }
    })

    await expect(forceDeleteLocalBranch('/repo', 'feature/test', 'def456')).rejects.toThrow(
      'changed after the workspace was deleted'
    )
    expect(getGitCalls()).not.toContain('git config --remove-section branch.feature/test')
  })

  it('runs branch cleanup for one repo one removal at a time, not the checkout deletes', async () => {
    const firstBranchDelete = Promise.withResolvers<void>()
    const deleteA = 'git update-ref --no-deref -d refs/heads/feature/a aaa'
    const deleteB = 'git update-ref --no-deref -d refs/heads/feature/b bbb'
    const proofB = 'git rev-parse --verify --quiet refs/heads/feature/b^{commit}'
    mockGitCommands({
      'git rev-parse --verify --quiet refs/heads/feature/a^{commit}': { stdout: 'aaa\n' },
      [proofB]: { stdout: 'bbb\n' },
      'git rev-parse --verify --quiet HEAD^{commit}': { stdout: 'abc123\n' },
      'git merge-base abc123 aaa': { stdout: 'aaa\n' },
      'git merge-base abc123 bbb': { stdout: 'bbb\n' }
    })
    const runGit = gitExecFileAsyncMock.getMockImplementation()
    gitExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (`git ${args.join(' ')}` === deleteA) {
        await firstBranchDelete.promise
      }
      return runGit?.(args)
    })

    const enqueue = vi.spyOn(keyedQueue, 'runKeyedSerializedOperation')
    const first = removeWorktree('/repo', '/repo-a', false, {
      knownRemovedWorktree: { branch: 'refs/heads/feature/a', head: 'aaa', locked: false }
    })
    try {
      await vi.waitFor(() => expect(getGitCalls()).toContain(deleteA))
      const second = removeWorktree('/repo', '/repo-b', false, {
        knownRemovedWorktree: { branch: 'refs/heads/feature/b', head: 'bbb', locked: false }
      })
      try {
        await vi.waitFor(() => expect(getGitCalls()).toContain('git worktree remove /repo-b'))
        await vi.waitFor(() =>
          expect(enqueue.mock.calls.filter((call) => call[1] === '/repo')).toHaveLength(2)
        )
        expect(getGitCalls()).not.toContain(proofB)
        expect(getGitCalls()).not.toContain(deleteB)
      } finally {
        firstBranchDelete.resolve()
        await Promise.all([first, second])
      }
      expect(getGitCalls()).toContain(deleteB)
    } finally {
      firstBranchDelete.resolve()
      enqueue.mockRestore()
    }
  })
})
