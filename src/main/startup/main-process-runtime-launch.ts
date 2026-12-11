import { app, type BrowserWindow } from 'electron'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../shared/layout-owner-switch'
import { placeUnshownLiveTerminalsBestEffort } from '../runtime/terminal/adoption/unshown-live-terminal-placement'
import { is } from '@electron-toolkit/utils'
import {
  getCanonicalUserDataPath,
  migrateMobilePairingDataToCanonicalUserDataPath
} from '../persistence'
import { QuirkyRuntimeRpcServer } from '../runtime/runtime-rpc'
import { resolveServePinnedBindHost } from './serve-pinned-bind-host'
import { isQuirkydSidecarLaunch } from '../window/foreground-activation-policy'
import { registerMobileHandlers } from '../ipc/mobile'
import { getLocalPtyProvider } from '../ipc/pty/provider/registry'
import { registerHeadlessPtyRuntime } from '../ipc/pty/register-headless-runtime'
import { LocalPtyProvider } from '../providers/local-pty-provider'
import { publishHeadlessRuntimeGraph } from '../runtime/headless-runtime-graph'
import { OffscreenBrowserBackend } from '../browser/offscreen-browser-backend'
import { memorySaverIdleMs } from '../browser/offscreen-page-idle-freeing'
import { browserManager } from '../browser/browser-manager'
import { getServeOptions, getBundledWebClientRoot, printServeReady } from './main-process-serve'
import {
  bindTerminalRuntimeStartupServices,
  handleCodexHomePtySpawned,
  handlePtyExit,
  startTerminalRuntimeStartupServices
} from './main-process-pty-startup'
import { prepareCodexRuntimeHomeForLaunch } from './codex-launch-preparation'
import { prepareCodexSessionResumeForLaunch } from './codex-session-resume-launch'
import { installServeQuitHandling } from './serve-quit-handling'
import { registerHeadlessServeSshHandlers } from './headless-serve-ssh-registration'
import { settleServeDesktopActivation } from './serve-desktop-activation'
import {
  recordRuntimeRpcStartFailure,
  showRuntimeRpcStartupFailureDialog
} from '../runtime/runtime-rpc-startup-failure'
import { registerCliForHeadlessServe } from './serve-cli-registration'
import { scheduleAllPendingHistoryTreeRemovals } from '../terminal-history-deletion'
import { triggerStartupNotificationRegistration } from '../ipc/startup-notification-registration'
import { mainProcessState as state } from './main-process-state'
import { setupHeadlessServeAutoUpdater } from '../window/main-window-updater'
import { preserveStateBeforeUpdateRestart } from '../update-restart-preservation'
import { resolveUpdateInstallMode } from '../updater'
import { scheduleAgentLaunchRecordWarmup } from './agent-launch-record-warmup'
import { emitServeBrowserIdentityActionLine } from '../server/serve-stdout-boundary'
import { getBrowserIdentityModeStatus } from '../browser/browser-identity-mode-store'
import type { MainWindowOpenOptions } from '../window/main-window-contracts'
import { startTerminalServicesAfterFirstWindowLoad } from './first-window-terminal-startup'

// Why: bounds notices queued while no renderer drains them.
const MAX_PENDING_PAIRING_NOTIFICATIONS = 8

type RuntimeService = NonNullable<typeof state.runtime>

export type MainProcessRuntimeLaunchOptions = {
  openMainWindow: (options?: MainWindowOpenOptions) => BrowserWindow
  handleMacAppActivation: () => void
}

function settleDesktopActivation(): void {
  const gate = state.desktopActivationGate
  if (!gate) {
    return
  }
  settleServeDesktopActivation(gate, {
    hasPersistentPtyProvider: !(getLocalPtyProvider() instanceof LocalPtyProvider)
  })
}

function installRuntimeRpc(
  runtime: RuntimeService,
  serveOptions: ReturnType<typeof getServeOptions> | null
): QuirkyRuntimeRpcServer {
  // Why: existing installs may have pairing creds under the late app.getPath('userData'); copy them forward before switching to the canonical path.
  migrateMobilePairingDataToCanonicalUserDataPath(app.getPath('userData'))
  // Why: parallel E2E Electron instances would race the fixed port (EADDRINUSE); port 0 gives each a random OS-assigned port.
  const isE2E = Boolean(process.env.QUIRKY_E2E_USER_DATA_DIR)
  const requestedE2EWsPort = process.env.QUIRKY_E2E_RUNTIME_WS_PORT
  const e2eWsPort = requestedE2EWsPort === undefined ? 0 : Number(requestedE2EWsPort)
  if (isE2E && (!Number.isInteger(e2eWsPort) || e2eWsPort < 0 || e2eWsPort > 65_535)) {
    throw new Error(`Invalid QUIRKY_E2E_RUNTIME_WS_PORT value: ${requestedE2EWsPort}`)
  }
  // Why: pin dev to 6779 so `pnpm dev` doesn't race packaged Quirky on 6778 and fall back to a random port, breaking deterministic mobile pairing/repro (STA-1511).
  const devWsPort = is.dev && !isE2E ? 6779 : undefined
  const pinnedBindHost =
    isE2E && !app.isPackaged && process.env.QUIRKY_E2E_RUNTIME_LOOPBACK_ONLY === '1'
      ? '127.0.0.1'
      : resolveServePinnedBindHost({
          quirkydSidecar: isQuirkydSidecarLaunch(),
          serveOptions
        })
  const runtimeRpc = new QuirkyRuntimeRpcServer({
    runtime,
    // Why: mobile pairing needs the stable pre-setName() path (getCanonicalUserDataPath), not a late app.getPath('userData') that drops paired devices across restarts.
    userDataPath: getCanonicalUserDataPath(),
    enableWebSocket: true,
    // Why: STA-2370 — the desktop app binds the WS listener to loopback until the user pairs a device;
    // `quirky serve` is an explicit remote opt-in, and E2E keeps the wide bind its harness connects over.
    exposeNetworkByDefault: Boolean(serveOptions) || isE2E,
    ...(pinnedBindHost !== undefined ? { pinnedBindHost } : {}),
    ...(serveOptions
      ? {
          serveNetworkSources: {
            allowPublic: serveOptions.allowPublic,
            refusePublic: serveOptions.refusePublic,
            pairingAddress: serveOptions.pairingAddress
          },
          requireE2EEV2: serveOptions.requireE2EEV2
        }
      : {}),
    ...(isE2E ? { wsPort: e2eWsPort } : {}),
    ...(devWsPort !== undefined ? { wsPort: devWsPort } : {}),
    ...(serveOptions?.wsPort !== undefined
      ? {
          wsPort: serveOptions.wsPort,
          // Why: only explicit `quirky serve --port` overrides a stale STA-1511 fallback (issue #8535); default/dev stay fallback-first for pairing stability.
          preferPinnedWsPort: true,
          requirePinnedWsPort: true
        }
      : {}),
    webClientRoot: getBundledWebClientRoot()
  })
  state.runtimeRpc = runtimeRpc
  registerMobileHandlers(runtimeRpc, {
    consumePendingUnpairedDeviceAuthFailure: (webContentsId) => {
      if (
        !state.mainWindow ||
        state.mainWindow.isDestroyed() ||
        state.mainWindow.webContents.id !== webContentsId ||
        !state.pendingUnpairedDeviceAuthFailure
      ) {
        return false
      }
      state.pendingUnpairedDeviceAuthFailure = false
      return true
    },
    consumePendingPairingNotifications: (webContentsId) => {
      if (
        !state.mainWindow ||
        state.mainWindow.isDestroyed() ||
        state.mainWindow.webContents.id !== webContentsId
      ) {
        return []
      }
      return state.pendingDesktopPairingNotifications.splice(0)
    }
  })
  // Why: links minted by `quirky pair` and first connections of new devices are security-relevant; tell the owner.
  if (!serveOptions) {
    runtimeRpc.setOnDesktopPairingNotification((notification) => {
      const queue = state.pendingDesktopPairingNotifications
      const existingIndex = queue.findIndex((item) => item.deviceId === notification.deviceId)
      if (existingIndex !== -1) {
        queue.splice(existingIndex, 1)
      }
      queue.push(notification)
      if (queue.length > MAX_PENDING_PAIRING_NOTIFICATIONS) {
        queue.splice(0, queue.length - MAX_PENDING_PAIRING_NOTIFICATIONS)
      }
      if (state.mainWindow && !state.mainWindow.isDestroyed()) {
        state.mainWindow.webContents.send('mobile:pairingNotification')
      }
    })
  }
  // Why: repeated direct auth failures otherwise look like a client that never connects; point users to re-pairing.
  runtimeRpc.setOnUnpairedDeviceAuthFailure(() => {
    // Why: runtime startup races renderer mount; retain the one-shot until the listener consumes it.
    state.pendingUnpairedDeviceAuthFailure = true
    if (state.mainWindow && !state.mainWindow.isDestroyed()) {
      state.mainWindow.webContents.send('mobile:unpairedDeviceAuthFailure')
    }
  })
  return runtimeRpc
}

async function launchServeMode(
  runtime: RuntimeService,
  runtimeRpc: QuirkyRuntimeRpcServer,
  serveOptions: NonNullable<ReturnType<typeof getServeOptions>>
): Promise<void> {
  // Why here: headless serve has no window to unblock, so keep the persisted proxy strictly
  // ahead of every fetcher this phase can reach (CLI install, RPC clients).
  await state.initialProxyApplicationReady
  // Why: headless PTYs must not start on the fallback provider, then get swept when an activated renderer registers desktop lifecycle handlers.
  await state.localPtyStartupReady
  await state.localPtyProviderStartupReady
  await registerHeadlessPtyRuntime(
    runtime,
    prepareCodexRuntimeHomeForLaunch,
    () => state.store!.getSettings(),
    (target) => state.claudeRuntimeAuth!.prepareForClaudeLaunch(target),
    state.store!,
    prepareCodexSessionResumeForLaunch,
    { onCodexHomePtySpawned: handleCodexHomePtySpawned, onPtyExit: handlePtyExit }
  )
  await runtime.refreshRestoredOrchestrationAuthority()
  await runtime.reconcileLegacyWorkerTerminals()
  // Switch point: main shows live terminals no pane shows, before any client attaches.
  if (QUIRKY_LAYOUT_OWNER_IS_MAIN) {
    await placeUnshownLiveTerminalsBestEffort(runtime)
  }
  // Why: headless servers can't mount <webview> panes; use offscreen WebContents, gated on a real display so browser.headless.v1 stays honest.
  if (state.headlessBrowserDisplayAvailable) {
    runtime.setOffscreenBrowserBackend(
      new OffscreenBrowserBackend(browserManager, {
        getAgentBrowserBridge: () => state.agentBrowserBridge,
        onPageNavigated: (page) => runtime.serveBrowserPageNavigated(page),
        isPageSaved: (page) => runtime.serveBrowserPageSaved(page),
        idleFreeMs: () => memorySaverIdleMs(state.store?.getSettings())
      })
    )
  }
  publishHeadlessRuntimeGraph(runtime)
  // Why before RPC binds: the first paired client must already see this host's SSH targets.
  registerHeadlessServeSshHandlers(state.store!, runtime)
  await runtimeRpc.start().catch((error) => {
    console.error('[runtime] Failed to start headless RPC transport:', error)
    throw error
  })
  scheduleAgentLaunchRecordWarmup(null)
  // Why: a phone paired to a headless host still registers and unregisters its token;
  // it simply never receives a push, because nothing dispatches notifications here.
  settleDesktopActivation()
  installServeQuitHandling()
  await registerCliForHeadlessServe()
  // Why: headless serve never opens a renderer, so arm scheduled automation dispatch here.
  state.automations?.start()
  state.heimdall?.start()
  // Why: serve deletes worktrees too, and the history GC that normally drains delete tombstones is
  // armed from the main window — without this, a quit mid-removal leaks the tree until a desktop launch.
  void scheduleAllPendingHistoryTreeRemovals()
  emitServeBrowserIdentityActionLine(getBrowserIdentityModeStatus())
  await printServeReady(serveOptions)
  const store = state.store!
  setupHeadlessServeAutoUpdater(store, {
    onBeforeUpdateQuit: () =>
      preserveStateBeforeUpdateRestart({ codexRuntimeHome: state.codexRuntimeHome, store }),
    onBeforeUpdateQuitFailure: 'abort',
    updateInstallMode: resolveUpdateInstallMode(true)
  })
}

async function launchDesktopMode(
  runtimeRpc: QuirkyRuntimeRpcServer,
  shellPathReady: Promise<void>,
  firstWindow: BrowserWindow | null,
  openMainWindow: MainProcessRuntimeLaunchOptions['openMainWindow']
): Promise<void> {
  // Preserve the pre-split startup failure contract if composition ever hands
  // this phase an incomplete runtime graph.
  if (!runtimeRpc) {
    throw new Error('runtime_rpc_unavailable')
  }
  // Why: window and RPC startup run in parallel; registerPtyHandlers gates PTY spawns so RPC binds without racing the daemon provider swap.
  const [win, runtimeRpcStartResult] = await Promise.all([
    Promise.resolve(firstWindow ?? openMainWindow()),
    shellPathReady
      .then(() => runtimeRpc.start())
      .then(
        () => ({ ok: true as const }),
        (error: unknown) => {
          recordRuntimeRpcStartFailure(error)
          return { ok: false as const, error }
        }
      )
  ])
  scheduleAgentLaunchRecordWarmup(win)
  if (!runtimeRpcStartResult.ok) {
    // Why gated: this dialog is the only launch-phase text read through translateMain, and i18n
    // now settles alongside this phase — without the wait a non-English user could get the
    // English defaultValue fallback. Still off the renderer's path (it is failure-only).
    void state.mainProcessI18nReady.then(() =>
      showRuntimeRpcStartupFailureDialog(win, runtimeRpcStartResult.error)
    )
  }
  // Why after the window and not before it: the default-session request guard already holds every
  // fetcher until the persisted proxy lands, so this only has to keep the launch phase itself
  // ordered ahead of the push gateway — it must not gate the renderer.
  await state.initialProxyApplicationReady
  // Why after the proxy await: the push gateway client is an app-owned fetcher, so it must not
  // issue its first request ahead of the persisted proxy.
  // Why: macOS notification permission dialog must fire after the window is shown, else it's hidden behind the maximized window.
  win.once('show', () => {
    // Why: store can be null if init failed earlier; bail rather than throw inside an Electron event listener.
    const store = state.store
    if (store && store.getOnboarding().closedAt !== null) {
      triggerStartupNotificationRegistration(store)
    }
  })
}

export async function initializeMainProcessRuntimeLaunch(
  options: MainProcessRuntimeLaunchOptions
): Promise<void> {
  const runtime = state.runtime
  if (!runtime) {
    throw new Error('Runtime must be initialized before launch')
  }
  let serveOptions: ReturnType<typeof getServeOptions> | null = null
  try {
    serveOptions = state.isServeMode ? getServeOptions(process.argv) : null
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    app.exit(1)
    return
  }
  state.serveOptions = serveOptions
  const runtimeRpc = installRuntimeRpc(runtime, serveOptions)
  const shellPathReady = state.shellPathReady
  let firstWindow: BrowserWindow | null = null
  if (app.isPackaged && !serveOptions) {
    firstWindow = startTerminalServicesAfterFirstWindowLoad({
      bindServices: bindTerminalRuntimeStartupServices,
      openWindow: (loadObserver) => options.openMainWindow({ loadObserver }),
      shellPathReady,
      startServices: startTerminalRuntimeStartupServices,
      fallbackServices: () => ({
        firstWindowReady: Promise.resolve(),
        localPtyReady: Promise.resolve(),
        localPtyProviderReady: Promise.resolve()
      })
    }).window
  } else {
    await shellPathReady
    bindTerminalRuntimeStartupServices(Promise.resolve(startTerminalRuntimeStartupServices()))
  }
  app.on('activate', options.handleMacAppActivation)
  if (serveOptions) {
    await launchServeMode(runtime, runtimeRpc, serveOptions)
    return
  }
  await launchDesktopMode(runtimeRpc, shellPathReady, firstWindow, options.openMainWindow)
}
