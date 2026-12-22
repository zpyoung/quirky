import { describe, expect, it } from 'vitest'
import { worktreePathComparisonKey } from './worktree-path-comparison-key'

// Retirement namespace keys persist these bytes; a change orphans saved retired names.
describe('worktreePathComparisonKey bytes', () => {
  it.each<[string, NodeJS.Platform, string]>([
    ['/home/dev/Repo/', 'linux', 'posix:/home/dev/Repo'],
    ['/home/dev/./a/../Repo', 'linux', 'posix:/home/dev/Repo'],
    ['/private/tmp/quirky/feature', 'darwin', 'posix:/tmp/quirky/feature'],
    ['/private/tmp', 'darwin', 'posix:/tmp'],
    ['/private/tmp/quirky/feature', 'linux', 'posix:/private/tmp/quirky/feature']
  ])('keys %s on %s', (pathValue, platform, expected) => {
    expect(worktreePathComparisonKey(pathValue, platform)).toBe(expected)
  })
})
