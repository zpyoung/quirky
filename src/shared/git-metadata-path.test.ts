import { describe, expect, it } from 'vitest'
import { resolveGitMetadataPath, resolveWorktreeHostPath } from './git-metadata-path'

describe('resolveGitMetadataPath', () => {
  it('leaves absolute pointers alone', () => {
    expect(resolveGitMetadataPath('/repo', '/home/me/repo/.git')).toBe('/home/me/repo/.git')
    expect(resolveGitMetadataPath('/repo/worktree', '/var/lib/git/worktrees/feature')).toBe(
      '/var/lib/git/worktrees/feature'
    )
  })

  it('resolves relative pointers against the base', () => {
    expect(resolveGitMetadataPath('/repo/worktree', '../.git/worktrees/feature')).toBe(
      '/repo/.git/worktrees/feature'
    )
  })

  it.each(['', '   ', '\t'])('rejects an empty metadata pointer %j', (rawPath) => {
    expect(resolveGitMetadataPath('/repo', rawPath)).toBeNull()
  })

  it('trims a padded pointer before resolving it', () => {
    expect(resolveGitMetadataPath('/repo/worktree', '  ../.git  ')).toBe('/repo/.git')
  })
})

describe('resolveWorktreeHostPath', () => {
  // A gitfile payload ends in a newline; a directory name can end in a space, and trimming one
  // away points every read at a directory that does not exist.
  it.each(['/repo/my feature ', ' /repo/my feature', '/home/me/repo/feature'])(
    'keeps whitespace that belongs to the directory name (%j)',
    (worktreePath) => {
      expect(resolveWorktreeHostPath(worktreePath)).toBe(worktreePath)
    }
  )

  it.each(['', '   '])('has no spelling for an empty worktree path %j', (worktreePath) => {
    expect(resolveWorktreeHostPath(worktreePath)).toBeNull()
  })
})
