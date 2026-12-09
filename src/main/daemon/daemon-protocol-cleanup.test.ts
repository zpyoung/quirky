import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state: {
    identityPid: number
    providerRelayKeep: boolean
    connectError: Error | null
    request: ReturnType<typeof vi.fn>
    killStaleDaemon: ReturnType<typeof vi.fn>
  } = {
    identityPid: 4288,
    providerRelayKeep: false,
    connectError: null,
    request: vi.fn(async () => ({ sessions: [] })),
    killStaleDaemon: vi.fn(async () => ({ killed: true, liveOwnerSurvived: false }))
  }
  return state
})

vi.mock('./daemon-launch-paths', () => ({ probeDaemonSocket: vi.fn(async () => true) }))
vi.mock('./daemon-stale-kill', () => ({ killStaleDaemon: mocks.killStaleDaemon }))
vi.mock('./client', () => ({
  DaemonClient: class {
    async ensureConnected(): Promise<void> {
      if (mocks.connectError) {
        throw mocks.connectError
      }
    }
    getDaemonIdentity() {
      return {
        pid: mocks.identityPid,
        startedAtMs: 1,
        launchNonce: 'n',
        ...(mocks.providerRelayKeep ? { providerRelayKeep: true } : {})
      }
    }
    request = mocks.request
    disconnect(): void {}
  }
}))

import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'

afterEach(() => {
  mocks.identityPid = 4288
  mocks.providerRelayKeep = false
  mocks.connectError = null
  vi.clearAllMocks()
})

it.each([
  {
    case: 'running and ended relays',
    counts: { liveRelays: 4, runningRelays: 2 },
    killedRelayCount: 2
  },
  { case: 'a live-only census', counts: { liveRelays: 4 }, killedRelayCount: 4 },
  {
    case: 'ended relays only',
    counts: { liveRelays: 4, runningRelays: 0 },
    killedRelayCount: undefined
  },
  { case: 'a PTY-only peer', counts: {}, killedRelayCount: undefined }
])('keeps the PTY kill count separate with $case', async ({ counts, killedRelayCount }) => {
  mocks.request.mockResolvedValueOnce({
    sessions: [{ isAlive: true }, { isAlive: false }],
    ...counts
  })
  const result = await cleanupDaemonForProtocol('/runtime', 1, 4288)
  expect(result).toMatchObject({ cleaned: true, killedCount: 1 })
  expect(result.killedRelayCount).toBe(killedRelayCount)
})

it('keeps a daemon that started a chat after the idle census', async () => {
  mocks.providerRelayKeep = true
  mocks.request.mockResolvedValueOnce({ sessions: [], liveRelays: 0 })
  mocks.request.mockResolvedValueOnce({ relaysKept: true })

  await expect(
    cleanupDaemonForProtocol('/runtime', 52, undefined, { preserveLiveRelays: 'known' })
  ).resolves.toEqual({ cleaned: false, killedCount: 0, preservedLiveRelays: true })
  expect(mocks.request).toHaveBeenCalledWith('shutdown', {
    killSessions: true,
    preserveLiveRelays: true
  })
  expect(mocks.killStaleDaemon).not.toHaveBeenCalled()
})

describe('cleanupDaemonForProtocol with an expected owner', () => {
  it('never shuts down a different endpoint owner', async () => {
    mocks.identityPid = 9000
    await expect(cleanupDaemonForProtocol('/runtime', 1, 4288)).rejects.toThrow(
      'owned by a different daemon'
    )
    expect(mocks.request).not.toHaveBeenCalledWith('shutdown', expect.anything())
    expect(mocks.killStaleDaemon).not.toHaveBeenCalled()
  })

  it('never falls back to a pid kill when the owner cannot be verified', async () => {
    mocks.connectError = new Error('connect failed')
    await expect(cleanupDaemonForProtocol('/runtime', 1, 4288)).rejects.toThrow(
      'could not be verified'
    )
    expect(mocks.killStaleDaemon).not.toHaveBeenCalled()
  })

  it('keeps the untargeted pid-kill fallback for unreachable daemons', async () => {
    mocks.connectError = new Error('connect failed')
    await expect(cleanupDaemonForProtocol('/runtime', 1)).resolves.toMatchObject({ cleaned: true })
    expect(mocks.killStaleDaemon).toHaveBeenCalledOnce()
  })
})
