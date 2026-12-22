import { describe, expect, it, vi } from 'vitest'
import {
  FAKE_APP_OUT_MAIN_PATH,
  FAKE_DAEMON_ENTRY_PATH,
  FAKE_RUNTIME_DIR
} from './daemon-init-test-harness'
import {
  daemonInit,
  expectDaemonKept,
  expectDaemonReplaced,
  forkNextDaemonChild,
  inventoryClient,
  liveSessions,
  queueDaemonClient,
  startDaemonLauncher,
  unconnectableDaemonClient,
  useDaemonInitLifecycle
} from './daemon-init-launch-fixture'

const {
  getAppPathMock,
  isPackagedMock,
  probeSocketExistsMock,
  forkMock,
  checkDaemonHealthMock,
  getMacDaemonSystemResolverHealthMock,
  getMacDaemonTccAttributionHealthMock,
  getDaemonLaunchIdentityMock,
  isDaemonStaleForCurrentBundleMock,
  killStaleDaemonMock,
  mockConnectedAdoptionClientOnce
} = daemonInit

const ENDPOINT = [FAKE_RUNTIME_DIR, '/fake/socket', '/fake/token'] as const

function expectLaunchIdentityChecked(): void {
  expect(getDaemonLaunchIdentityMock).toHaveBeenCalledWith(...ENDPOINT, FAKE_DAEMON_ENTRY_PATH)
}

function expectBundleStalenessChecked(): void {
  expect(isDaemonStaleForCurrentBundleMock).toHaveBeenCalledWith(...ENDPOINT, '1.2.3')
}

function expectResolverDecided(): void {
  expect(getMacDaemonSystemResolverHealthMock).toHaveBeenCalledWith('/fake/socket', '/fake/token')
  expect(getDaemonLaunchIdentityMock).not.toHaveBeenCalled()
}

function otherAppPath(): void {
  getDaemonLaunchIdentityMock.mockReturnValueOnce('mismatch')
}

function brokenResolver(): void {
  getMacDaemonSystemResolverHealthMock.mockReturnValueOnce('unhealthy')
}

function failingHealthCheck(): void {
  checkDaemonHealthMock.mockResolvedValueOnce('unreachable')
}

function staleBundle(): void {
  isPackagedMock.mockReturnValue(true)
  isDaemonStaleForCurrentBundleMock.mockReturnValueOnce(true)
}

function severedAttribution(): void {
  getMacDaemonTccAttributionHealthMock.mockResolvedValueOnce('severed')
}

const oneLiveOneDead = {
  sessions: [
    { sessionId: 'wt-1@@live', isAlive: true },
    { sessionId: 'wt-1@@dead', isAlive: false }
  ]
}
const unverifiable = new Error('listSessions failed')

describe('daemon-init: keeps a daemon that may still own work', () => {
  useDaemonInitLifecycle()

  it.each<{ when: string; arrange: () => void; inventory: object; verify?: () => void }>([
    {
      when: 'it was launched from another app path and owns live sessions',
      arrange: otherAppPath,
      inventory: oneLiveOneDead,
      verify: expectLaunchIdentityChecked
    },
    {
      when: 'it was launched from another app path and session state is unverifiable',
      arrange: otherAppPath,
      inventory: unverifiable
    },
    {
      when: 'its macOS resolver is broken and it owns live sessions',
      arrange: brokenResolver,
      inventory: oneLiveOneDead,
      verify: expectResolverDecided
    },
    {
      when: 'its macOS resolver is broken and session state is unverifiable',
      arrange: brokenResolver,
      inventory: unverifiable,
      verify: expectResolverDecided
    },
    {
      when: 'it fails the health check but owns live sessions',
      arrange: failingHealthCheck,
      inventory: liveSessions(1)
    },
    {
      when: 'its bundle is stale and it owns a live PTY',
      arrange: staleBundle,
      inventory: liveSessions(1),
      verify: expectBundleStalenessChecked
    },
    {
      when: 'its bundle is stale and it owns uncollected relay output',
      arrange: staleBundle,
      inventory: { sessions: [], liveRelays: 1, runningRelays: 0 },
      verify: expectBundleStalenessChecked
    },
    {
      // Why: live sessions must veto replacement — the Settings surface owns the remedy instead.
      when: 'its TCC attribution is severed but it owns live sessions',
      arrange: severedAttribution,
      inventory: liveSessions(1)
    }
  ])('preserves the daemon when $when', async ({ arrange, inventory, verify }) => {
    const { launch } = await startDaemonLauncher({ macosLoginSessionWatch: true })
    const sessions = inventoryClient(inventory)
    mockConnectedAdoptionClientOnce()
    queueDaemonClient(sessions)
    arrange()

    await expect(launch()).resolves.toBeDefined()

    verify?.()
    expect(sessions.request).toHaveBeenCalledWith('listSessions', undefined, expect.any(Number))
    expect(sessions.disconnect).toHaveBeenCalledOnce()
    expectDaemonKept()
  })

  it('marks a preserved daemon as degraded when its PTY spawn health check fails', async () => {
    const { launch } = await startDaemonLauncher()
    const sessions = inventoryClient(liveSessions(1))
    mockConnectedAdoptionClientOnce()
    queueDaemonClient(sessions)
    checkDaemonHealthMock.mockResolvedValueOnce('pty-spawn-unhealthy')

    const handle = await launch()

    expect(sessions.request).toHaveBeenCalledWith('listSessions', undefined, expect.any(Number))
    expect(handle.mode).toBe('degraded-new-pty-fallback')
    expectDaemonKept()
  })

  it('preserves a packaged healthy daemon when its app bundle is current', async () => {
    const { launch } = await startDaemonLauncher()
    isPackagedMock.mockReturnValue(true)

    await launch()

    expectLaunchIdentityChecked()
    expectBundleStalenessChecked()
    expectDaemonKept()
  })
})

describe('daemon-init: replaces a daemon that would lose nothing', () => {
  useDaemonInitLifecycle()

  it.each<{ when: string; arrange: () => void; verify?: () => void; extraArgs?: string[] }>([
    {
      when: 'it was launched from another app path',
      arrange: otherAppPath,
      verify: expectLaunchIdentityChecked,
      extraArgs: ['--login-session-watch']
    },
    {
      when: 'its macOS resolver is broken',
      arrange: brokenResolver,
      verify: expectResolverDecided
    },
    { when: 'it fails the health check', arrange: failingHealthCheck },
    {
      when: 'its bundle predates the current app',
      arrange: staleBundle,
      verify: () => {
        expectBundleStalenessChecked()
        expect(getMacDaemonTccAttributionHealthMock).not.toHaveBeenCalled()
      }
    },
    {
      when: 'its macOS TCC attribution is severed',
      arrange: severedAttribution,
      extraArgs: ['--login-session-watch']
    },
    {
      when: 'it fails the health check and its pipe is dead',
      arrange: () => {
        queueDaemonClient(unconnectableDaemonClient('daemon is wedged'))
        failingHealthCheck()
      }
    }
  ])('replaces an idle daemon when $when', async ({ arrange, verify, extraArgs = [] }) => {
    const { launch } = await startDaemonLauncher({
      macosLoginSessionWatch: extraArgs.length > 0
    })
    arrange()
    forkNextDaemonChild()

    await launch()

    verify?.()
    expectDaemonReplaced(...extraArgs)
  })

  it('uses the direct daemon entry when Electron app path is already out/main', async () => {
    probeSocketExistsMock.mockImplementation((p?: string) => p === FAKE_DAEMON_ENTRY_PATH)
    const { launch } = await startDaemonLauncher()
    getAppPathMock.mockReturnValue(FAKE_APP_OUT_MAIN_PATH)
    checkDaemonHealthMock.mockResolvedValue('unreachable')
    forkNextDaemonChild()

    await launch()

    expectDaemonReplaced()
  })

  it('stays silent about replacing a daemon on a cold start, where there is none', async () => {
    // Why: a first launch reaches the same replace fall-through (unreachable health,
    // no socket, nothing to probe); announcing a replacement there reports killing a
    // daemon that never existed, on the most common path there is.
    const { launch } = await startDaemonLauncher()
    // Both pre-spawn probes fail: nothing ever answers, so no session count is observed.
    queueDaemonClient(unconnectableDaemonClient('connect ENOENT'))
    queueDaemonClient(unconnectableDaemonClient('connect ENOENT'))
    checkDaemonHealthMock.mockResolvedValueOnce('unreachable')
    forkNextDaemonChild()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await launch()

    expect(forkMock).toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Replacing daemon that failed the health check')
    )
  })

  it('adopts a healthy daemon whose pid-file identity cannot be verified (null startedAtMs metadata)', async () => {
    // Why: startedAtMs null (all pre-fix Windows pid files) → identity 'unknown'; a live daemon must ADOPT, not replace.
    const { launch } = await startDaemonLauncher()
    getDaemonLaunchIdentityMock.mockReturnValueOnce('unknown')
    isPackagedMock.mockReturnValue(true)

    await launch()

    expect(killStaleDaemonMock).not.toHaveBeenCalled()
    expect(forkMock).not.toHaveBeenCalled()
  })
})
