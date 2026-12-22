import { describe, expect, it } from 'vitest'
import { basename, dirname, getRelativePathInsideRoot, joinPath } from './path'

describe('dirname', () => {
  it('keeps the POSIX root when resolving a file in the filesystem root', () => {
    expect(dirname('/README.md')).toBe('/')
  })

  it('keeps the POSIX root when given the root path directly', () => {
    expect(dirname('/')).toBe('/')
  })
})

describe('getRelativePathInsideRoot', () => {
  it('keeps POSIX path checks case-sensitive', () => {
    expect(getRelativePathInsideRoot('/Repo/Docs/Plan.md', '/repo')).toBeNull()
  })

  it('matches a decomposed root against a composed file path', () => {
    // Regression for #10832: a local copy of this comparison folded case but not
    // Unicode, so macOS NFD roots missed their own NFC files entirely.
    const composed = '/Users/ada/프로젝트'
    expect(getRelativePathInsideRoot(`${composed}/Docs/Plan.md`, composed.normalize('NFD'))).toBe(
      'Docs/Plan.md'
    )
  })
})

it.each(['/native/repo\\root', '/ssh/repo\\root'])(
  'joins POSIX names without merging literal-backslash identities under %s',
  (root) => {
    expect(joinPath(root, 'a\\b.txt')).toBe(`${root}/a\\b.txt`)
    expect(joinPath(root, 'a/b.txt')).toBe(`${root}/a/b.txt`)
  }
)

it('treats a backslash as a name character only in absolute POSIX paths', () => {
  const file = '/home/u/report\\draft.txt'
  expect(joinPath(dirname(file), basename(file))).toBe(file)
  expect(dirname('/home/u\\v/a.txt')).toBe('/home/u\\v')
  expect(dirname('C:\\a\\b.txt')).toBe('C:\\a')
  expect(dirname('\\\\wsl.localhost\\Ubuntu\\home\\a.txt')).toBe('\\\\wsl.localhost\\Ubuntu\\home')
  expect(dirname('//wsl.localhost/Ubuntu/home/a.txt')).toBe('//wsl.localhost/Ubuntu/home')
  expect(dirname('docs\\a.ts')).toBe('docs')
})
