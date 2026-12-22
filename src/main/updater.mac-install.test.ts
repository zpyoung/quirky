import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ServeSupervisorInstallPark from './updater/serve-supervisor-install-park'
import type * as UpdaterLifecycleDiagnostics from './updater-lifecycle-diagnostics'
import {
  pending,
  squirrelStaged,
  startUpdater,
  updaterMocks,
  useUpdaterDefaults
} from './updater-suite-fixture'
import type { UpdaterSetupOptions } from './updater'

const { appMock, autoUpdaterMock, killAllPtyMock, recordUpdaterLifecycleMock } = updaterMocks

const {
  getMacUpdateRunningInstancesMock,
  prepareShipItStagingMock,
  recoverBrowserSidecarsMock,
  describeBrowserBlockersMock
} = vi.hoisted(() => ({
  getMacUpdateRunningInstancesMock: vi.fn(async (): Promise<number[]> => []),
  recoverBrowserSidecarsMock: vi.fn(async (_executable: string, pids: number[]) => pids),
  describeBrowserBlockersMock: vi.fn(async (_executable: string, pids: number[]) =>
    pids.map((pid) => ({ pid, kind: 'unknown' as const }))
  ),
  prepareShipItStagingMock: vi.fn((): Promise<void> | null => null)
}))

vi.mock('./updater/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: prepareShipItStagingMock
}))

vi.mock('./macos-update-running-instances', () => ({
  getMacUpdateRunningInstances: getMacUpdateRunningInstancesMock
}))

vi.mock('./updater/mac-browser-sidecar-recovery', () => ({
  recoverMacBrowserSidecars: recoverBrowserSidecarsMock,
  describeMacUpdateBlockers: describeBrowserBlockersMock
}))

// Why: no registered serve supervisors here, so every blocker is refused as before parking existed.
vi.mock('./updater/serve-supervisor-install-park', async (importOriginal) => ({
  ...(await importOriginal<typeof ServeSupervisorInstallPark>()),
  parkServeSupervisorsForInstall: (_executable: string, blockers: number[]) => ({
    kind: 'refused',
    reason: 'unregistered',
    pids: blockers
  }),
  commitServeSupervisorPark: async () => undefined,
  releaseServeSupervisorPark: async () => undefined
}))

const DOWNLOADING = { state: 'downloading', percent: 100, version: '1.0.61' } as const

/** Sets up and lets the startup check offer 1.0.61, on a fake clock. */
async function offeredUpdate(options?: UpdaterSetupOptions) {
  vi.useFakeTimers()
  autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
  const updater = await startUpdater(options)
  await vi.waitFor(() => expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1))
  autoUpdaterMock.emit('checking-for-update')
  autoUpdaterMock.emit('update-available', { version: '1.0.61' })
  // Why: the update-available handler awaits fetchChangelog; flush before update-downloaded fires.
  await vi.advanceTimersByTimeAsync(0)
  return updater
}

/** electron-updater finished downloading; Squirrel has not staged the bundle yet. */
async function downloadedUpdate(options?: UpdaterSetupOptions) {
  const updater = await offeredUpdate(options)
  updater.downloadUpdate()
  autoUpdaterMock.emit('update-downloaded', { version: '1.0.61' })
  return updater
}

async function stagedUpdate(options?: UpdaterSetupOptions) {
  const updater = await downloadedUpdate(options)
  squirrelStaged()
  return updater
}

async function installAndSettle(updater: { quitAndInstall: () => void }): Promise<void> {
  updater.quitAndInstall()
  await vi.advanceTimersByTimeAsync(1000)
}

/** Emits `before-quit` and reports whether the updater vetoed it. */
function requestQuit() {
  const preventDefault = vi.fn()
  appMock.emit('before-quit', { preventDefault })
  return preventDefault
}

function holdRunningInstanceProbes(): (pids: number[]) => void {
  let finish = (_pids: number[]): void => {}
  getMacUpdateRunningInstancesMock.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  return (pids) => finish(pids)
}

function requestCompetingActions(updater: Awaited<ReturnType<typeof startUpdater>>): void {
  updater.checkForUpdatesFromMenu()
  updater.checkForUpdatesFromMenu({ localBuild: true })
  updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.0.70' })
  updater.checkForUpdates()
  updater.downloadUpdate()
}

describe('updater mac install handoff', () => {
  useUpdaterDefaults()

  beforeEach(() => {
    getMacUpdateRunningInstancesMock.mockReset().mockResolvedValue([])
    recoverBrowserSidecarsMock
      .mockReset()
      .mockImplementation(async (_executable: string, pids: number[]) => pids)
    describeBrowserBlockersMock
      .mockReset()
      .mockImplementation(async (_executable: string, pids: number[]) =>
        pids.map((pid) => ({ pid, kind: 'unknown' as const }))
      )
    prepareShipItStagingMock.mockReset().mockReturnValue(null)
    autoUpdaterMock.downloadUpdate.mockResolvedValue([])
  })

  it('lets leftover ShipIt state be cleared before Squirrel can stage the download', async () => {
    const preparing = pending()
    prepareShipItStagingMock.mockReturnValue(preparing.promise)
    const { downloadUpdate } = await offeredUpdate()

    downloadUpdate()
    expect(prepareShipItStagingMock).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled()
    preparing.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it.runIf(process.platform === 'darwin')(
    'resumes an ordinary quit when Squirrel becomes ready without checking blockers or relaunching',
    async () => {
      getMacUpdateRunningInstancesMock.mockResolvedValue([9654])
      const { send } = await downloadedUpdate()

      expect(requestQuit()).toHaveBeenCalledTimes(1)
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

      squirrelStaged()

      await vi.advanceTimersByTimeAsync(0)
      expect(appMock.quit).toHaveBeenCalledOnce()
      expect(getMacUpdateRunningInstancesMock).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledWith('updater:status', DOWNLOADING)
    }
  )

  it.runIf(process.platform === 'darwin')(
    'checks blockers for an explicit install requested before Squirrel becomes ready',
    async () => {
      getMacUpdateRunningInstancesMock.mockResolvedValue([9654])
      const updater = await downloadedUpdate()
      updater.quitAndInstall()
      requestCompetingActions(updater)
      await vi.advanceTimersByTimeAsync(0)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledOnce()
      expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledOnce()
      expect(updater.getUpdateStatus()).toEqual(expect.objectContaining(DOWNLOADING))
      squirrelStaged()
      await vi.advanceTimersByTimeAsync(0)

      expect(getMacUpdateRunningInstancesMock).toHaveBeenCalledOnce()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      expect(appMock.quit).not.toHaveBeenCalled()
      expect(updater.isQuittingForUpdate()).toBe(false)
      expect(updater.send).toHaveBeenCalledWith('updater:quitAndInstallAborted')
      expect(updater.send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({ state: 'error', version: '1.0.61', retryAction: 'install' })
      )
    }
  )

  it.runIf(process.platform === 'darwin')(
    'ignores duplicate quit requests while deferred mac install cleanup is running',
    async () => {
      const cleanup = pending()
      const onBeforeQuit = vi.fn(() => cleanup.promise)
      const { quitAndInstall } = await downloadedUpdate({ onBeforeQuit })

      quitAndInstall()
      expect(requestQuit()).toHaveBeenCalledTimes(1)
      squirrelStaged()
      await vi.advanceTimersByTimeAsync(0)

      expect(onBeforeQuit).toHaveBeenCalledTimes(1)
      expect(getMacUpdateRunningInstancesMock).toHaveBeenCalledOnce()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

      quitAndInstall()
      cleanup.resolve()
      await vi.advanceTimersByTimeAsync(0)

      expect(onBeforeQuit).toHaveBeenCalledTimes(1)
      expect(killAllPtyMock).toHaveBeenCalledTimes(1)
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    }
  )

  it.runIf(process.platform === 'darwin')(
    'logs rejected deferred mac install handoffs without unhandled rejection',
    async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const reportDownloaded = vi.fn()
      const actual = await vi.importActual<typeof UpdaterLifecycleDiagnostics>(
        './updater-lifecycle-diagnostics'
      )
      // SAFETY: the updater is the only caller and passes recordUpdaterLifecycle its own arguments.
      recordUpdaterLifecycleMock.mockImplementation((...args) =>
        actual.recordUpdaterLifecycle(...(args as Parameters<typeof actual.recordUpdaterLifecycle>))
      )
      const { deferMacQuitUntilInstallerReady, handleMacInstallerReady } =
        await import('./updater-mac-install')

      expect(deferMacQuitUntilInstallerReady(DOWNLOADING, true, () => '1.0.61', vi.fn())).toBe(true)

      handleMacInstallerReady(
        true,
        async () => {
          throw new Error('handoff-secret')
        },
        reportDownloaded
      )
      await Promise.resolve()

      expect(reportDownloaded).not.toHaveBeenCalled()
      await vi.waitFor(() => {
        // Why: recordUpdaterLifecycle packs metadata into one console line.
        expect(warn).toHaveBeenCalledWith(
          '[updater] Deferred macOS install handoff failed {"errorType":"Error"}'
        )
      })
      expect(JSON.stringify(warn.mock.calls)).not.toContain('handoff-secret')
    }
  )

  it.runIf(process.platform === 'darwin')(
    'falls back to a normal quit if Squirrel.Mac never becomes ready',
    async () => {
      await downloadedUpdate()

      expect(requestQuit()).toHaveBeenCalledTimes(1)
      expect(appMock.quit).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(15000)

      expect(appMock.quit).toHaveBeenCalledTimes(1)
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    }
  )

  it.runIf(process.platform === 'darwin')(
    'keeps the app and terminals open when another bundle instance blocks installation, then allows retry',
    async () => {
      const onBeforeQuit = vi.fn()
      const { send, quitAndInstall, isQuittingForUpdate } = await stagedUpdate({ onBeforeQuit })
      getMacUpdateRunningInstancesMock.mockResolvedValue([9654, 10718])
      let finishDescription: () => void = () => undefined
      describeBrowserBlockersMock.mockImplementationOnce(async (_executable, pids) => {
        await new Promise<void>((resolve) => {
          finishDescription = resolve
        })
        return pids.map((pid) => ({ pid, kind: 'unknown' as const }))
      })

      quitAndInstall()
      await vi.advanceTimersByTimeAsync(1000)
      expect(describeBrowserBlockersMock).toHaveBeenCalledOnce()
      expect(isQuittingForUpdate()).toBe(true)
      expect(send).not.toHaveBeenCalledWith('updater:quitAndInstallAborted')
      const probeCount = getMacUpdateRunningInstancesMock.mock.calls.length
      quitAndInstall()
      await vi.advanceTimersByTimeAsync(1000)
      expect(getMacUpdateRunningInstancesMock).toHaveBeenCalledTimes(probeCount)
      finishDescription()
      await vi.advanceTimersByTimeAsync(0)

      expect(onBeforeQuit).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      expect(killAllPtyMock).not.toHaveBeenCalled()
      expect(isQuittingForUpdate()).toBe(false)
      expect(send).toHaveBeenCalledWith('updater:quitAndInstallAborted')
      expect(send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({
          state: 'error',
          message: expect.stringContaining('9654, 10718'),
          retryAction: 'install',
          installBlock: {
            reason: 'running-instances',
            instances: [
              { pid: 9654, kind: 'unknown' },
              { pid: 10718, kind: 'unknown' }
            ]
          }
        })
      )

      getMacUpdateRunningInstancesMock.mockResolvedValue([])
      quitAndInstall()
      await vi.advanceTimersByTimeAsync(1000)
      expect(onBeforeQuit).toHaveBeenCalledTimes(1)
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    }
  )

  it.runIf(process.platform === 'darwin')(
    'recovers orphan browser blockers before native install without asking for another download',
    async () => {
      const onBeforeQuit = vi.fn()
      const { send, quitAndInstall } = await stagedUpdate({ onBeforeQuit })
      getMacUpdateRunningInstancesMock.mockResolvedValue([9654])
      recoverBrowserSidecarsMock.mockResolvedValue([])
      quitAndInstall()
      await vi.advanceTimersByTimeAsync(1000)
      expect(recoverBrowserSidecarsMock).toHaveBeenCalledWith(process.execPath, [9654])
      expect(send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({
          state: 'downloaded',
          installing: true
        })
      )
      expect(onBeforeQuit).toHaveBeenCalledOnce()
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledOnce()
      expect(send).not.toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({ installBlock: expect.anything() })
      )
    }
  )

  it.runIf(process.platform === 'darwin')(
    'keeps the app open when process enumeration fails',
    async () => {
      const onBeforeQuit = vi.fn()
      const { send, quitAndInstall, isQuittingForUpdate } = await stagedUpdate({ onBeforeQuit })
      getMacUpdateRunningInstancesMock.mockRejectedValue(new Error('probe failed'))
      quitAndInstall()
      await vi.advanceTimersByTimeAsync(1000)
      expect(onBeforeQuit).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      expect(isQuittingForUpdate()).toBe(false)
      expect(send).toHaveBeenCalledWith('updater:quitAndInstallAborted')
      expect(send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({
          state: 'error',
          message: expect.stringContaining('Could not check'),
          retryAction: 'install'
        })
      )
      expect(send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({
          message: expect.stringMatching(/close the other Quirky instances.*quit Quirky/i)
        })
      )
    }
  )

  it.runIf(process.platform === 'darwin')(
    'leaves an ordinary quit with a staged update to Squirrel instead of starting a relaunching install',
    async () => {
      const onBeforeQuit = vi.fn()
      await stagedUpdate({ onBeforeQuit })
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(requestQuit()).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(0)
      expect(getMacUpdateRunningInstancesMock).not.toHaveBeenCalled()
      expect(onBeforeQuit).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    }
  )

  it.runIf(process.platform === 'darwin')(
    'blocks duplicate quits while the running-instance check is pending',
    async () => {
      const onBeforeQuit = vi.fn()
      const updater = await stagedUpdate({ onBeforeQuit })
      const finishProbe = holdRunningInstanceProbes()
      await installAndSettle(updater)
      expect(requestQuit()).toHaveBeenCalledOnce()
      expect(requestQuit()).toHaveBeenCalledOnce()
      expect(getMacUpdateRunningInstancesMock).toHaveBeenCalledTimes(1)
      finishProbe([9654])
      await vi.advanceTimersByTimeAsync(0)
      expect(onBeforeQuit).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    }
  )

  it.runIf(process.platform === 'darwin')(
    'allows ordinary quitting after a refused install without requiring background servers to exit',
    async () => {
      const updater = await stagedUpdate()
      getMacUpdateRunningInstancesMock.mockResolvedValue([9654])
      await installAndSettle(updater)
      expect(requestQuit()).not.toHaveBeenCalled()
      // The main will-quit handler requests quit again after asynchronous teardown.
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    }
  )

  it.runIf(process.platform === 'darwin')(
    'prevents duplicate quits until asynchronous update cleanup finishes',
    async () => {
      const cleanup = pending()
      const onBeforeQuit = vi.fn(() => cleanup.promise)
      await installAndSettle(await stagedUpdate({ onBeforeQuit }))
      expect(onBeforeQuit).toHaveBeenCalledTimes(1)
      expect(requestQuit()).toHaveBeenCalledTimes(1)
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      cleanup.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    }
  )

  it.runIf(process.platform === 'darwin')(
    'cannot use a previous refusal to bypass a pending retry check',
    async () => {
      const updater = await stagedUpdate()
      getMacUpdateRunningInstancesMock.mockResolvedValue([9654])
      await installAndSettle(updater)
      const finishProbe = holdRunningInstanceProbes()
      updater.quitAndInstall()
      expect(requestQuit()).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1000)
      expect(requestQuit()).toHaveBeenCalledOnce()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      finishProbe([])
      await vi.advanceTimersByTimeAsync(0)
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledOnce()
    }
  )

  it.runIf(process.platform === 'darwin')(
    'permits ordinary shutdown after required update cleanup rejects',
    async () => {
      const onBeforeQuit = vi.fn().mockRejectedValue(new Error('required cleanup failed'))
      await installAndSettle(await stagedUpdate({ onBeforeQuit, onBeforeQuitFailure: 'abort' }))
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(requestQuit()).not.toHaveBeenCalled()
      expect(onBeforeQuit).toHaveBeenCalledOnce()
    }
  )

  it.runIf(process.platform === 'darwin')(
    'keeps the install target and quit guard when checks or downloads are requested during a retry',
    async () => {
      const updater = await stagedUpdate()
      getMacUpdateRunningInstancesMock.mockResolvedValue([9654])
      await installAndSettle(updater)
      const finishProbe = holdRunningInstanceProbes()
      const checks = autoUpdaterMock.checkForUpdates.mock.calls.length
      const downloads = autoUpdaterMock.downloadUpdate.mock.calls.length
      autoUpdaterMock.checkForUpdates.mockImplementation(() => {
        autoUpdaterMock.emit('checking-for-update')
        return Promise.resolve(undefined)
      })
      updater.quitAndInstall()
      requestCompetingActions(updater)
      await vi.advanceTimersByTimeAsync(1000)
      requestCompetingActions(updater)
      await vi.advanceTimersByTimeAsync(0)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(checks)
      expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(downloads)
      expect(updater.getUpdateStatus()).toEqual({
        state: 'downloaded',
        version: '1.0.61',
        installing: true
      })
      expect(requestQuit()).toHaveBeenCalledOnce()
      finishProbe([])
      await vi.advanceTimersByTimeAsync(0)
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledOnce()
    }
  )
})
