import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronApp = vi.hoisted(() => ({
  isPackaged: false,
  on: vi.fn(),
  getPath: vi.fn(() => '/tmp/quirky-user-data'),
  getVersion: vi.fn(() => '0.0.0-test'),
  isReady: vi.fn(() => true),
  focus: vi.fn()
}))

vi.mock('electron', () => ({ app: electronApp, powerMonitor: { on: vi.fn() } }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('../quirky-profiles/profile-cloud-auth-config', () => ({
  getQuirkyCloudAuthConfig: () => ({ configured: false })
}))
vi.mock('../quirky-profiles/profile-storage-paths', () => ({ getProfileUserDataPath: vi.fn() }))
vi.mock('../persistence', () => ({
  getCanonicalUserDataPath: () => '/tmp/quirky-user-data',
  migrateMobilePairingDataToCanonicalUserDataPath: vi.fn()
}))
const launchOrder = vi.hoisted((): string[] => [])
const rpcOptions = vi.hoisted((): Record<string, unknown>[] => [])
vi.mock('../runtime/runtime-rpc', () => ({
  QuirkyRuntimeRpcServer: class {
    constructor(options: Record<string, unknown>) {
      rpcOptions.push(options)
    }
    start = vi.fn(async () => {
      launchOrder.push('rpc-start')
    })
    setOnUnpairedDeviceAuthFailure = vi.fn()
    setOnDesktopPairingNotification = vi.fn()
  }
}))
vi.mock('../runtime/headless-runtime-graph', () => ({ publishHeadlessRuntimeGraph: vi.fn() }))
vi.mock('./headless-serve-ssh-registration', () => ({
  registerHeadlessServeSshHandlers: vi.fn(() => {
    launchOrder.push('ssh-registered')
  })
}))
vi.mock('../ipc/mobile', () => ({ registerMobileHandlers: vi.fn() }))
vi.mock('../ipc/pty/provider/registry', () => ({ getLocalPtyProvider: vi.fn() }))
vi.mock('../ipc/pty/register-headless-runtime', () => ({ registerHeadlessPtyRuntime: vi.fn() }))
vi.mock('../providers/local-pty-provider', () => ({ LocalPtyProvider: class {} }))
vi.mock('../browser/offscreen-browser-backend', () => ({ OffscreenBrowserBackend: class {} }))
vi.mock('../browser/browser-manager', () => ({ browserManager: {} }))
vi.mock('./main-process-serve', () => ({
  getServeOptions: vi.fn(() => null),
  getBundledWebClientRoot: vi.fn(() => null),
  printServeReady: vi.fn()
}))
vi.mock('./main-process-pty-startup', () => ({
  bindTerminalRuntimeStartupServices: vi.fn(),
  handleCodexHomePtySpawned: vi.fn(),
  handlePtyExit: vi.fn(),
  startTerminalRuntimeStartupServices: vi.fn(() => ({}))
}))
vi.mock('./codex-launch-preparation', () => ({ prepareCodexRuntimeHomeForLaunch: vi.fn() }))
vi.mock('./codex-session-resume-launch', () => ({ prepareCodexSessionResumeForLaunch: vi.fn() }))
vi.mock('./serve-signal-handlers', () => ({ registerServeSignalHandlers: vi.fn() }))
vi.mock('./serve-native-quit-guard', () => ({ installServeNativeQuitGuard: vi.fn() }))
vi.mock('../runtime/runtime-rpc-startup-failure', () => ({
  recordRuntimeRpcStartFailure: vi.fn(),
  showRuntimeRpcStartupFailureDialog: vi.fn()
}))
vi.mock('../cli/cli-installer', () => ({ CliInstaller: class {} }))
vi.mock('../cli/linux-bare-quirky-dispatcher', () => ({
  installLinuxBareQuirkyDispatcher: vi.fn()
}))
vi.mock('../terminal-history-deletion', () => ({ scheduleAllPendingHistoryTreeRemovals: vi.fn() }))
vi.mock('../ipc/startup-notification-registration', () => ({
  triggerStartupNotificationRegistration: vi.fn()
}))
vi.mock('./main-process-push-startup', () => ({ startDesktopPushService: vi.fn() }))
vi.mock('./startup-diagnostics', () => ({ logStartupMilestone: vi.fn() }))
const setupHeadlessServeAutoUpdater = vi.hoisted(() => vi.fn())
vi.mock('../window/main-window-updater', () => ({ setupHeadlessServeAutoUpdater }))
vi.mock('../server/serve-stdout-boundary', () => ({ emitServeBrowserIdentityActionLine: vi.fn() }))
vi.mock('../browser/browser-identity-mode-store', () => ({
  getBrowserIdentityModeStatus: vi.fn()
}))
const showWindowWithoutStealingFocus = vi.hoisted(() => vi.fn())
const isQuirkydSidecarLaunch = vi.hoisted(() => vi.fn(() => false))
vi.mock('../window/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => true,
  isQuirkydSidecarLaunch,
  isWindowlessLaunch: () => false,
  showWindowWithoutStealingFocus
}))
vi.mock('../tray/system-tray', () => ({
  createSystemTray: vi.fn(),
  setMacMenuBarIconVisible: vi.fn()
}))
vi.mock('../window/attach-main-window-services', () => ({ ensureAutoUpdaterConfigured: vi.fn() }))
vi.mock('../window/dashboard-popout-window', () => ({ getDashboardPopoutWindow: () => null }))
vi.mock('../window/createMainWindow', () => ({ loadMainWindow: vi.fn() }))
vi.mock('../window/renderer-recovery-prompt', () => ({ presentRendererRecoveryPrompt: vi.fn() }))

vi.mock('./main-process-ready-foundation', () => ({
  initializeReadyFoundation: vi.fn(async () => {})
}))
vi.mock('./main-process-ready-runtime', () => ({
  initializeReadyRuntimeServices: vi.fn(async () => {})
}))
vi.mock('./main-process-i18n-menu', () => ({
  initializeMainProcessI18nAndMenu: vi.fn(async () => {})
}))

const { initializeMainProcessReady } = await import('./main-process-ready')
const { mainProcessState: state } = await import('./main-process-state')
const { createServeDesktopActivationGate } = await import('./serve-desktop-activation')
const { focusExistingMainWindow } = await import('../window/focus-existing-window')
const { AGENT_LAUNCH_RECORD_WARMUP_DELAY_MS } = await import('./agent-launch-record-warmup')
const { getServeOptions } = await import('./main-process-serve')
const { registerServeSignalHandlers } = await import('./serve-signal-handlers')
const { installServeNativeQuitGuard } = await import('./serve-native-quit-guard')
const { quitProcess } = await import('./process-quit-request')
const { quitFromUserCommand } = await import('./main-window-actions')

type FakeWindow = {
  id: number
  webContents: {
    id: number
    isLoading: () => boolean
    once: (event: string, listener: () => void) => void
  }
  isDestroyed: () => boolean
  isMinimized: () => boolean
  restore: () => void
  once: () => void
}

const originalPlatform = process.platform

describe('desktop startup activation', () => {
  let windows: FakeWindow[]
  let ipcHandles: Set<string>
  let firstLoadListeners: (() => void)[]
  const startupSettled = vi.fn()

  // Mirrors openMainWindow's non-idempotent side effects that broke in the field.
  function openMainWindow(): FakeWindow {
    const id = windows.length + 1
    const window: FakeWindow = {
      id,
      webContents: {
        id,
        isLoading: () => true,
        once: (event, listener) => {
          if (event === 'did-finish-load') {
            firstLoadListeners.push(listener)
          }
        }
      },
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      once: vi.fn()
    }
    windows.push(window)
    if (ipcHandles.has('window:isMaximized')) {
      throw new Error("Attempted to register a second handler for 'window:isMaximized'")
    }
    ipcHandles.add('window:isMaximized')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch only reads the fields FakeWindow provides.
    state.mainWindow = window as unknown as NonNullable<typeof state.mainWindow>
    return window
  }

  beforeEach(() => {
    windows = []
    showWindowWithoutStealingFocus.mockClear()
    isQuirkydSidecarLaunch.mockReturnValue(false)
    ipcHandles = new Set()
    firstLoadListeners = []
    startupSettled.mockClear()
    state.mainWindow = null
    state.isServeMode = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch only null-checks the runtime and marks its launch-record warm-up before the mocked RPC server takes it.
    state.runtime = {
      noteAgentLaunchStartupSettled: startupSettled
    } as unknown as NonNullable<typeof state.runtime>
    state.initialProxyApplicationReady = Promise.resolve()
    // Built the way preflight builds it for a desktop launch.
    state.desktopActivationGate = createServeDesktopActivationGate({
      initialState: 'initializing',
      activateWindow: () =>
        focusExistingMainWindow({
          app: electronApp,
          getWindow: () => state.mainWindow,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focusExistingMainWindow only calls the FakeWindow methods.
          openWindow: () => openMainWindow() as unknown as NonNullable<typeof state.mainWindow>
        })
    })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    electronApp.isPackaged = false
  })

  it('marks startup settled for the launch record only after the window has loaded and settled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      await initializeMainProcessReady({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch only calls once() on the returned window.
        openMainWindow: () => openMainWindow() as unknown as NonNullable<typeof state.mainWindow>,
        handleMacAppActivation: vi.fn()
      })
      expect(startupSettled).not.toHaveBeenCalled()

      for (const listener of firstLoadListeners) {
        listener()
      }
      expect(startupSettled).not.toHaveBeenCalled()
      vi.advanceTimersByTime(AGENT_LAUNCH_RECORD_WARMUP_DELAY_MS)
      expect(startupSettled).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('loads SSH targets on a windowless serve before paired clients can connect (#25886)', async () => {
    launchOrder.length = 0
    state.isServeMode = true
    vi.mocked(getServeOptions).mockReturnValueOnce({
      json: false,
      pairingAddress: null,
      noPairing: true,
      mobilePairing: false,
      grantDesktopControl: false,
      allowPublic: false,
      refusePublic: false,
      requireE2EEV2: false,
      recipeJson: false,
      projectRoot: null
    })
    Object.assign(state.runtime!, {
      refreshRestoredOrchestrationAuthority: vi.fn(async () => {}),
      reconcileLegacyWorkerTerminals: vi.fn(async () => {})
    })

    await initializeMainProcessReady({
      openMainWindow: () => {
        throw new Error('serve must not open a window')
      },
      handleMacAppActivation: vi.fn()
    })

    expect(windows).toHaveLength(0)
    expect(launchOrder).toEqual(['ssh-registered', 'rpc-start'])
    // Signals mark their quit, so the macOS native-quit guard lets them through (#15537).
    expect(registerServeSignalHandlers).toHaveBeenCalledWith(process, quitProcess)
    expect(installServeNativeQuitGuard).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: process.platform,
        closeDesktopWindows: quitFromUserCommand
      })
    )
  })
  it.each([
    { sidecar: false, bind: undefined, pinnedBindHost: undefined },
    { sidecar: false, bind: '0.0.0.0', pinnedBindHost: '0.0.0.0' },
    { sidecar: true, bind: undefined, pinnedBindHost: '127.0.0.1' },
    { sidecar: true, bind: '0.0.0.0', pinnedBindHost: '127.0.0.1' }
  ])(
    'enforces the serve bind policy (sidecar=$sidecar, bind=$bind)',
    async ({ sidecar, bind, pinnedBindHost }) => {
      state.isServeMode = true
      isQuirkydSidecarLaunch.mockReturnValue(sidecar)
      vi.mocked(getServeOptions).mockReturnValueOnce({
        json: false,
        pairingAddress: null,
        noPairing: true,
        mobilePairing: false,
        grantDesktopControl: false,
        allowPublic: false,
        refusePublic: false,
        requireE2EEV2: false,
        recipeJson: false,
        bind,
        projectRoot: null
      })
      Object.assign(state.runtime!, {
        refreshRestoredOrchestrationAuthority: vi.fn(async () => {}),
        reconcileLegacyWorkerTerminals: vi.fn(async () => {})
      })

      await initializeMainProcessReady({
        openMainWindow: () => {
          throw new Error('serve must not open a window')
        },
        handleMacAppActivation: vi.fn()
      })

      expect(rpcOptions.at(-1)).toMatchObject({ exposeNetworkByDefault: true })
      expect(rpcOptions.at(-1)?.pinnedBindHost).toBe(pinnedBindHost)
    }
  )
  it('saves Codex auth before a headless serve update restart, like the desktop does', async () => {
    setupHeadlessServeAutoUpdater.mockClear()
    state.isServeMode = true
    vi.mocked(getServeOptions).mockReturnValueOnce({
      json: false,
      pairingAddress: null,
      noPairing: true,
      mobilePairing: false,
      grantDesktopControl: false,
      allowPublic: false,
      refusePublic: false,
      requireE2EEV2: false,
      recipeJson: false,
      projectRoot: null
    })
    Object.assign(state.runtime!, {
      refreshRestoredOrchestrationAuthority: vi.fn(async () => {}),
      reconcileLegacyWorkerTerminals: vi.fn(async () => {})
    })
    const order: string[] = []
    const store = {
      flushPendingOrThrowAsync: vi.fn(async (options?: { fullCheckpoint?: boolean }) => {
        order.push(options?.fullCheckpoint ? 'store-checkpoint' : 'store-flush')
      })
    }
    const codexRuntimeHome = {
      syncForCurrentSelection: vi.fn(() => {
        order.push('codex-auth')
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the update restart hook only flushes the store.
    state.store = store as unknown as NonNullable<typeof state.store>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the update restart hook only calls the two sync methods.
    state.codexRuntimeHome = codexRuntimeHome as unknown as NonNullable<
      typeof state.codexRuntimeHome
    >
    try {
      await initializeMainProcessReady({
        openMainWindow: () => {
          throw new Error('serve must not open a window')
        },
        handleMacAppActivation: vi.fn()
      })

      expect(setupHeadlessServeAutoUpdater).toHaveBeenCalledTimes(1)
      const hooks = setupHeadlessServeAutoUpdater.mock.calls[0][1]
      expect(hooks.onBeforeUpdateQuitFailure).toBe('abort')
      await hooks.onBeforeUpdateQuit()
      expect(codexRuntimeHome.syncForCurrentSelection).toHaveBeenCalledTimes(1)
      expect(order.at(0)).toBe('codex-auth')
      expect(order.at(-1)).toBe('store-checkpoint')
    } finally {
      state.store = null
      state.codexRuntimeHome = null
    }
  })
})
