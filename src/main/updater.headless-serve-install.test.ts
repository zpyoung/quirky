import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAC_DEFERRED_STAGING_TIMEOUT_MS } from './updater/updater-state'
import type { UpdaterSetupOptions } from './updater'
import {
  checkedRecently,
  emitNative,
  offering,
  scriptChecks,
  sentStatuses,
  squirrelStaged,
  startUpdater,
  updaterMocks,
  useUpdaterDefaults
} from './updater-suite-fixture'

const {
  appMock,
  autoUpdaterMock,
  nativeUpdaterMock,
  killAllPtyMock,
  recordUpdaterLifecycleMock,
  armExitWatchdogMock,
  fetchNewerReleaseTagsMock
} = updaterMocks

const { requestServeUpdateHandoffMock, failServeUpdateHandoffMock, prepareShipItStagingMock } =
  vi.hoisted(() => ({
    requestServeUpdateHandoffMock: vi.fn(() => true),
    failServeUpdateHandoffMock: vi.fn(),
    prepareShipItStagingMock: vi.fn((): Promise<void> | null => null)
  }))

vi.mock('./updater/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: prepareShipItStagingMock
}))

vi.mock('./serve-update-handoff', () => ({
  failServeUpdateHandoff: failServeUpdateHandoffMock,
  getServeUpdateHandoffFailure: vi.fn(() => null),
  hasServeUpdateSupervisor: vi.fn(() => true),
  requestServeUpdateHandoff: requestServeUpdateHandoffMock
}))

const SERVE_RESTART_REQUIRED = expect.objectContaining({
  state: 'error',
  message: expect.stringContaining('quirky serve')
})
const DOWNLOADED = expect.objectContaining({ state: 'downloaded', version: '1.0.61' })

/** Sets up in the given install mode and checks from the menu until 1.0.61 is offered. */
async function offeredUpdate(
  installMode: UpdaterSetupOptions['installMode'],
  options: UpdaterSetupOptions = {}
) {
  const updater = await startUpdater({ ...checkedRecently, installMode, ...options })
  updater.checkForUpdatesFromMenu()
  await vi.advanceTimersByTimeAsync(0)
  return updater
}

const downloaded = (): void => {
  autoUpdaterMock.emit('update-downloaded', { version: '1.0.61' })
}

describe('headless serve update install handoff', () => {
  useUpdaterDefaults()

  beforeEach(() => {
    vi.useFakeTimers()
    autoUpdaterMock.downloadUpdate.mockResolvedValue([])
    autoUpdaterMock.autoInstallOnAppQuit = false
    fetchNewerReleaseTagsMock.mockResolvedValue(['v1.0.61'])
    requestServeUpdateHandoffMock.mockReset().mockReturnValue(true)
    failServeUpdateHandoffMock.mockReset()
    prepareShipItStagingMock.mockReset().mockReturnValue(null)
    scriptChecks(offering('1.0.61'))
  })

  it('defers install before disconnecting the serving owner or starting session cleanup', async () => {
    const lifecycle: string[] = []
    const pendingInstaller = { version: '1.0.61', staged: true }
    const servingOwner = { version: '1.0.51', connectedClients: 2, verified: true }
    const replacementOwner: { version: string; verified: boolean } | null = null
    const beginSessionCleanup = vi.fn(() => lifecycle.push('session-cleanup'))
    const disconnectPairedClients = vi.fn(() => {
      lifecycle.push('paired-clients-disconnected')
      servingOwner.connectedClients = 0
      servingOwner.verified = false
    })

    appMock.on('will-quit', disconnectPairedClients)
    autoUpdaterMock.quitAndInstall.mockImplementation(() => {
      lifecycle.push('native-quit-and-install')
      appMock.emit('will-quit', { preventDefault: vi.fn() })
    })
    killAllPtyMock.mockImplementation(beginSessionCleanup)

    const { send, quitAndInstall } = await offeredUpdate('unsupported-headless-serve')
    autoUpdaterMock.emit('download-progress', { percent: 100 })
    downloaded()
    squirrelStaged()
    await vi.advanceTimersByTimeAsync(0)

    expect(send).toHaveBeenCalledWith('updater:status', DOWNLOADED)

    quitAndInstall()
    quitAndInstall()
    await vi.advanceTimersByTimeAsync(100)
    quitAndInstall()
    await vi.advanceTimersByTimeAsync(100)

    expect({
      nativeInstallCalls: autoUpdaterMock.quitAndInstall.mock.calls.length,
      pairedClientDisconnects: disconnectPairedClients.mock.calls.length,
      sessionCleanupStarts: beginSessionCleanup.mock.calls.length,
      servingOwner,
      replacementOwner,
      pendingInstaller,
      deferredStatusVisible: sentStatuses(send).some(
        (status) => status?.state === 'error' && status.message?.includes('quirky serve')
      ),
      deferralDiagnostics: recordUpdaterLifecycleMock.mock.calls.filter(
        ([event]) => event === 'headless_serve_install_deferred'
      ).length,
      lifecycle
    }).toEqual({
      nativeInstallCalls: 0,
      pairedClientDisconnects: 0,
      sessionCleanupStarts: 0,
      servingOwner: { version: '1.0.51', connectedClients: 2, verified: true },
      replacementOwner: null,
      pendingInstaller: { version: '1.0.61', staged: true },
      deferredStatusVisible: true,
      deferralDiagnostics: 1,
      lifecycle: []
    })
  })

  it('blocks staging and install-on-quit while still reporting an available update', async () => {
    const { send, downloadUpdate } = await offeredUpdate('unsupported-headless-serve')

    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'available', version: '1.0.61' })
    )

    downloadUpdate()
    downloadUpdate()

    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(false)
    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled()
    expect(
      recordUpdaterLifecycleMock.mock.calls.filter(
        ([event, data]) =>
          event === 'headless_serve_install_deferred' &&
          data &&
          typeof data === 'object' &&
          'phase' in data &&
          data.phase === 'download'
      )
    ).toHaveLength(1)
    expect(sentStatuses(send).filter((status) => status?.state === 'error')).toHaveLength(1)
  })

  it('hands a supervised install to the serve parent before native quit and cleanup', async () => {
    const lifecycle: string[] = []
    const daemonSession = { alive: true }
    const disconnectPairedClients = vi.fn(() => lifecycle.push('paired-clients-disconnected'))
    appMock.on('will-quit', disconnectPairedClients)
    requestServeUpdateHandoffMock.mockImplementation(() => {
      lifecycle.push('handoff-persisted')
      return true
    })
    autoUpdaterMock.quitAndInstall.mockImplementation(() => {
      lifecycle.push('native-quit-and-install')
      appMock.emit('will-quit', { preventDefault: vi.fn() })
    })
    killAllPtyMock.mockImplementation(() => lifecycle.push('in-process-pty-cleanup'))

    const { downloadUpdate, quitAndInstall } = await offeredUpdate('supervised-headless-serve', {
      onBeforeQuit: () => {
        lifecycle.push('pre-quit-checkpoint')
      }
    })
    downloadUpdate()
    downloaded()
    squirrelStaged()

    quitAndInstall()
    quitAndInstall()
    await vi.advanceTimersByTimeAsync(100)
    quitAndInstall()

    expect(requestServeUpdateHandoffMock).toHaveBeenCalledWith('1.0.61')
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(false)
    expect(autoUpdaterMock.autoRunAppAfterInstall).toBe(false)
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledOnce()
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledWith(true, false)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledOnce()
    expect(daemonSession).toEqual({ alive: true })
    expect(lifecycle).toEqual([
      'pre-quit-checkpoint',
      'handoff-persisted',
      'native-quit-and-install',
      'paired-clients-disconnected',
      'in-process-pty-cleanup'
    ])
  })

  it('clears leftover ShipIt state on macOS right before its deferred staging, not at download', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      const lifecycle: string[] = []
      prepareShipItStagingMock.mockImplementation(() => {
        lifecycle.push('shipit-staging-prepared')
        return Promise.resolve()
      })
      requestServeUpdateHandoffMock.mockImplementation(() => {
        lifecycle.push('handoff-persisted')
        return true
      })
      autoUpdaterMock.quitAndInstall.mockImplementation(() => {
        lifecycle.push('native-quit-and-install')
      })
      const { downloadUpdate, quitAndInstall } = await offeredUpdate('supervised-headless-serve')
      downloadUpdate()
      expect(prepareShipItStagingMock).not.toHaveBeenCalled()
      downloaded()

      quitAndInstall()
      await vi.advanceTimersByTimeAsync(100)

      expect(lifecycle).toEqual([
        'handoff-persisted',
        'shipit-staging-prepared',
        'native-quit-and-install'
      ])
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('keeps the serving owner intact when the supervisor handoff cannot be persisted', async () => {
    requestServeUpdateHandoffMock.mockReturnValue(false)
    const { send, quitAndInstall } = await offeredUpdate('supervised-headless-serve')
    downloaded()
    squirrelStaged()

    quitAndInstall()
    await vi.advanceTimersByTimeAsync(100)

    expect(requestServeUpdateHandoffMock).toHaveBeenCalledOnce()
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    expect(killAllPtyMock).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({
        state: 'error',
        message: expect.stringContaining('supervised server restart')
      })
    )
  })

  describe('on macOS, where Squirrel stages the bundle only inside quitAndInstall', () => {
    const originalPlatform = process.platform

    beforeEach(() => {
      setPlatform('darwin')
    })

    afterEach(() => {
      setPlatform(originalPlatform)
    })

    const STAGED_INSTALL = [
      'native-quit-and-install',
      'install-committed',
      'in-process-pty-cleanup',
      'mac-updater-app-quit'
    ]

    // Models electron-updater's MacUpdater with autoInstallOnAppQuit off: each unstaged quitAndInstall adds a
    // persistent native listener that app.quit()s and only starts Squirrel; native errors are re-emitted first.
    const downloadSupervisedUpdate = async (lifecycle: string[]) => {
      autoUpdaterMock.quitAndInstall.mockImplementation(() => {
        lifecycle.push('native-quit-and-install')
        nativeUpdaterMock.on('update-downloaded', () => {
          lifecycle.push('mac-updater-app-quit')
          appMock.quit()
        })
      })
      killAllPtyMock.mockImplementation(() => lifecycle.push('in-process-pty-cleanup'))
      armExitWatchdogMock.mockImplementation(() => lifecycle.push('install-committed'))

      const { send, downloadUpdate, quitAndInstall } = await offeredUpdate(
        'supervised-headless-serve'
      )
      downloadUpdate()
      downloaded()

      // Why: EventEmitter semantics — listeners run in registration order and a throw stops the rest.
      const squirrel = {
        staged: (): void => emitNative('update-downloaded'),
        failed: (error: Error): void => {
          autoUpdaterMock.emit('error', error)
          emitNative('error', error)
        }
      }
      return { send, quitAndInstall, squirrel }
    }

    it('reports the download installable and commits only once Squirrel stages it', async () => {
      const lifecycle: string[] = []
      const { send, quitAndInstall, squirrel } = await downloadSupervisedUpdate(lifecycle)

      expect(send).toHaveBeenCalledWith('updater:status', DOWNLOADED)

      quitAndInstall()
      await vi.advanceTimersByTimeAsync(5_000)

      expect(requestServeUpdateHandoffMock).toHaveBeenCalledWith('1.0.61')
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledWith(true, false)
      expect(lifecycle).toEqual(['native-quit-and-install'])

      squirrel.staged()

      expect(lifecycle).toEqual(STAGED_INSTALL)
      expect(failServeUpdateHandoffMock).not.toHaveBeenCalled()
    })

    it('keeps the server intact and retryable when Squirrel fails to stage', async () => {
      const lifecycle: string[] = []
      const { send, quitAndInstall, squirrel } = await downloadSupervisedUpdate(lifecycle)
      quitAndInstall()
      await vi.advanceTimersByTimeAsync(5_000)

      squirrel.failed(new Error('Code signature did not pass validation'))

      expect(failServeUpdateHandoffMock).toHaveBeenCalledOnce()
      expect(lifecycle).toEqual(['native-quit-and-install'])
      expect(send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({ state: 'error' })
      )

      quitAndInstall()
      await vi.advanceTimersByTimeAsync(100)
      squirrel.staged()

      expect(requestServeUpdateHandoffMock).toHaveBeenCalledTimes(2)
      expect(armExitWatchdogMock).toHaveBeenCalledOnce()
      expect(killAllPtyMock).toHaveBeenCalledOnce()
      // Why: MacUpdater keeps the failed attempt's listener too, so both quit; Quirky commits once.
      expect(lifecycle).toEqual([
        'native-quit-and-install',
        'native-quit-and-install',
        'install-committed',
        'in-process-pty-cleanup',
        'mac-updater-app-quit',
        'mac-updater-app-quit'
      ])
    })

    it('still commits and lets MacUpdater quit when session cleanup throws', async () => {
      const lifecycle: string[] = []
      const { quitAndInstall, squirrel } = await downloadSupervisedUpdate(lifecycle)
      killAllPtyMock.mockImplementation(() => {
        lifecycle.push('in-process-pty-cleanup')
        throw new Error('PTY cleanup callback failed')
      })
      quitAndInstall()
      await vi.advanceTimersByTimeAsync(5_000)

      squirrel.staged()

      expect(lifecycle).toEqual(STAGED_INSTALL)
      expect(recordUpdaterLifecycleMock).toHaveBeenCalledWith(
        'post_commit_cleanup_failed',
        { errorType: 'Error' },
        expect.objectContaining({ level: 'warn' })
      )
    })

    it('does not abandon the staging for an unrelated updater error', async () => {
      const lifecycle: string[] = []
      const { quitAndInstall, squirrel } = await downloadSupervisedUpdate(lifecycle)
      quitAndInstall()
      await vi.advanceTimersByTimeAsync(5_000)

      autoUpdaterMock.emit('error', new Error('Background update check failed'))
      squirrel.staged()

      expect(failServeUpdateHandoffMock).not.toHaveBeenCalled()
      expect(lifecycle).toEqual(STAGED_INSTALL)
    })

    it('reports a silent Squirrel but keeps the handoff live for a late staging', async () => {
      const lifecycle: string[] = []
      const { send, quitAndInstall, squirrel } = await downloadSupervisedUpdate(lifecycle)
      quitAndInstall()
      await vi.advanceTimersByTimeAsync(MAC_DEFERRED_STAGING_TIMEOUT_MS + 100)

      expect(send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({ state: 'error', version: '1.0.61', retryable: false })
      )
      expect(failServeUpdateHandoffMock).not.toHaveBeenCalled()
      expect(lifecycle).toEqual(['native-quit-and-install'])

      squirrel.staged()

      expect(lifecycle).toEqual(STAGED_INSTALL)
      expect(failServeUpdateHandoffMock).not.toHaveBeenCalled()
    })
  })

  it.runIf(process.platform === 'darwin')(
    'defers a pre-staged macOS update resumed from the native-ready continuation',
    async () => {
      const { send } = await offeredUpdate('unsupported-headless-serve')
      downloaded()

      const { deferMacQuitUntilInstallerReady } = await import('./updater-mac-install')
      expect(
        deferMacQuitUntilInstallerReady(
          { state: 'downloading', percent: 100, version: '1.0.61' },
          true,
          () => '1.0.61',
          send
        )
      ).toBe(true)
      squirrelStaged()
      await vi.advanceTimersByTimeAsync(0)

      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      expect(killAllPtyMock).not.toHaveBeenCalled()
      expect(recordUpdaterLifecycleMock).toHaveBeenCalledWith(
        'headless_serve_install_deferred',
        { phase: 'install', version: '1.0.61' },
        expect.objectContaining({ level: 'warn' })
      )
      expect(send).toHaveBeenCalledWith('updater:status', SERVE_RESTART_REQUIRED)
    }
  )

  it.runIf(process.platform === 'darwin')(
    'does not reinterpret an ordinary headless app quit as an update install request',
    async () => {
      await offeredUpdate('unsupported-headless-serve')
      downloaded()

      const preventDefault = vi.fn()
      appMock.emit('before-quit', { preventDefault })
      await vi.advanceTimersByTimeAsync(15_000)

      expect(preventDefault).not.toHaveBeenCalled()
      expect(appMock.quit).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    }
  )

  it.runIf(process.platform === 'darwin')(
    'defers before the macOS installer-readiness timeout can quit the serving owner',
    async () => {
      const { send, quitAndInstall } = await offeredUpdate('unsupported-headless-serve')
      downloaded()

      quitAndInstall()
      await vi.advanceTimersByTimeAsync(15_000)

      expect(appMock.quit).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
      expect(killAllPtyMock).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledWith('updater:status', SERVE_RESTART_REQUIRED)
    }
  )

  it('preserves interactive download and install-on-quit behavior', async () => {
    const { downloadUpdate, getRemoteServerUpdateSupport } = await offeredUpdate('interactive')
    downloadUpdate()

    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(true)
    expect(autoUpdaterMock.autoRunAppAfterInstall).toBe(true)
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: true,
      reason: 'available'
    })
    expect(recordUpdaterLifecycleMock).not.toHaveBeenCalledWith(
      'headless_serve_install_deferred',
      expect.anything(),
      expect.anything()
    )
  })

  it('advertises remote update control only for safely restartable installs', async () => {
    const { checkForRemoteServerUpdate, getRemoteServerUpdateSupport } = await startUpdater({
      ...checkedRecently,
      installMode: 'unsupported-headless-serve'
    })

    expect(getRemoteServerUpdateSupport()).toEqual({
      installMode: 'unsupported-headless-serve',
      automatic: false,
      reason: 'manual-service-update-required'
    })
    expect(() => checkForRemoteServerUpdate('runtime-1')).toThrow('remote_update_manual_required')
  })
})

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}
