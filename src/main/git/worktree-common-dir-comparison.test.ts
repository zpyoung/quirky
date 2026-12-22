// The common-dir check decides whether a create is confirmed, so a false accept adopts a foreign repo.
import { describe, expect, it } from 'vitest'
import { areWorktreePathsEqual } from './worktree-path-comparison'

describe('comparing git common dirs', () => {
  it('refuses to compare a Linux path against a Windows one', () => {
    expect(areWorktreePathsEqual('/home/u/repo/.git', 'C:\\repo\\.git', 'win32')).toBe(false)
    expect(
      areWorktreePathsEqual('/home/u/repo/.git', '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo\\.git')
    ).toBe(false)
  })

  it('normalizes without folding case on a POSIX host', () => {
    expect(areWorktreePathsEqual('/repo/./x/../.git', '/repo/.git', 'linux')).toBe(true)
    expect(areWorktreePathsEqual('/repo/.GIT', '/repo/.git', 'linux')).toBe(false)
  })

  // macOS git reports a repo under /tmp by its /private/tmp realpath; it is the same object store.
  it('treats /tmp and /private/tmp as one directory on macOS only', () => {
    expect(areWorktreePathsEqual('/private/tmp/r/.git', '/tmp/r/.git', 'darwin')).toBe(true)
    expect(areWorktreePathsEqual('/private/tmp/r/.git', '/tmp/r/.git', 'linux')).toBe(false)
  })
})
