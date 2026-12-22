import { describe, expect, it, vi } from 'vitest'
import { DAEMON_RECOVERY_BUDGET_MS } from './daemon-recovery-budget'
import {
  daemonInit,
  fakeDaemonClient,
  forkNextDaemonChild,
  queueDaemonClient,
  startDaemonLauncher,
  unconnectableDaemonClient,
  useDaemonInitLifecycle
} from './daemon-init-launch-fixture'

const {
  readFileSyncMock,
  forkMock,
  checkDaemonHealthMock,
  getDaemonLaunchIdentityMock,
  killStaleDaemonMock,
  replaceDaemonPidFileMock,
  netConnectMock,
  probeSocketExistsMock
} = daemonInit

const SOCKET_OWNER = { pid: 101, startedAtMs: 1_000_000, launchNonce: 'socket-owner' }
const STALE_RECORD = JSON.stringify({
  pid: 202,
  startedAtMs: 2_000_000,
  launchNonce: 'stale-owner'
})
const REPAIRED = '[daemon] Repaired daemon PID ownership to match the authenticated endpoint'

describe('daemon-init: adopting the daemon on the endpoint', () => {
  useDaemonInitLifecycle()

  it('adopts the winner when a launched daemon loses the endpoint race', async () => {
    // Why: losing the publish race is an expected outcome, not a crash. Reporting it as a
    // startup failure strands this app on local non-persistent PTYs beside a healthy daemon.
    const { launch } = await startDaemonLauncher({ macosLoginSessionWatch: true })
    // Force the replace-and-launch path; otherwise the launcher adopts the healthy daemon and
    // never forks, and this test would pass without exercising anything.
    getDaemonLaunchIdentityMock.mockReturnValueOnce('mismatch')
    // Why the exit code and not the message: the launcher settles on exit, so keying
    // adoption off the notification alone could lose that race.
    forkNextDaemonChild({ pid: 24680, exitCode: 20 })

    // A handle rather than a rejection means the incumbent was adopted.
    await expect(launch()).resolves.toMatchObject({ shutdown: expect.any(Function) })
    // Guard against passing for the wrong reason: the adoption must follow a real launch.
    expect(forkMock).toHaveBeenCalledTimes(1)
  })

  it('holds a full adoption pair before a healthy launcher resolves', async () => {
    const { launch } = await startDaemonLauncher()
    const events: string[] = []
    const connect = async (): Promise<void> => {
      events.push('full-pair')
    }
    const client = fakeDaemonClient({
      ensureConnected: vi.fn(connect),
      ensureConnectedWithin: vi.fn(connect)
    })
    queueDaemonClient(client)
    checkDaemonHealthMock.mockImplementationOnce(async () => {
      events.push('health')
      return 'healthy'
    })

    const handle = await launch()

    expect(events[0]).toBe('full-pair')
    expect(events.indexOf('full-pair')).toBeLessThan(events.indexOf('health'))
    expect(client.disconnect).not.toHaveBeenCalled()
    handle.releaseAdoptionLease?.()
    expect(client.disconnect).toHaveBeenCalledOnce()
  })

  // Why the second row: the mismatched record's metadata belongs to another daemon, so freshness
  // and host-pinning fields must come from the authenticated owner — a record without appVersion
  // reads as a permanently stale bundle. The install path deliberately contains a space:
  // re-parsing it out of a space-joined command line truncated it.
  // Why the third row: fail open. Losing every persistent terminal because a pid file write
  // failed is a far worse outcome than a record that disagrees with the endpoint.
  it.each([
    {
      name: 'repairs a stale PID record to the authenticated socket owner before adoption',
      identity: SOCKET_OWNER,
      records: [STALE_RECORD, JSON.stringify(SOCKET_OWNER)],
      writable: true,
      warning: REPAIRED
    },
    {
      name: 'republishes the endpoint owner launch metadata into a repaired PID record',
      identity: {
        ...SOCKET_OWNER,
        entryPath: '/Applications/Quirky 2.app/Contents/out/main/daemon-entry.js',
        appVersion: '9.9.9',
        spawnerExecPath: '/Applications/Quirky 2.app/Contents/MacOS/Quirky'
      },
      records: [STALE_RECORD],
      writable: true,
      warning: REPAIRED
    },
    {
      name: 'adopts the authenticated endpoint even when the PID record cannot be repaired',
      identity: SOCKET_OWNER,
      records: [STALE_RECORD],
      writable: false,
      warning:
        '[daemon] Could not repair daemon PID ownership; adopting the authenticated endpoint anyway'
    }
  ])('$name', async ({ identity, records, writable, warning }) => {
    const { launch } = await startDaemonLauncher()
    // A copy, so the expected record below cannot change with what the launcher was handed.
    queueDaemonClient(fakeDaemonClient({ getDaemonIdentity: vi.fn(() => ({ ...identity })) }))
    for (const record of records) {
      readFileSyncMock.mockReturnValueOnce(record)
    }
    if (!writable) {
      replaceDaemonPidFileMock.mockReturnValueOnce(false)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const handle = await launch('/fake/daemon.pid', 'unused')

    expect(handle).toBeDefined()
    // The healthy daemon is adopted, not replaced.
    expect(forkMock).not.toHaveBeenCalled()
    expect(replaceDaemonPidFileMock).toHaveBeenCalledWith('/fake/daemon.pid', identity)
    expect(warn).toHaveBeenCalledWith(warning)
    handle.releaseAdoptionLease?.()
  })

  it('degrades instead of forking beside a daemon that could not be confirmed stopped', async () => {
    const { launch } = await startDaemonLauncher()
    checkDaemonHealthMock.mockResolvedValue('unreachable')
    // Why: forking beside a survivor is exactly how the endpoint owner and the session host
    // diverge — one daemon answers the socket while another hosts the visible terminals. But
    // refusing outright would leave the user with no daemon at all, and something demonstrably
    // still answers the endpoint, so adopt it degraded: live sessions keep working.
    killStaleDaemonMock.mockResolvedValueOnce({ killed: false, liveOwnerSurvived: true })
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const handle = await launch('/fake/daemon.pid', 'launch-new')

    expect(handle.mode).toBe('degraded-new-pty-fallback')
    expect(forkMock).not.toHaveBeenCalled()
    handle.releaseAdoptionLease?.()
  })

  it('rescues the endpoint owner with a full probe window after the recovery budget is spent', async () => {
    // Why: this last-resort probe runs AFTER the budget — past the kill, the fork and the lease —
    // so anything clamped to the remainder is a ~1ms probe that loses to its own timer against a
    // live socket, and the rescue that saves every persistent session degrades into total loss.
    const { launch } = await startDaemonLauncher()
    checkDaemonHealthMock.mockResolvedValue('unreachable')
    const clock = { now: 1_700_000_000_000 }
    vi.spyOn(Date, 'now').mockImplementation(() => clock.now)
    // The real post-deadline tail: kill, fork and lease all run after recovery has decided.
    killStaleDaemonMock.mockImplementationOnce(async () => {
      clock.now += DAEMON_RECOVERY_BUDGET_MS + 5_000
      return { killed: true, liveOwnerSurvived: false }
    })
    queueDaemonClient(fakeDaemonClient())
    queueDaemonClient(fakeDaemonClient())
    // The fresh child lost the endpoint to another daemon: the lease rejects on identity.
    queueDaemonClient(
      fakeDaemonClient({
        getDaemonIdentity: vi.fn(() => ({
          pid: 999,
          startedAtMs: 900_000,
          launchNonce: 'stale-launch'
        }))
      })
    )
    const child = forkNextDaemonChild()
    vi.spyOn(process, 'kill').mockImplementation(() => {
      queueMicrotask(() => child.exit(0))
      return true
    })
    probeSocketExistsMock.mockReturnValue(true)
    // A loaded host answers late but well inside probeDaemonSocket's own 1s default.
    netConnectMock.mockImplementation(() => ({
      on(event: string, callback: () => void) {
        if (event === 'connect') {
          setTimeout(callback, 500)
        }
        return this
      },
      removeListener() {
        return this
      },
      destroy() {}
    }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const handle = await launch('/fake/daemon.pid', 'launch-new')

    expect(handle.mode).toBe('degraded-new-pty-fallback')
    handle.releaseAdoptionLease?.()
  })

  it('disconnects every temporary client when healthy adoption fails', async () => {
    const { launch } = await startDaemonLauncher()
    const initial = unconnectableDaemonClient('initial adoption failed')
    const replacement = unconnectableDaemonClient('replacement adoption failed')
    queueDaemonClient(initial)
    queueDaemonClient(replacement)

    await expect(launch()).rejects.toThrow('replacement adoption failed')

    expect(initial.disconnect).toHaveBeenCalledOnce()
    expect(replacement.disconnect).toHaveBeenCalledOnce()
    expect(forkMock).not.toHaveBeenCalled()
  })
})
