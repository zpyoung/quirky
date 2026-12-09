import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedSessionCookie } from './browser-session-cookie-snapshot-file'
import type * as SessionCookieSnapshotFileModule from './browser-session-cookie-snapshot-file'
import type * as SessionCookiePersistenceModule from './browser-session-cookie-persistence'

const mocks = vi.hoisted(() => {
  const files = new Map<string, unknown[]>()
  const unreadable = new Set<string>()
  return {
    files,
    unreadable,
    sessions: new Map<string, unknown>(),
    sealable: { value: true }
  }
})

vi.mock('electron', () => ({
  session: { fromPartition: (partition: string) => mocks.sessions.get(partition) }
}))
vi.mock('./browser-session-cookie-snapshot-file', async (importOriginal) => {
  const original = await importOriginal<typeof SessionCookieSnapshotFileModule>()
  return {
    ...original,
    sessionCookieSnapshotPath: (partition: string) => `/snapshots/${partition}.json`,
    canSealSessionCookies: () => mocks.sealable.value,
    readSessionCookieSnapshot: async (filePath: string) =>
      mocks.unreadable.has(filePath) ? null : (mocks.files.get(filePath) ?? []),
    writeSessionCookieSnapshot: async (filePath: string, cookies: unknown[]) => {
      if (cookies.length === 0) {
        mocks.files.delete(filePath)
      } else {
        mocks.files.set(filePath, cookies)
      }
    },
    removeSessionCookieSnapshot: async (filePath: string) => {
      mocks.files.delete(filePath)
    }
  }
})

let persistence: typeof SessionCookiePersistenceModule

type LiveCookie = SavedSessionCookie & { session: true }

function savedCookie(name: string, value = 'v'): SavedSessionCookie {
  return {
    name,
    value,
    domain: 'example.test',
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
      set: vi.fn(async (details: { name: string; value: string }) => {
        jar.push({ ...savedCookie(details.name, details.value), session: true })
      }),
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
    mocks.unreadable.clear()
    mocks.sessions.clear()
    mocks.sealable.value = true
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
})
