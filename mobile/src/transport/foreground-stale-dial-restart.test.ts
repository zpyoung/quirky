import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockSockets } from '../test-support/mock-web-socket'
import { connect } from './rpc-client'
import { classifyConnection, verdictDisplayLabel } from './connection-health'
import { authenticate, latestSocket, useMockSocketClock } from './rpc-client-socket.test-fixture'

// A phone suspended mid-dial resumes 'connecting' or 'handshaking', where the foreground nudge
// must still redial rather than wait out a socket whose network path is gone.

vi.mock('./direct-e2ee-framing-policy', () => import('./legacy-direct-framing-test-policy'))
vi.mock('./e2ee', () => import('./prefixed-e2ee.test-fixture'))
vi.mock(
  './mobile-runtime-capability-negotiation',
  () => import('./immediate-capability-negotiation.test-fixture')
)

function label(client: ReturnType<typeof connect>, endpoint: string): string {
  return verdictDisplayLabel(
    classifyConnection({
      state: client.getState(),
      reconnectAttempts: client.getReconnectAttempt(),
      lastConnectedAt: client.getLastConnectedAt(),
      endpoint,
      nowMs: Date.now()
    })
  )
}

// Suspension moves the wall clock without running timers, so armed timers are still pending on resume.
function suspend(backgroundMs: number): void {
  for (const socket of mockSockets) {
    // iOS reclaims a suspended app's sockets without telling JS.
    socket.emitCloseOnClose = false
  }
  vi.setSystemTime(Date.now() + backgroundMs)
}

/** Waits out the current backoff, so the phone is suspended mid-dial rather than between dials. */
async function advanceUntilDialing(client: ReturnType<typeof connect>): Promise<void> {
  for (let elapsedMs = 0; elapsedMs <= 120_000; elapsedMs += 250) {
    if (client.getState() === 'connecting') {
      return
    }
    await vi.advanceTimersByTimeAsync(250)
  }
  throw new Error(`client never re-entered connecting (state=${client.getState()})`)
}

const TAILSCALE_ENDPOINT = 'ws://100.84.12.9:6769'

describe('foregrounding a phone that was suspended mid-dial', () => {
  useMockSocketClock()
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    return () => vi.restoreAllMocks()
  })

  /** A client that connected once and then lost its link, so it is backing off. */
  function connectThenDrop() {
    const client = connect(TAILSCALE_ENDPOINT, 'token', 'server-key')
    authenticate(latestSocket())
    expect(client.getState()).toBe('connected')
    latestSocket().close()
    expect(client.getState()).toBe('reconnecting')
    return client
  }

  it('abandons a dial that predates the foreground edge instead of waiting it out', async () => {
    const client = connectThenDrop()

    await vi.advanceTimersByTimeAsync(500)
    expect(client.getState()).toBe('connecting')
    const doomed = latestSocket()

    suspend(120_000)

    // Back in the app. The desktop is healthy and answering.
    const socketsBeforeForeground = mockSockets.length
    client.notifyForeground()

    expect(mockSockets.length).toBe(socketsBeforeForeground + 1)
    expect(latestSocket()).not.toBe(doomed)
    authenticate(latestSocket())
    expect(client.getState()).toBe('connected')
  })

  it('clears the escalated label once the foreground redial lands', async () => {
    const client = connectThenDrop()
    for (let dial = 0; dial < 4; dial++) {
      await vi.advanceTimersByTimeAsync(12_000 + 60_000)
    }
    // Four failed dials is past WARNING_ATTEMPTS, so the card reads "Can't
    // connect — check Tailscale" rather than a neutral "Connecting…".
    expect(label(client, TAILSCALE_ENDPOINT)).toBe("Can't connect — check Tailscale")
    await advanceUntilDialing(client)
    const doomed = latestSocket()

    suspend(120_000)
    client.notifyForeground()

    expect(latestSocket()).not.toBe(doomed)
    authenticate(latestSocket())
    expect(client.getState()).toBe('connected')
    expect(client.getReconnectAttempt()).toBe(0)
    expect(label(client, TAILSCALE_ENDPOINT)).toBe('Connected')

    client.close()
  })

  it('keeps escalating when the user checks back repeatedly during a real outage', async () => {
    const client = connectThenDrop()

    // The desktop really is gone. Abandoning the stale dial must book the failure
    // it represents, or each visit resets the counter faster than it can climb and
    // the card reassures the user with "Connecting…" indefinitely (issue #10119).
    for (let visit = 0; visit < 14; visit++) {
      await advanceUntilDialing(client)
      suspend(30_000)
      client.notifyForeground()
    }

    expect(client.getReconnectAttempt()).toBeGreaterThanOrEqual(12)
    expect(label(client, TAILSCALE_ENDPOINT)).toBe("Can't reach desktop — check Tailscale")

    // And the escalation is not sticky: the desktop comes back, the card clears.
    authenticate(latestSocket())
    expect(label(client, TAILSCALE_ENDPOINT)).toBe('Connected')

    client.close()
  })

  it('leaves a dial opened after the foreground edge alone', async () => {
    const client = connectThenDrop()
    await vi.advanceTimersByTimeAsync(500)
    const fresh = latestSocket()
    expect(client.getState()).toBe('connecting')

    // A Wi-Fi→cellular handoff fires a second revival nudge right behind the
    // AppState one. It must not churn the dial that the first nudge just opened.
    client.notifyForeground()
    const afterFirstNudge = latestSocket()
    client.notifyForeground()
    client.notifyForeground()

    expect(latestSocket()).toBe(afterFirstNudge)
    expect(fresh.endpoint).toBe(TAILSCALE_ENDPOINT)

    client.close()
  })

  it('abandons a handshake stalled across the suspension', async () => {
    const client = connectThenDrop()
    await vi.advanceTimersByTimeAsync(500)

    // The upgrade completed but the desktop never sent e2ee_ready before the
    // phone was suspended — the classic wedged relay/Tailscale half-open.
    latestSocket().open()
    expect(client.getState()).toBe('handshaking')
    const wedged = latestSocket()

    suspend(120_000)
    client.notifyForeground()

    expect(latestSocket()).not.toBe(wedged)
    authenticate(latestSocket())
    expect(client.getState()).toBe('connected')

    client.close()
  })
})
