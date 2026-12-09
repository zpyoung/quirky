import { afterEach, beforeEach, vi } from 'vitest'
import * as electron from 'electron'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/vitest-host-ports-setup'
import { setPtyHostBindings } from './pty-host-bindings'
import { testPtyIpcSurface } from './pty-ipc-test-surface'
import type { Mock } from 'vitest'
import {
  handleMock,
  onMock,
  removeHandlerMock,
  removeAllListenersMock,
  existsSyncMock,
  statSyncMock,
  accessSyncMock,
  mkdirSyncMock,
  readFileSyncMock,
  writeFileSyncMock,
  chmodSyncMock,
  linuxCliShimMock,
  getPathMock,
  loginPreflightExecFileMock,
  spawnMock,
  openCodeBuildPtyEnvMock,
  openCode2BuildPtyEnvMock,
  mimoCodeBuildPtyEnvMock,
  openCodeClearPtyMock,
  buildAgentHookEnvMock,
  clearAgentHookPaneStateMock,
  registerPaneKeyAliasMock,
  piBuildPtyEnvMock,
  piClearPtyMock,
  isPwshAvailableMock,
  wslUncDirectoryExistsAsyncMock,
  classifyErrorMock,
  registerPtyMock,
  unregisterPtyMock,
  setMigrationUnsupportedPtyMock,
  clearMigrationUnsupportedPtyMock,
  clearMigrationUnsupportedPtysForPaneKeyMock,
  clearPaneKeyAliasesForPtyMock,
  recordCodexPaneAccountMock,
  forgetCodexPaneAccountMock,
  getCodexPaneAccountMock,
  ensureCodexBackfillRecoveryMock
} from './pty-ipc-mock-registry'
import { makeDisposable } from './pty-ipc-test-constants'
import { createPtyIpcProcessEnvScope } from './pty-ipc-process-env-scope'
import {
  LocalPtyProvider,
  _resetLocalPtyProviderStateForTest
} from '../providers/local-pty-provider'
import { setLocalPtyProvider } from './pty/provider/registry'
import { _resetHiddenRendererPtyDeliveryGateForTest } from './pty-hidden-delivery-gate'
import { __resetShellStartupEnvCache } from '../pty/shell-startup-env'

/** The mocked webContents each suite asserts sends against. */
export type PtyIpcTestWebContents = {
  id: number
  on: Mock
  send: Mock
  removeListener: Mock
  // Why real Electron has this: webContents can be destroyed a beat before its BrowserWindow
  // during close, so renderer-liveness guards check both. Omitting it here let those guards
  // pass vacuously in every suite (STA-2373 / STA-5373).
  isDestroyed: Mock
}

/** The mocked BrowserWindow handed to registerPtyHandlers. */
export type PtyIpcTestMainWindow = {
  isDestroyed: () => boolean
  isFocused: () => boolean
  isVisible: () => boolean
  isMinimized: () => boolean
  webContents: PtyIpcTestWebContents
}

export type PtyIpcSuiteEnvironment = {
  handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>
  mainWindow: PtyIpcTestMainWindow
  mainWindowIpcEvent: { sender: PtyIpcTestWebContents }
  foreignWindowIpcEvent: { sender: PtyIpcTestWebContents }
}

/** Registers the shared beforeEach/afterEach every pty IPC suite file relies on. */
export function createPtyIpcSuiteEnvironment(): PtyIpcSuiteEnvironment {
  const handlers = new Map<string, (_event: unknown, ...args: unknown[]) => unknown>()
  const mainWindow = {
    isDestroyed: () => false,
    isFocused: () => true,
    isVisible: () => true,
    isMinimized: () => false,
    webContents: {
      id: 1,
      on: vi.fn(),
      send: vi.fn(),
      removeListener: vi.fn(),
      isDestroyed: vi.fn(() => false)
    }
  }
  const mainWindowIpcEvent = { sender: mainWindow.webContents }
  const foreignWindowIpcEvent = {
    sender: {
      id: 2,
      on: vi.fn(),
      send: vi.fn(),
      removeListener: vi.fn(),
      isDestroyed: vi.fn(() => false)
    }
  }
  const envScope = createPtyIpcProcessEnvScope()

  beforeEach(() => {
    // Why here: pty.ts registers against injected surfaces now, so the mocked ipcMain
    // must be installed for the shared `handlers` map to keep capturing registrations.
    setPtyHostBindings({ ipc: testPtyIpcSurface() })
    // Why here: pty.ts reads app paths and the packaged flag through the AppEnvironment
    // port now, so the shared vi.mock('electron') app object alone is inert. Back the
    // port with the same mocks so every suite's existing expectations still hold.
    // Why read through the electron mock instead of hardcoding: suites toggle
    // `app.isPackaged` mid-test to exercise dev-mode spawn paths, so the port must
    // observe the same mutable field rather than freeze a value at install time.
    const electronAppMock = (
      vi.mocked(electron) as unknown as {
        app: { isPackaged: boolean; getPath: (name: string) => string; getVersion: () => string }
      }
    ).app
    installFakeAppEnvironment({
      getPath: (name) => electronAppMock.getPath(name),
      isPackaged: () => electronAppMock.isPackaged,
      getVersion: () => electronAppMock.getVersion()
    })
    envScope.applyTestEnvDefaults()
    handlers.clear()
    handleMock.mockReset()
    onMock.mockReset()
    removeHandlerMock.mockReset()
    removeAllListenersMock.mockReset()
    existsSyncMock.mockReset()
    statSyncMock.mockReset()
    accessSyncMock.mockReset()
    mkdirSyncMock.mockReset()
    readFileSyncMock.mockReset()
    writeFileSyncMock.mockReset()
    chmodSyncMock.mockReset()
    linuxCliShimMock.mockReset()
    linuxCliShimMock.mockImplementation((options: { userDataPath: string }) =>
      join(options.userDataPath, 'linux-quirky-cli-shim')
    )
    getPathMock.mockReset()
    loginPreflightExecFileMock.mockReset()
    spawnMock.mockReset()
    openCodeBuildPtyEnvMock.mockReset()
    openCode2BuildPtyEnvMock.mockReset()
    mimoCodeBuildPtyEnvMock.mockReset()
    openCodeClearPtyMock.mockReset()
    buildAgentHookEnvMock.mockReset()
    clearAgentHookPaneStateMock.mockReset()
    registerPaneKeyAliasMock.mockReset()
    piBuildPtyEnvMock.mockReset()
    piClearPtyMock.mockReset()
    isPwshAvailableMock.mockReset()
    wslUncDirectoryExistsAsyncMock.mockReset()
    wslUncDirectoryExistsAsyncMock.mockResolvedValue(null)
    classifyErrorMock.mockReset()
    registerPtyMock.mockReset()
    unregisterPtyMock.mockReset()
    setMigrationUnsupportedPtyMock.mockReset()
    clearMigrationUnsupportedPtyMock.mockReset()
    clearMigrationUnsupportedPtysForPaneKeyMock.mockReset()
    clearPaneKeyAliasesForPtyMock.mockReset()
    recordCodexPaneAccountMock.mockReset()
    forgetCodexPaneAccountMock.mockReset()
    getCodexPaneAccountMock.mockReset()
    ensureCodexBackfillRecoveryMock.mockReset()
    ensureCodexBackfillRecoveryMock.mockResolvedValue(undefined)
    mainWindow.webContents.on.mockReset()
    mainWindow.webContents.send.mockReset()
    mainWindow.webContents.removeListener.mockReset()
    // Why re-stub, not just reset: a bare mockReset returns undefined, which reads as "alive"
    // by accident rather than by intent, and hides a test that forgot to restore liveness.
    mainWindow.webContents.isDestroyed.mockReset()
    mainWindow.webContents.isDestroyed.mockReturnValue(false)
    // Why: hidden-delivery gate state is module-level (PTY-keyed), so tests must not leak hidden bits across cases.
    _resetHiddenRendererPtyDeliveryGateForTest()
    __resetShellStartupEnvCache()

    // Why: mirror real Electron — ipcMain.handle throws on a duplicate channel, catching re-registration that forgot removeHandler.
    handleMock.mockImplementation((channel: string, handler: (...a: unknown[]) => unknown) => {
      if (handlers.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`)
      }
      handlers.set(channel, handler)
    })
    removeHandlerMock.mockImplementation((channel: string) => {
      handlers.delete(channel)
    })
    // Why: production gates PTY sends on pty:rendererDispatcherReady; model a live page by firing the handshake as soon as it registers.
    onMock.mockImplementation((channel: string, listener: (...args: unknown[]) => void) => {
      if (channel === 'pty:rendererDispatcherReady') {
        listener(mainWindowIpcEvent)
        // Drain the handshake's empty flush so it can't later perturb send-timing assertions.
        if (vi.isFakeTimers()) {
          vi.advanceTimersByTime(0)
        }
      }
    })
    getPathMock.mockReturnValue('/tmp/quirky-user-data')
    // Why: wrapper roots resolve from QUIRKY_USER_DATA_PATH; mirror the mocked userData so ZDOTDIR/wrapper assertions match.
    process.env.QUIRKY_USER_DATA_PATH = '/tmp/quirky-user-data'
    existsSyncMock.mockReturnValue(true)
    // size: the shell wrapper writer verifies each generated file is non-empty.
    statSyncMock.mockReturnValue({ isDirectory: () => true, mode: 0o755, size: 1 })
    readFileSyncMock.mockReturnValue('')
    openCodeBuildPtyEnvMock.mockImplementation((_ptyId: string, existingConfigDir?: string) => ({
      QUIRKY_OPENCODE_HOOK_PORT: '4567',
      QUIRKY_OPENCODE_HOOK_TOKEN: 'opencode-token',
      QUIRKY_OPENCODE_PTY_ID: 'test-pty',
      OPENCODE_CONFIG_DIR: existingConfigDir
        ? '/tmp/quirky-opencode-overlay'
        : '/tmp/quirky-opencode-config'
    }))
    openCode2BuildPtyEnvMock.mockImplementation((_ptyId: string, existingConfigDir?: string) => ({
      QUIRKY_OPENCODE_HOOK_PORT: '4567',
      QUIRKY_OPENCODE_HOOK_TOKEN: 'opencode2-token',
      QUIRKY_OPENCODE_PTY_ID: 'test-pty',
      OPENCODE_CONFIG_DIR: existingConfigDir
        ? '/tmp/quirky-opencode2-overlay'
        : '/tmp/quirky-opencode2-config'
    }))
    mimoCodeBuildPtyEnvMock.mockImplementation((_ptyId: string, existingConfigDir?: string) => ({
      MIMOCODE_CONFIG_DIR: existingConfigDir
        ? '/tmp/quirky-mimocode-overlay'
        : '/tmp/quirky-mimocode-shared'
    }))
    buildAgentHookEnvMock.mockReturnValue({
      QUIRKY_AGENT_HOOK_PORT: '5678',
      QUIRKY_AGENT_HOOK_TOKEN: 'agent-token'
    })
    piBuildPtyEnvMock.mockImplementation(
      (
        _ptyId: string,
        existingAgentDir?: string,
        kind?: string,
        options?: { materializeDefaultHome?: boolean }
      ) => {
        const materializeDefaultHome = options?.materializeDefaultHome !== false
        if (kind === 'omp') {
          // Why: bare shells no longer create ~/.omp; only a userData status path is set (#10196).
          if (!existingAgentDir && !materializeDefaultHome) {
            return {
              QUIRKY_OMP_STATUS_EXTENSION:
                '/tmp/quirky-user-data/omp-managed-status-extension/quirky-agent-status.ts'
            }
          }
          return {
            QUIRKY_OMP_SOURCE_AGENT_DIR: existingAgentDir ?? '/tmp/default-omp-agent',
            QUIRKY_OMP_STATUS_EXTENSION: `${existingAgentDir ?? '/tmp/default-omp-agent'}/extensions/quirky-agent-status.ts`
          }
        }
        if (kind === 'prime-agent') {
          if (!existingAgentDir && !materializeDefaultHome) {
            return {}
          }
          return {
            QUIRKY_PRIME_AGENT_SOURCE_AGENT_DIR: existingAgentDir ?? '/tmp/default-prime-agent'
          }
        }
        if (!existingAgentDir && !materializeDefaultHome) {
          return {}
        }
        return {
          QUIRKY_PI_SOURCE_AGENT_DIR: existingAgentDir ?? '/tmp/default-pi-agent'
        }
      }
    )
    isPwshAvailableMock.mockReturnValue(false)
    spawnMock.mockReturnValue({
      onData: vi.fn(() => makeDisposable()),
      onExit: vi.fn(() => makeDisposable()),
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      process: 'zsh',
      pid: 12345
    })
  })

  afterEach(() => {
    _resetLocalPtyProviderStateForTest()
    vi.useRealTimers()
    setLocalPtyProvider(new LocalPtyProvider())
    envScope.restoreProcessEnv()
  })

  return { handlers, mainWindow, mainWindowIpcEvent, foreignWindowIpcEvent }
}
