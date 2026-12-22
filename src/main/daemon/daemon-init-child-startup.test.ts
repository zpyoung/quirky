import { describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from './types'
import { FAKE_DAEMON_ENTRY_PATH } from './daemon-init-test-harness'
import {
  daemonInit,
  fakeDaemonClient,
  forkNextDaemonChild,
  queueDaemonClient,
  startDaemonLauncher,
  unconnectableDaemonClient,
  useDaemonInitLifecycle,
  type FakeChild
} from './daemon-init-launch-fixture'

const {
  writeFileSyncMock,
  forkMock,
  checkDaemonHealthMock,
  unlinkOwnedDaemonPidFileMock,
  getProcessStartedAtMsMock,
  launchedStartedAtMs
} = daemonInit

async function startColdLauncher() {
  const started = await startDaemonLauncher()
  checkDaemonHealthMock.mockResolvedValue('unreachable')
  return started
}

function expectStartupListenersRemoved(child: FakeChild): void {
  for (const event of ['message', 'error', 'exit']) {
    expect(child.off).toHaveBeenCalledWith(event, expect.any(Function))
    expect(child.listenerCount(event)).toBe(0)
  }
}

describe('daemon-init: forked daemon reports ready', () => {
  useDaemonInitLifecycle()

  it('detaches listeners, IPC and stderr, and leaves PID publication to the child', async () => {
    const { launch } = await startColdLauncher()
    const child = forkNextDaemonChild({
      message: {
        type: 'ready',
        pid: 12345,
        startedAtMs: 1_000_000,
        linuxStartTicks: '4242',
        bootId: 'boot-a'
      }
    })

    await launch()

    expectStartupListenersRemoved(child)
    expect(child.stderr.off).toHaveBeenCalledWith('data', expect.any(Function))
    expect(child.stderr.destroy).toHaveBeenCalledOnce()
    expect(child.disconnect).toHaveBeenCalledOnce()
    expect(child.unref).toHaveBeenCalledOnce()
    expect(writeFileSyncMock).not.toHaveBeenCalled()
    const launchArgs = forkMock.mock.calls.at(-1)?.[1] ?? []
    expect(launchArgs).not.toContain('--login-session-watch')
    expect(launchArgs).toEqual(
      expect.arrayContaining([
        '--pid-record',
        `/fake/daemon/daemon-v${PROTOCOL_VERSION}.pid`,
        '--launch-nonce',
        expect.stringMatching(/^[0-9a-f-]{36}$/),
        '--entry-path',
        FAKE_DAEMON_ENTRY_PATH,
        '--app-version',
        '1.2.3',
        '--spawner-exec-path',
        process.execPath
      ])
    )
    expect(launchArgs[launchArgs.indexOf('--launch-nonce') + 1]).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('accepts the daemon self-reported start time when the OS query returns null', async () => {
    const { launch } = await startColdLauncher()
    getProcessStartedAtMsMock.mockReturnValue(null)
    launchedStartedAtMs.current = 1_700_000_123_456
    forkNextDaemonChild({
      message: { type: 'ready', pid: 12345, startedAtMs: 1_700_000_123_456 }
    })

    await launch()

    expect(writeFileSyncMock).not.toHaveBeenCalled()
  })
})

describe('daemon-init: forked daemon fails to start', () => {
  useDaemonInitLifecycle()

  it.each([
    [
      'changed endpoint identity',
      {
        getDaemonIdentity: vi.fn(() => ({
          pid: 999,
          startedAtMs: 900_000,
          launchNonce: 'stale-launch'
        }))
      }
    ],
    ['missing endpoint identity reader', {}]
  ])('rejects and reaps a child with %s before adoption', async (_case, identityMethods) => {
    const { launch } = await startColdLauncher()
    queueDaemonClient(fakeDaemonClient())
    queueDaemonClient(fakeDaemonClient())
    queueDaemonClient(fakeDaemonClient(identityMethods))
    const child = forkNextDaemonChild()
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      queueMicrotask(() => child.exit(0))
      return true
    })

    await expect(launch('/fake/daemon.pid', 'launch-new')).rejects.toThrow(
      'Daemon endpoint ownership changed during startup'
    )

    expect(kill).toHaveBeenCalledWith(12345, 'SIGTERM')
    expect(unlinkOwnedDaemonPidFileMock).toHaveBeenCalledWith(
      '/fake/daemon.pid',
      12345,
      'launch-new'
    )
  })

  it('keeps a live PID record after adoption failure and removes it on exact child exit', async () => {
    const { launch } = await startColdLauncher()
    const clients = Array.from({ length: 3 }, () =>
      unconnectableDaemonClient('adoption unavailable')
    )
    clients.forEach(queueDaemonClient)
    const child = forkNextDaemonChild()

    await expect(launch('/fake/daemon.pid', 'launch-delayed')).rejects.toThrow(
      'adoption unavailable'
    )

    expect(writeFileSyncMock).not.toHaveBeenCalled()
    expect(unlinkOwnedDaemonPidFileMock).not.toHaveBeenCalled()
    const usedClients = clients.slice(0, daemonInit.daemonClientMock.mock.calls.length)
    expect(usedClients.at(-1)?.disconnect).toHaveBeenCalledOnce()

    child.exit(0)
    expect(unlinkOwnedDaemonPidFileMock).toHaveBeenCalledWith(
      '/fake/daemon.pid',
      12345,
      'launch-delayed'
    )
  })

  it('kills and rejects a daemon whose readiness message omits its start time', async () => {
    const { launch } = await startColdLauncher()
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('already exited'), { code: 'ESRCH' })
    })
    const child = forkNextDaemonChild({ message: { type: 'ready', pid: 12345 } })

    await expect(launch()).rejects.toThrow('Daemon readiness identity is incomplete')

    expect(kill).toHaveBeenCalledWith(12345, 'SIGTERM')
    expect(writeFileSyncMock).not.toHaveBeenCalled()
    expect(child.disconnect).not.toHaveBeenCalled()
    expect(child.unref).toHaveBeenCalledOnce()
  })

  it('surfaces non-ESRCH startup termination errors and releases IPC', async () => {
    const signalError = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw signalError
    })
    const { launch } = await startColdLauncher()
    const child = forkNextDaemonChild({ message: { type: 'ready' }, connected: true })

    const error = await launch().catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AggregateError)
    expect(error).toHaveProperty('errors', [
      expect.objectContaining({ message: 'Daemon readiness identity is incomplete' }),
      signalError
    ])
    expect(child.disconnect).toHaveBeenCalledOnce()
    expect(child.unref).toHaveBeenCalledOnce()
  })

  it('settles with both errors when a malformed-ready child ignores SIGTERM and SIGKILL', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    const { launch } = await startColdLauncher()
    vi.useFakeTimers()
    const child = forkNextDaemonChild({ message: { type: 'ready' }, connected: true })

    const launched = launch().catch((caught: unknown) => caught)
    await vi.advanceTimersByTimeAsync(6_000)
    const error = await launched

    expect(error).toBeInstanceOf(AggregateError)
    expect(error).toHaveProperty(
      'message',
      expect.stringContaining('startup and child cleanup both failed')
    )
    expect(error).toHaveProperty('errors', [
      expect.objectContaining({ message: 'Daemon readiness identity is incomplete' }),
      expect.objectContaining({ message: 'Daemon did not exit after SIGKILL' })
    ])
    expect(kill).toHaveBeenNthCalledWith(1, 12345, 'SIGTERM')
    expect(kill).toHaveBeenNthCalledWith(2, 12345, 'SIGKILL')
    for (const event of ['message', 'error', 'exit']) {
      expect(child.listenerCount(event)).toBe(0)
    }
    expect(child.disconnect).toHaveBeenCalledOnce()
    expect(child.unref).toHaveBeenCalledOnce()
    expect(unlinkOwnedDaemonPidFileMock).not.toHaveBeenCalled()
  })

  it('removes detached daemon startup listeners after startup error', async () => {
    const { launch } = await startColdLauncher()
    const child = forkNextDaemonChild({ pid: null, error: new Error('startup failed') })

    await expect(launch()).rejects.toThrow('startup failed')

    expectStartupListenersRemoved(child)
    expect(child.disconnect).not.toHaveBeenCalled()
    expect(child.unref).toHaveBeenCalledOnce()
  })

  it('captures daemon startup stderr into the failure error', async () => {
    const { launch } = await startColdLauncher()
    const child = forkNextDaemonChild({
      pid: 4321,
      exitCode: 1,
      stderrTail: "Error: Cannot find module 'electron'\n"
    })

    const error = await launch('/fake/daemon.pid', 'failed-launch').catch(
      (caught: unknown) => caught
    )

    expect(error).toBeInstanceOf(Error)
    expect(error).toHaveProperty('message', expect.stringMatching(/Cannot find module 'electron'/))
    expect(error).toHaveProperty('message', expect.stringMatching(/Daemon stderr \(tail\)/))
    expect(unlinkOwnedDaemonPidFileMock).toHaveBeenCalledWith(
      '/fake/daemon.pid',
      4321,
      'failed-launch'
    )
    // Why: release the piped stderr so the detached daemon can't keep the parent event loop alive after failure.
    expect(child.stderr.destroy).toHaveBeenCalled()
  })
})
