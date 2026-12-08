import { describe, expect, it } from 'vitest'
import { getRevealTarget, isPathEqualOrDescendant } from './file-explorer-paths'

const getRevealAncestors = (root: string, filePath: string): string[] | null =>
  getRevealTarget(root, filePath)?.ancestorDirs ?? null

describe('file explorer path helpers', () => {
  it('matches Windows drive paths case-insensitively with segment boundaries', () => {
    expect(isPathEqualOrDescendant('c:\\repo\\src\\a.ts', 'C:\\Repo')).toBe(true)
    expect(isPathEqualOrDescendant('C:\\Repository\\src\\a.ts', 'C:\\Repo')).toBe(false)
  })

  it('matches Windows UNC paths case-insensitively with segment boundaries', () => {
    expect(isPathEqualOrDescendant('\\\\server\\share\\repo\\src', '\\\\Server\\Share\\Repo')).toBe(
      true
    )
    expect(
      isPathEqualOrDescendant('\\\\server\\share\\repository\\src', '\\\\Server\\Share\\Repo')
    ).toBe(false)
  })

  it('keeps POSIX path comparisons case-sensitive', () => {
    expect(isPathEqualOrDescendant('/Repo/src/a.ts', '/repo')).toBe(false)
  })

  it('builds reveal ancestors from the worktree casing and target relative casing', () => {
    expect(getRevealAncestors('C:\\Repo', 'c:\\repo\\Src\\Nested\\File.ts')).toEqual([
      'C:\\Repo\\Src',
      'C:\\Repo\\Src\\Nested'
    ])
    expect(getRevealAncestors('/repo', '/Repo/Src/File.ts')).toBeNull()
  })

  it('builds reveal ancestors for Windows drive-root worktrees', () => {
    expect(getRevealAncestors('C:\\', 'c:\\repo\\src\\app.ts')).toEqual([
      'C:\\repo',
      'C:\\repo\\src'
    ])
  })

  it.each(['/repo', '/ssh/repo\\root'])(
    'reveals POSIX literal-backslash names without inventing directories under %s',
    (root) => {
      expect(getRevealAncestors(root, `${root}/a\\b.txt`)).toEqual([])
      expect(getRevealAncestors(root, `${root}/a/b.txt`)).toEqual([`${root}/a`])
      expect(getRevealAncestors(root, `${root}/a\\b/c\\d.txt`)).toEqual([`${root}/a\\b`])
    }
  )

  it('reveals Windows UNC paths with native separators', () => {
    expect(
      getRevealAncestors('\\\\server\\share\\repo', '\\\\server\\share\\repo\\a\\b.txt')
    ).toEqual(['\\\\server\\share\\repo\\a'])
  })

  it('re-spells a forward-slash reveal target to match a Windows root', () => {
    expect(getRevealTarget('C:\\Projects\\other', 'C:/Projects/other/docs/api')).toEqual({
      targetPath: 'C:\\Projects\\other\\docs\\api',
      ancestorDirs: ['C:\\Projects\\other\\docs']
    })
  })

  it('has nothing to reveal under a node_modules the root holds', () => {
    expect(getRevealTarget('/repo', '/repo/node_modules/pkg/index.js')).toBeNull()
  })

  it('stops at the folder holding a nested .git', () => {
    expect(getRevealTarget('/repo', '/repo/src/app/.git/objects/pack')).toEqual({
      targetPath: '/repo/src/app',
      ancestorDirs: ['/repo/src']
    })
  })
})
