import { describe, expect, it } from 'vitest'
import { resolveAbsoluteDirOverride } from './absolute-dir-override'

const FALLBACK = '/home/user/.agent'

describe('resolveAbsoluteDirOverride', () => {
  it('keeps an absolute override, trimming first', () => {
    expect(resolveAbsoluteDirOverride('/srv/sessions', FALLBACK)).toBe('/srv/sessions')
    expect(resolveAbsoluteDirOverride('  /srv/sessions  ', FALLBACK)).toBe('/srv/sessions')
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['empty', ''],
    ['whitespace only', '   ']
  ])('falls back for %s', (_label, value) => {
    expect(resolveAbsoluteDirOverride(value, FALLBACK)).toBe(FALLBACK)
    expect(resolveAbsoluteDirOverride(value, FALLBACK)).toBe(FALLBACK)
  })

  it.each([
    ['a bare dot', '.'],
    ['a parent reference', '..'],
    ['a relative path', 'rel/path'],
    // Grok 1.0.30 does not expand `~` — `GROK_HOME=~/x` makes it create a literal `~` dir under
    // its own cwd — so expanding one here would point Quirky at a directory no agent writes to.
    ['an unexpanded tilde', '~/sessions'],
    // Drive-*relative*: both resolve against that drive's current directory, not its root.
    ['a drive-relative path', 'C:foo'],
    ['a bare drive letter', 'C:']
  ])('falls back for %s on every platform', (_label, value) => {
    expect(resolveAbsoluteDirOverride(value, FALLBACK)).toBe(FALLBACK)
    expect(resolveAbsoluteDirOverride(value, FALLBACK)).toBe(FALLBACK)
    expect(resolveAbsoluteDirOverride(value, FALLBACK)).toBe(FALLBACK)
  })

  it.each([['C:\\Users\\ada\\.grok'], ['\\\\server\\share\\grok'], ['\\grok']])(
    'falls back for the Windows path %j on POSIX',
    (value) => {
      expect(resolveAbsoluteDirOverride(value, FALLBACK)).toBe(FALLBACK)
    }
  )

  it('defaults to the host platform', () => {
    const rooted = '/srv/sessions'
    expect(resolveAbsoluteDirOverride(rooted, FALLBACK)).toBe(rooted)
    expect(resolveAbsoluteDirOverride('rel/path', FALLBACK)).toBe(FALLBACK)
  })
})
