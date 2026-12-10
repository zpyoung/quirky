// A packaged daemon left over from before an update, kept because it was busy, is replaced once its
// terminals drain.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { stale } = vi.hoisted(() => ({ stale: { value: true } }))
vi.mock('./daemon-bundle-staleness', () => ({
  isDaemonStaleForCurrentBundle: async () => stale.value
}))

import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { STALE_BUNDLE_RECHECK_MS } from './stale-bundle-recheck'

let live: { sessions: number; relays: number }

function staleAdapter(): { adapter: DaemonPtyAdapter; respawns: string[] } {
  const respawns: string[] = []
  const adapter = new DaemonPtyAdapter({
    socketPath: '/nonexistent',
    tokenPath: '/nonexistent',
    runtimeDir: '/nonexistent-runtime',
    packagedAppVersion: '1.4.291',
    respawn: async (reason) => {
      respawns.push(reason)
    }
  })
  Object.assign(adapter, {
    ensureConnected: async () => {},
    client: {
      ensureConnected: async () => {},
      disconnect: () => {},
      request: async (method: string) => {
        if (method !== 'listSessions') {
          throw new Error(`unexpected ${method}`)
        }
        return {
          sessions: Array.from({ length: live.sessions }, (_, index) => ({
            sessionId: `s-${index}`,
            isAlive: true
          })),
          liveRelays: live.relays
        }
      }
    }
  })
  return { adapter, respawns }
}

beforeEach(() => {
  vi.useFakeTimers()
  stale.value = true
  live = { sessions: 1, relays: 1 }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps re-checking a busy stale daemon and replaces it at its first idle check', async () => {
  const { adapter, respawns } = staleAdapter()
  adapter.watchStaleBundleDaemon()

  // A live terminal: preserved, and looked at again later.
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual([])

  live = { sessions: 0, relays: 0 }
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual(['stale_bundle'])
  adapter.dispose()
})

it('stops once the daemon is current, and never fires after dispose', async () => {
  const current = staleAdapter()
  stale.value = false
  current.adapter.watchStaleBundleDaemon()
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  live = { sessions: 0, relays: 0 }
  stale.value = true
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS * 3)
  expect(current.respawns).toEqual([])

  const disposed = staleAdapter()
  disposed.adapter.watchStaleBundleDaemon()
  disposed.adapter.dispose()
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS * 3)
  expect(disposed.respawns).toEqual([])
})

it('watches nothing for an unpackaged (dev) app', async () => {
  const respawns: string[] = []
  const adapter = new DaemonPtyAdapter({
    socketPath: '/nonexistent',
    tokenPath: '/nonexistent',
    runtimeDir: '/nonexistent-runtime',
    packagedAppVersion: null,
    respawn: async (reason) => {
      respawns.push(reason)
    }
  })
  live = { sessions: 0, relays: 0 }
  adapter.watchStaleBundleDaemon()
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS * 2)
  expect(respawns).toEqual([])
})
