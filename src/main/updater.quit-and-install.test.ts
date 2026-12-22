import { describe, expect, it, vi } from 'vitest'
import { PRE_COMMIT_INSTALL_FAILURE } from './updater-test-harness'
import {
  checkedRecently,
  offering,
  pending,
  scriptChecks,
  squirrelStaged,
  startUpdater,
  updaterMocks,
  useUpdaterDefaults
} from './updater-suite-fixture'
import type { UpdaterSetupOptions } from './updater'

const {
  autoUpdaterMock,
  killAllPtyMock,
  armExitWatchdogMock,
  disarmExitWatchdogMock,
  fetchNewerReleaseTagsMock
} = updaterMocks

const { launchPathScope } = vi.hoisted(() => ({
  launchPathScope: { active: false, calls: 0 }
}))

vi.mock('./startup/hydrate-shell-path', () => ({
  runWithLaunchPath: (action: () => unknown): unknown => {
    launchPathScope.active = true
    launchPathScope.calls += 1
    try {
      return action()
    } finally {
      launchPathScope.active = false
    }
  }
}))

const AVAILABLE = { state: 'available', version: '1.0.61', changelog: null }
const CLEANUP_ABORTED = expect.objectContaining({
  state: 'error',
  message: expect.stringContaining('Could not restart to install the update')
})

/** Fakes the clock, sets up, requests an install and lets the launch delay elapse. */
async function requestInstall(options?: UpdaterSetupOptions) {
  vi.useFakeTimers()
  const updater = await startUpdater(options)
  updater.quitAndInstall()
  await vi.advanceTimersByTimeAsync(100)
  return updater
}

async function offerUpdate() {
  fetchNewerReleaseTagsMock.mockResolvedValue({ tags: ['v1.0.61'], state: 'ready' })
  scriptChecks(offering('1.0.61'))
  const updater = await startUpdater(checkedRecently)
  updater.checkForUpdatesFromMenu()
  await vi.waitFor(() => {
    expect(updater.send).toHaveBeenCalledWith('updater:status', AVAILABLE)
  })
  return updater
}

function heldCleanup() {
  const cleanup = pending()
  return { onBeforeQuit: vi.fn(() => cleanup.promise), finish: () => cleanup.resolve() }
}

function failInstallSynchronously(): void {
  // Why: BaseUpdater dispatches 'error' synchronously inside install() for the common "no staged update filepath" path.
  autoUpdaterMock.quitAndInstall.mockImplementation(() => {
    autoUpdaterMock.emit('error', new Error("No update filepath provided, can't quit and install"))
  })
}

describe('updater download', () => {
  useUpdaterDefaults()

  it('still surfaces updater error events while a download is in flight', async () => {
    autoUpdaterMock.downloadUpdate.mockImplementation(() => {
      autoUpdaterMock.emit('error', new Error('download failed'))
      return new Promise(() => {})
    })
    const { send, downloadUpdate } = await offerUpdate()

    send.mockClear()
    downloadUpdate()

    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'error', message: 'download failed' })
    )
  })

  it('surfaces an accepted retry before electron-updater emits download progress', async () => {
    autoUpdaterMock.downloadUpdate
      .mockRejectedValueOnce(new Error('signature check blocked'))
      .mockImplementationOnce(() => new Promise(() => {}))
    const { send, downloadUpdate } = await offerUpdate()

    downloadUpdate()
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('updater:status', {
        state: 'error',
        message: 'signature check blocked'
      })
    })

    send.mockClear()
    downloadUpdate()
    expect(send).toHaveBeenCalledWith('updater:status', {
      state: 'downloading',
      percent: 0,
      version: '1.0.61'
    })

    downloadUpdate()
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(2)
  })
})

describe('updater quit and install', () => {
  useUpdaterDefaults()

  it('defers quitAndInstall and runs its launcher within the launch PATH scope', async () => {
    launchPathScope.calls = 0
    vi.useFakeTimers()
    let launcherSawLaunchPathScope = false
    autoUpdaterMock.quitAndInstall.mockImplementation(() => {
      launcherSawLaunchPathScope = launchPathScope.active
    })
    const { quitAndInstall } = await startUpdater()
    quitAndInstall()

    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(99)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledWith(false, true)
    expect(launcherSawLaunchPathScope).toBe(true)
    expect(launchPathScope.calls).toBe(1)
    expect(launchPathScope.active).toBe(false)
  })

  it('runs pre-quit cleanup before local PTY cleanup during update install', async () => {
    const onBeforeQuit = vi.fn()

    await requestInstall({ onBeforeQuit })

    expect(onBeforeQuit).toHaveBeenCalledTimes(1)
    expect(killAllPtyMock).toHaveBeenCalledTimes(1)
    expect(onBeforeQuit.mock.invocationCallOrder[0]).toBeLessThan(
      killAllPtyMock.mock.invocationCallOrder[0]
    )
  })

  it('aborts native install when required pre-quit cleanup fails', async () => {
    const onBeforeQuit = vi.fn().mockRejectedValue(new Error('profile state export failed'))

    const { send, isQuittingForUpdate } = await requestInstall({
      onBeforeQuit,
      onBeforeQuitFailure: 'abort'
    })

    expect(onBeforeQuit).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    expect(killAllPtyMock).not.toHaveBeenCalled()
    expect(isQuittingForUpdate()).toBe(false)
    expect(send).toHaveBeenCalledWith('updater:status', CLEANUP_ABORTED)
  })

  it('keeps optional pre-quit cleanup fail-and-continue behavior by default', async () => {
    const onBeforeQuit = vi.fn().mockRejectedValue(new Error('optional cleanup failed'))

    await requestInstall({ onBeforeQuit })

    expect(onBeforeQuit).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(killAllPtyMock).toHaveBeenCalledTimes(1)
  })

  it('allows a required profile export to finish beyond the optional cleanup budget', async () => {
    const onBeforeQuit = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 5_000)))
    vi.useFakeTimers()
    const { quitAndInstall } = await startUpdater({ onBeforeQuit, onBeforeQuitFailure: 'abort' })
    quitAndInstall()

    await vi.advanceTimersByTimeAsync(2_600)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_500)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('aborts native install when required pre-quit cleanup times out', async () => {
    const onBeforeQuit = vi.fn(() => new Promise<void>(() => {}))
    const { send, isQuittingForUpdate } = await requestInstall({
      onBeforeQuit,
      onBeforeQuitFailure: 'abort'
    })
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(90_000)

    expect(onBeforeQuit).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    expect(killAllPtyMock).not.toHaveBeenCalled()
    expect(isQuittingForUpdate()).toBe(false)
    expect(send).toHaveBeenCalledWith('updater:status', CLEANUP_ABORTED)
  })

  it('ignores duplicate quitAndInstall requests while the shared delay is pending', async () => {
    vi.useFakeTimers()
    const { quitAndInstall } = await startUpdater()
    quitAndInstall()
    quitAndInstall()

    await vi.advanceTimersByTimeAsync(100)

    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('ignores duplicate quitAndInstall requests while async pre-quit cleanup is running', async () => {
    const { onBeforeQuit, finish } = heldCleanup()
    const { quitAndInstall } = await requestInstall({ onBeforeQuit })

    expect(onBeforeQuit).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

    quitAndInstall()
    finish()
    await vi.advanceTimersByTimeAsync(0)

    expect(onBeforeQuit).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('recovers quit-for-update state on sync quitAndInstall error event without killing PTYs', async () => {
    failInstallSynchronously()

    const { send, isQuittingForUpdate } = await requestInstall()

    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(isQuittingForUpdate()).toBe(false)
    // Why: destructive prep runs only after quitAndInstall returns still in progress; sync recovery clears flags first so PTYs stay alive.
    expect(killAllPtyMock).not.toHaveBeenCalled()
    // Why: a pre-commit install failure is not fixed by restarting, so the copy must not suggest it
    // (except on macOS, where quitting re-stages); the updater's text is the only record of the cause.
    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({
        state: 'error',
        message: `${PRE_COMMIT_INSTALL_FAILURE} (No update filepath provided, can't quit and install)`
      })
    )
  })

  it('does not recover quit-for-update state from late errors after install commit', async () => {
    const { send, quitAndInstall, isQuittingForUpdate } = await offerUpdate()
    // Why: reach the downloaded state so a late post-commit error isn't mistaken for a download/install UI failure.
    autoUpdaterMock.emit('download-progress', { percent: 100 })
    autoUpdaterMock.emit('update-downloaded', { version: '1.0.61' })
    // Why: on macOS install commits only once Squirrel is ready; mark it ready so this test covers the post-commit path.
    squirrelStaged()
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({ state: 'downloaded', version: '1.0.61' })
      )
    })

    quitAndInstall()
    await vi.waitFor(() => {
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    })
    expect(killAllPtyMock).toHaveBeenCalledTimes(1)
    expect(isQuittingForUpdate()).toBe(true)

    send.mockClear()
    autoUpdaterMock.emit('error', new Error('late post-commit install error'))

    expect(isQuittingForUpdate()).toBe(true)
    // Why: handoff still owns the process after commit — no recovery message or check/download error status.
    expect(send).not.toHaveBeenCalled()
  })

  it('arms the forced-exit watchdog once the install commits', async () => {
    const { quitAndInstall } = await offerUpdate()
    autoUpdaterMock.emit('update-downloaded', { version: '1.0.61' })
    squirrelStaged()
    expect(armExitWatchdogMock).not.toHaveBeenCalled()

    quitAndInstall()
    await vi.waitFor(() => {
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    })

    // Why: the installer (ShipIt/NSIS) waits for this process to exit; the watchdog prevents a wedged async shutdown from stranding the update.
    expect(armExitWatchdogMock).toHaveBeenCalledTimes(1)
  })

  it('disarms the forced-exit watchdog when sync install error recovery keeps the app open', async () => {
    failInstallSynchronously()

    const { isQuittingForUpdate } = await requestInstall()

    expect(isQuittingForUpdate()).toBe(false)
    // Why: recovery leaves the app running; a live watchdog would force-exit a healthy session 20s later.
    expect(armExitWatchdogMock).not.toHaveBeenCalled()
    expect(disarmExitWatchdogMock).toHaveBeenCalled()
  })

  it('does not treat pre-native autoUpdater errors as quitAndInstall recovery', async () => {
    const { onBeforeQuit, finish } = heldCleanup()
    const { send, isQuittingForUpdate } = await requestInstall({
      onBeforeQuit,
      ...checkedRecently
    })

    expect(onBeforeQuit).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    expect(isQuittingForUpdate()).toBe(true)

    send.mockClear()
    // Why: unrelated error during pre-quit cleanup must not clear quittingForUpdate or emit install-recovery status (native not invoked).
    autoUpdaterMock.emit('error', new Error('pre-native concurrent error'))

    expect(isQuittingForUpdate()).toBe(true)
    expect(send).not.toHaveBeenCalled()

    finish()
    await vi.advanceTimersByTimeAsync(0)

    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(isQuittingForUpdate()).toBe(true)
  })
})
