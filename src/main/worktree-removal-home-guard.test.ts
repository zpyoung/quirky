import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeOs from 'node:os'

const homedirMock = vi.hoisted(() => vi.fn<() => string>())

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: homedirMock }
})

const {
  CLIENT_REMOVAL_HOME,
  executionHostRemovalHome,
  isHomeDirectoryRemovalPath,
  isRemovalHomeAuthorityResolved
} = await import('./worktree-removal-home-guard')

function isHome(
  worktreePath: string,
  home: Parameters<typeof isHomeDirectoryRemovalPath>[1]
): boolean {
  return isHomeDirectoryRemovalPath(worktreePath, home)
}

function withProcessPlatform<T>(platform: NodeJS.Platform, callback: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform })
  try {
    return callback()
  } finally {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  }
}

beforeEach(() => {
  homedirMock.mockClear()
  homedirMock.mockReturnValue('/Users/ci')
})

describe('path-shape home detection', () => {
  it.each([
    ['/home', true],
    ['/root', true],
    ['/Users', true],
    ['/home/alice', true],
    ['/Users/alice', true],
    ['/home/alice/wt/foo', false],
    ['/Users/alice/wt/foo', false],
    ['/opt/src/checkout', false]
  ])('POSIX %s -> %s', (worktreePath, expected) => {
    expect(isHome(worktreePath, CLIENT_REMOVAL_HOME)).toBe(expected)
  })
})

describe('whose home the guard consults', () => {
  it('still consults the client homedir for a reported path', () => {
    homedirMock.mockReturnValue('/srv/homes/ci')
    expect(withProcessPlatform('linux', () => isHome('/srv', CLIENT_REMOVAL_HOME))).toBe(true)
    expect(
      withProcessPlatform('linux', () => isHome('/srv/homes/ci/wt', CLIENT_REMOVAL_HOME))
    ).toBe(false)
  })

  it('protects a non-standard home the execution host reported', () => {
    homedirMock.mockReturnValue('/Users/ci')
    const hostHome = executionHostRemovalHome('/srv/homes/alice')
    expect(isHome('/srv/homes/alice', hostHome)).toBe(true)
    // Without the host's answer the same path has no recognisable home shape,
    // which is exactly why the client home must not stand in for it.
    expect(isHome('/srv/homes/alice', CLIENT_REMOVAL_HOME)).toBe(false)
  })

  it('reports an unanswered execution host as unresolved, never as this client s home', () => {
    // `null` is `unverifiable`. The client's home coincides with the remote path here, and must
    // still not be the thing that answers — the shape rules are all that is left.
    homedirMock.mockReturnValue('/srv/homes/alice')
    expect(isRemovalHomeAuthorityResolved(executionHostRemovalHome(null))).toBe(false)
    expect(isHome('/srv/homes/alice', executionHostRemovalHome(null))).toBe(false)
    expect(isHome('/home/alice', executionHostRemovalHome(null))).toBe(true)
    expect(homedirMock).not.toHaveBeenCalled()
  })

  it('treats an empty execution-host home as unknown rather than as a resolved answer', () => {
    // An empty `$HOME` is an absent answer; normalising it here keeps the authority type honest
    // instead of leaving `''` to read as "resolved" at every consumer.
    expect(executionHostRemovalHome('')).toEqual({ kind: 'executionHost', homePath: null })
    expect(isRemovalHomeAuthorityResolved(executionHostRemovalHome(''))).toBe(false)
  })

  it('treats the client and an answering host as resolved', () => {
    expect(isRemovalHomeAuthorityResolved(CLIENT_REMOVAL_HOME)).toBe(true)
    expect(isRemovalHomeAuthorityResolved(executionHostRemovalHome('/srv/homes/alice'))).toBe(true)
  })

  it('keeps a linked worktree under the execution host home deletable', () => {
    expect(
      isHome('/srv/homes/alice/wt/feature', executionHostRemovalHome('/srv/homes/alice'))
    ).toBe(false)
  })
})
