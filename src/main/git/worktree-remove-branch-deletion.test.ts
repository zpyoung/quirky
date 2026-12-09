// removeWorktree: branch deletion safety after the checkout is removed.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

const { gitExecFileAsyncMock, gitExecFileSyncMock, translateWslOutputPathsMock } = vi.hoisted(
  () => ({
    gitExecFileAsyncMock: vi.fn(),
    gitExecFileSyncMock: vi.fn(),
    translateWslOutputPathsMock: vi.fn((output: string) => output)
  })
)

vi.mock('./runner', () => ({
  gitExecFileAsync: gitExecFileAsyncMock,
  gitExecFileSync: gitExecFileSyncMock,
  translateWslOutputPaths: translateWslOutputPathsMock
}))

import { removeWorktree } from './worktree'
import { createGitCallReader, createGitCommandMocker } from './remove-worktree-test-harness'
import { registerWorktreeSuiteHooks } from './worktree-test-harness'

registerWorktreeSuiteHooks()

describe('removeWorktree', () => {
  const main = 'worktree /repo\nHEAD abc123\nbranch refs/heads/main\n'
  const beforeRemoval = `${main}\nworktree /repo-feature\nHEAD def456\nbranch refs/heads/feature/test\n`
  const mockGit = createGitCommandMocker(gitExecFileAsyncMock)
  const calls = createGitCallReader(gitExecFileAsyncMock)
  const deleteRef = 'git update-ref --no-deref -d refs/heads/feature/test def456'
  const merged = {
    'git worktree list --porcelain -z': { stdout: beforeRemoval },
    'git rev-parse --verify --quiet refs/heads/feature/test^{commit}': { stdout: 'def456\n' },
    'git rev-parse --verify --quiet HEAD^{commit}': { stdout: 'abc123\n' },
    'git merge-base abc123 def456': { stdout: 'def456\n' }
  }

  // Why: removal argv carries core.longpaths on Windows; pin a non-Windows default for exact argv.
  let platformSpy: MockInstance<() => NodeJS.Platform>

  beforeEach(() => {
    gitExecFileAsyncMock.mockReset()
    gitExecFileSyncMock.mockReset()
    translateWslOutputPathsMock.mockClear()
    platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  })

  afterEach(() => {
    platformSpy.mockRestore()
  })

  it('preserves a branch whose commits are pushed but not merged into its base', async () => {
    mockGit({
      ...merged,
      'git config --get branch.feature/test.base': { stdout: 'origin/renamed\n' },
      'git rev-parse --symbolic-full-name --verify --quiet origin/renamed': {
        stdout: 'refs/remotes/origin/renamed\n'
      },
      'git rev-parse --symbolic-full-name --verify --quiet --end-of-options feature/test@{upstream}':
        {
          stdout: 'refs/remotes/origin/renamed\n'
        },
      'git remote': { stdout: 'origin\n' },
      'git rev-parse --verify --quiet refs/remotes/origin/renamed^{commit}': {
        stdout: 'def456\n'
      },
      'git merge-base def456 def456': { stdout: 'def456\n' },
      'git merge-base abc123 def456': { stdout: 'common\n' },
      'git diff --name-only common def456': { stdout: 'unmerged.txt\n' },
      'git cherry abc123 def456': { stdout: '+ def456\n' }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'feature/test', head: 'def456' }
    })
    expect(calls()).not.toContain(deleteRef)
    expect(calls()).not.toContain('git branch -D -- feature/test')
    expect(calls()).not.toContain('git branch -d -- feature/test')
  })

  it('deletes only the proven merged branch tip', async () => {
    mockGit(merged)

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(calls()).toContain(deleteRef)
  })

  it('reuses known removed worktree metadata instead of relisting before removal', async () => {
    mockGit(merged)

    await expect(
      removeWorktree('/repo', '/repo-feature', false, {
        knownRemovedWorktree: { branch: 'refs/heads/feature/test', head: 'def456' }
      })
    ).resolves.toEqual({ branchDeleted: true, branchDeleteOutcome: 'deleted' })

    expect(calls()[0]).toBe('git worktree remove /repo-feature')
    expect(calls()).not.toContain('git worktree list --porcelain -z')
    expect(calls()).toContain(deleteRef)
  })

  it('keeps a proven merged branch reserved by another worktree without pruning', async () => {
    mockGit({
      ...merged,
      'git worktree list --porcelain': {
        stdout: `${main}\nworktree /repo-stale\nHEAD def456\nbranch refs/heads/feature/test\nprunable gitdir file points to non-existent location\n`
      }
    })

    await expect(removeWorktree('/repo', '/repo-feature')).resolves.toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'checked-out'
    })
    expect(calls()).not.toContain(deleteRef)
    expect(calls()).not.toContain('git worktree prune')
  })
})
