import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as MacDaemonLaunchd from './macos-daemon-launchd'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../startup/first-window-startup-services'
import { DAEMON_CHILD_STARTUP_TIMEOUT_MS } from './daemon-launched-child'
import {
  daemonInit,
  forkNextDaemonChild,
  startDaemonLauncher,
  useDaemonInitLifecycle
} from './daemon-init-launch-fixture'

const { stableLaunch, materializeMock } = vi.hoisted(() => {
  const stableLaunch: {
    failure: 'unavailable' | 'fatal' | 'real'
    deadlinesMs: number[]
  } = { failure: 'unavailable', deadlinesMs: [] }
  return { stableLaunch, materializeMock: vi.fn() }
})

const { forkMock, isPackagedMock, getAppPathMock, checkDaemonHealthMock } = daemonInit

vi.mock('./macos-daemon-launchd', async (importOriginal) => {
  const actual = await importOriginal<typeof MacDaemonLaunchd>()
  return {
    ...actual,
    launchMacDaemonFromStableBundle: async (
      options: Parameters<typeof actual.launchMacDaemonFromStableBundle>[0],
      deadlineMs: number
    ) => {
      stableLaunch.deadlinesMs.push(deadlineMs)
      if (stableLaunch.failure === 'real') {
        return actual.launchMacDaemonFromStableBundle(options, deadlineMs)
      }
      if (stableLaunch.failure === 'unavailable') {
        return null
      }
      throw new Error('Could not start the macOS terminal service')
    }
  }
})

vi.mock('./macos-daemon-bundle', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  materializeMacDaemonBundle: materializeMock
}))

describe('daemon-init: macOS stable-bundle launch fallback', () => {
  useDaemonInitLifecycle()

  beforeEach(() => {
    stableLaunch.deadlinesMs = []
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  let launcherCalledAtMs = 0

  async function launchOnce(): Promise<unknown> {
    const { launch } = await startDaemonLauncher({ macosLoginSessionWatch: true })
    if (stableLaunch.failure === 'real') {
      // The real launcher only runs from a packaged app.
      isPackagedMock.mockReturnValue(true)
      getAppPathMock.mockReturnValue('/Applications/Quirky.app/Contents/Resources/app.asar')
    }
    checkDaemonHealthMock.mockResolvedValue('unreachable')
    forkNextDaemonChild()
    launcherCalledAtMs = Date.now()
    return launch()
  }

  it('forks the daemon from the app when no stable-bundle job can claim the endpoint', async () => {
    stableLaunch.failure = 'unavailable'
    await expect(launchOnce()).resolves.toBeTruthy()
    expect(forkMock).toHaveBeenCalledOnce()
  })

  it('hands off to the fork early enough for its readiness wait and adapter to fit the gate', async () => {
    // Compare the configured budgets without wall-clock ticks between the two reads.
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    stableLaunch.failure = 'unavailable'
    await launchOnce()
    const handoffMs = (stableLaunch.deadlinesMs[0] ?? Infinity) - launcherCalledAtMs
    // A stable failure at the handoff deadline still leaves the whole fork budget in the gate...
    expect(handoffMs + DAEMON_CHILD_STARTUP_TIMEOUT_MS + 5_000).toBeLessThanOrEqual(
      LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS
    )
    // ...without starving the stable launch of its own bootstrap and readiness time.
    expect(handoffMs).toBeGreaterThan(20_000)
  })

  describe('with the real stable launcher', () => {
    const originalGetSystemVersion = Object.getOwnPropertyDescriptor(process, 'getSystemVersion')

    function stubSystemVersion(version: string): void {
      Object.defineProperty(process, 'getSystemVersion', {
        configurable: true,
        value: () => version
      })
    }

    beforeEach(() => {
      stableLaunch.failure = 'real'
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      materializeMock.mockReset()
    })

    afterEach(() => {
      stableLaunch.failure = 'unavailable'
      if (originalGetSystemVersion) {
        Object.defineProperty(process, 'getSystemVersion', originalGetSystemVersion)
      } else {
        Reflect.deleteProperty(process, 'getSystemVersion')
      }
    })

    it('forks when the running app ships no terminal host helper', async () => {
      stubSystemVersion('15.4')
      materializeMock.mockRejectedValue(
        new Error('The running app has no macOS terminal host helper')
      )
      await expect(launchOnce()).resolves.toBeTruthy()
      expect(materializeMock).toHaveBeenCalledOnce()
      expect(forkMock).toHaveBeenCalledOnce()
    })

    it('forks without copying on macOS below the helper floor', async () => {
      stubSystemVersion('13.4.1')
      await expect(launchOnce()).resolves.toBeTruthy()
      expect(materializeMock).not.toHaveBeenCalled()
      expect(forkMock).toHaveBeenCalledOnce()
    })
  })

  it('never forks beside a stable-bundle job whose fate is unknown', async () => {
    stableLaunch.failure = 'fatal'
    await expect(launchOnce()).rejects.toThrow('Could not start the macOS terminal service')
    expect(forkMock).not.toHaveBeenCalled()
  })
})
