import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedSessionCookie } from './browser-session-cookie-snapshot-file'
import type * as SessionCookieSnapshotFileModule from './browser-session-cookie-snapshot-file'
import type * as SessionCookiePersistenceModule from './browser-session-cookie-persistence'

const mocks = vi.hoisted(() => {
  const files = new Map<string, unknown[]>()
  const clearMarkers = new Set<string>()
  const unreadable = new Set<string>()
  let readGate: (() => Promise<void>) | null = null
  return {
    files,
    clearMarkers,
    unreadable,
    sessions: new Map<string, unknown>(),
    sealable: { value: true },
    setReadGate: (gate: (() => Promise<void>) | null) => {
      readGate = gate
    },
    waitReadGate: async () => {
      if (readGate) {
        await readGate()
      }
    }
  }
})

vi.mock('electron', () => ({
  session: { fromPartition: (partition: string) => mocks.sessions.get(partition) }
}))
vi.mock('./browser-cookie-clear-store', () => ({
  readSessionCookieIdentities: async (target: ReturnType<typeof fakeSession>) =>
    target.jar.map(({ session: _session, ...cookie }) => cookie),
  openCookieClearStore: (target: ReturnType<typeof fakeSession>) => ({
    writeCookieIdentity: async ({ url: _url, ...cookie }: SavedSessionCookie & { url: string }) => {
      target.jar.push({ ...cookie, session: true })
    },
    dispose: () => {}
  })
}))
vi.mock('./browser-session-cookie-snapshot-file', async (importOriginal) => {
  const original = await importOriginal<typeof SessionCookieSnapshotFileModule>()
  return {
    ...original,
    sessionCookieSnapshotPath: (partition: string) => `/snapshots/${partition}.json`,
    canSealSessionCookies: async () => mocks.sealable.value,
    readSessionCookieSnapshot: async (filePath: string) => {
      await mocks.waitReadGate()
      return mocks.unreadable.has(filePath) ? null : (mocks.files.get(filePath) ?? [])
    },
    writeSessionCookieSnapshot: async (
      filePath: string,
      cookies: unknown[],
      isCurrent: () => boolean
    ) => {
      if (!isCurrent()) {
        return false
      }
      if (cookies.length === 0) {
        mocks.files.delete(filePath)
      } else {
        mocks.files.set(filePath, cookies)
      }
      return true
    },
    removeSessionCookieSnapshot: async (filePath: string) => {
      mocks.files.delete(filePath)
    },
    hasSessionCookieSnapshotFile: async (filePath: string) =>
      mocks.files.has(filePath) || mocks.unreadable.has(filePath),
    hasSessionCookieClearMarker: async (filePath: string) => mocks.clearMarkers.has(filePath),
    writeSessionCookieClearMarker: async (filePath: string) => {
      mocks.clearMarkers.add(filePath)
    },
    removeSessionCookieClearMarker: async (filePath: string) => {
      mocks.clearMarkers.delete(filePath)
    }
  }
})

let persistence: typeof SessionCookiePersistenceModule

type LiveCookie = SavedSessionCookie & { session: true }

function savedCookie(name: string, value = 'v', domain = 'example.test'): SavedSessionCookie {
  return {
    name,
    value,
    domain,
    hostOnly: true,
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'lax'
  }
}

function fakeSession(initial: SavedSessionCookie[] = []) {
  const jar: LiveCookie[] = initial.map((cookie) => ({ ...cookie, session: true }))
  const listeners = new Set<(...args: unknown[]) => void>()
  return {
    jar,
    listeners,
    cookies: {
      get: vi.fn(async () => jar),
      set: vi.fn(async (details: { name: string; value: string; url?: string }) => {
        const domain = details.url ? new URL(details.url).hostname : 'example.test'
        jar.push({ ...savedCookie(details.name, details.value, domain), session: true })
      }),
      flushStore: vi.fn(async () => {}),
      on: vi.fn((_event: string, listener: (...args: unknown[]) => void) =>
        listeners.add(listener)
      ),
      off: vi.fn((_event: string, listener: (...args: unknown[]) => void) =>
        listeners.delete(listener)
      )
    }
  }
}

const PARTITION = 'persist:quirky-browser-test'
const FILE = `/snapshots/${PARTITION}.json`

describe('browser session cookie persistence', () => {
  beforeEach(async () => {
    // The quit flag is module state, so each test gets its own copy.
    vi.resetModules()
    persistence = await import('./browser-session-cookie-persistence')
    vi.useFakeTimers()
    mocks.files.clear()
    mocks.clearMarkers.clear()
    mocks.unreadable.clear()
    mocks.sessions.clear()
    mocks.sealable.value = true
    mocks.setReadGate(null)
  })

  it('restores and saves partitioned sessions without collapsing them into one cookie', async () => {
    const first = {
      ...savedCookie('sid', 'first'),
      partitionKey: { topLevelSite: 'https://first.example', hasCrossSiteAncestor: true }
    }
    const second = {
      ...savedCookie('sid', 'second'),
      partitionKey: { topLevelSite: 'https://second.example', hasCrossSiteAncestor: false }
    }
    const domainCookie = { ...first, value: 'domain', domain: '.example.test', hostOnly: false }
    const target = fakeSession([first])
    mocks.sessions.set(PARTITION, target)
    mocks.files.set(FILE, [second, domainCookie])
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)
    expect(target.cookies.set).not.toHaveBeenCalled()
    expect(
      target.jar.map(({ value, partitionKey, hostOnly }) => [value, partitionKey, hostOnly])
    ).toEqual([
      [first.value, first.partitionKey, true],
      [second.value, second.partitionKey, true],
      [domainCookie.value, domainCookie.partitionKey, false]
    ])
    await persistence.flushBrowserSessionCookiesOnQuit()
    expect(mocks.files.get(FILE)).toEqual([first, second, domainCookie])
  })
  afterEach(async () => {
    await persistence.forgetBrowserSessionCookies(PARTITION)
    vi.useRealTimers()
  })

  it('puts saved session cookies back, without overriding one the jar already holds', async () => {
    const target = fakeSession([savedCookie('sid', 'newer')])
    mocks.sessions.set(PARTITION, target)
    mocks.files.set(FILE, [savedCookie('sid', 'older'), savedCookie('csrf')])
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)
    expect(target.cookies.set).toHaveBeenCalledTimes(1)
    expect(target.cookies.set).toHaveBeenCalledWith(expect.objectContaining({ name: 'csrf' }))
    expect(target.jar.find((cookie) => cookie.name === 'sid')?.value).toBe('newer')
  })

  it('writes what the jar holds at quit, so a removed cookie does not come back', async () => {
    const target = fakeSession()
    mocks.sessions.set(PARTITION, target)
    mocks.files.set(FILE, [savedCookie('sid'), savedCookie('csrf')])
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)
    target.jar.splice(
      target.jar.findIndex((cookie) => cookie.name === 'csrf'),
      1
    )
    await persistence.flushBrowserSessionCookiesOnQuit()
    expect(mocks.files.get(FILE)).toEqual([savedCookie('sid')])
  })

  it('never writes over a file it could not read', async () => {
    const target = fakeSession([savedCookie('fresh')])
    mocks.sessions.set(PARTITION, target)
    mocks.unreadable.add(FILE)
    mocks.files.set(FILE, [savedCookie('kept')])
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)
    await vi.advanceTimersByTimeAsync(60_000)
    await persistence.flushBrowserSessionCookiesOnQuit()
    expect(mocks.files.get(FILE)).toEqual([savedCookie('kept')])
  })

  it('forgets a partition without leaving a file to restore', async () => {
    const target = fakeSession([savedCookie('sid')])
    mocks.sessions.set(PARTITION, target)
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)
    await persistence.forgetBrowserSessionCookies(PARTITION)
    await persistence.flushBrowserSessionCookiesOnQuit()
    expect(mocks.files.has(FILE)).toBe(false)
    expect(target.listeners.size).toBe(0)
  })

  it('flushes Chromium and removes the saved snapshot immediately on a full clear so a crash keeps cookies cleared', async () => {
    const target = fakeSession()
    mocks.sessions.set(PARTITION, target)
    mocks.files.set(FILE, [savedCookie('sid')])
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)
    expect(target.jar.map((cookie) => cookie.name)).toEqual(['sid'])

    await persistence.clearWithSessionCookieSnapshotReset(PARTITION, async () => {
      target.jar.length = 0
    })

    // No timer advance and no quit flush — simulate an immediate crash right after the clear.
    expect(target.cookies.flushStore).toHaveBeenCalledTimes(1)
    expect(mocks.files.has(FILE)).toBe(false)
  })

  it('waits for an in-flight launch restore before running a cookie clear', async () => {
    const target = fakeSession()
    mocks.sessions.set(PARTITION, target)
    mocks.files.set(FILE, [savedCookie('sid')])

    let releaseRead!: () => void
    mocks.setReadGate(
      () =>
        new Promise<void>((resolve) => {
          releaseRead = resolve
        })
    )

    const restorePromise = persistence.restoreBrowserSessionCookiesForPartition(PARTITION)
    let clearRan = false
    const clearPromise = persistence.clearWithSessionCookieSnapshotReset(PARTITION, async () => {
      clearRan = true
      expect(target.jar.map((cookie) => cookie.name)).toEqual(['sid'])
      target.jar.length = 0
    })

    await Promise.resolve()
    expect(clearRan).toBe(false)

    releaseRead()
    await Promise.all([restorePromise, clearPromise])

    expect(clearRan).toBe(true)
    expect(target.jar).toEqual([])
    expect(mocks.files.has(FILE)).toBe(false)
  })

  it('does not delete or overwrite an unreadable snapshot on a full clear, and suppresses restoring it on later launches', async () => {
    const target = fakeSession([savedCookie('live')])
    mocks.sessions.set(PARTITION, target)
    mocks.unreadable.add(FILE)
    mocks.files.set(FILE, [savedCookie('kept')])
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)

    await persistence.clearWithSessionCookieSnapshotReset(PARTITION, async () => {
      target.jar.length = 0
    })

    expect(mocks.files.get(FILE)).toEqual([savedCookie('kept')])
    expect(mocks.clearMarkers.has(FILE)).toBe(true)
    expect(target.cookies.flushStore).toHaveBeenCalledTimes(1)

    // Simulate a restart where the previously unreadable file would now decrypt cleanly.
    vi.resetModules()
    persistence = await import('./browser-session-cookie-persistence')
    mocks.unreadable.delete(FILE)
    const restartedTarget = fakeSession()
    mocks.sessions.set(PARTITION, restartedTarget)

    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)
    expect(restartedTarget.cookies.set).not.toHaveBeenCalled()
    expect(restartedTarget.jar).toEqual([])
    expect(mocks.files.get(FILE)).toEqual([savedCookie('kept')])
  })

  it('rewrites only cleared cookies on a partial clear and keeps other saved sign-ins across a crash', async () => {
    const target = fakeSession()
    mocks.sessions.set(PARTITION, target)
    mocks.files.set(FILE, [
      savedCookie('SID', 'g', 'google.com'),
      savedCookie('gh', '1', 'github.com')
    ])
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)

    const { result, persisted } = await persistence.clearPartialWithSessionCookieSnapshot(
      PARTITION,
      { match: (cookie) => cookie.domain === 'google.com' },
      async () => {
        const index = target.jar.findIndex((cookie) => cookie.domain === 'google.com')
        if (index !== -1) {
          target.jar.splice(index, 1)
        }
        return 'cleared' as const
      }
    )

    expect(result).toBe('cleared')
    expect(persisted).toBe(true)
    expect(target.cookies.flushStore).toHaveBeenCalledTimes(1)
    expect(mocks.files.get(FILE)).toEqual([savedCookie('gh', '1', 'github.com')])
  })

  it('keeps an unreadable snapshot untouched on a partial clear and reports persisted false', async () => {
    const target = fakeSession([savedCookie('SID', 'g', 'google.com')])
    mocks.sessions.set(PARTITION, target)
    mocks.unreadable.add(FILE)
    mocks.files.set(FILE, [savedCookie('gh', '1', 'github.com')])
    await persistence.restoreBrowserSessionCookiesForPartition(PARTITION)

    const { result, persisted } = await persistence.clearPartialWithSessionCookieSnapshot(
      PARTITION,
      { match: (cookie) => cookie.domain === 'google.com' },
      async () => {
        target.jar.length = 0
        return 'cleared' as const
      }
    )

    expect(result).toBe('cleared')
    expect(persisted).toBe(false)
    expect(mocks.files.get(FILE)).toEqual([savedCookie('gh', '1', 'github.com')])
    expect(mocks.clearMarkers.has(FILE)).toBe(false)
  })
})
