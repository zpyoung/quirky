import { app, net, session } from 'electron'
import { electronApp, is } from '@electron-toolkit/utils'
import { applyBackgroundActivationPolicy } from '../window/foreground-activation-policy'
import { applyElectronProxySettings } from '../network/proxy-settings'
import { installElectronProxyRequestGuard } from '../network/electron-proxy-request-guard'
import { handleElectronProxyLogin } from '../network/electron-proxy-credentials'
import { setNodeDistMirrorSettingReader } from '../node-runtime/node-dist-mirror-setting'
import { handleBrowserGuestLogin } from '../browser/browser-http-auth-prompt'
import { installMainThreadHangWatchdog } from '../hang-watchdog/main-thread-hang-watchdog'
import { preservePreviousHangDetection } from '../hang-watchdog/previous-hang-detection'
import { browserCertificateTrustController, browserManager } from '../browser/browser-manager'
import { browserSiteDisplayController } from '../browser/browser-site-display-controller'
import { ensureActiveQuirkyProfile } from '../quirky-profiles/profile-index-store'
import { getCanonicalUserDataPath } from '../persistence'
import { getAppEnvironment } from '../../shared/app-environment'
import { loadWslMoveFence } from '../persistence/moving-wsl-projects/wsl-move-scope-guard'
import { createProfileStateStoreForStartup } from '../persistence/profile-state/profile-state-startup-authority'
import { getProfileUserDataPath } from '../quirky-profiles/profile-storage-paths'
import { initializeBrowserClientHostId } from '../browser/browser-client-host-id'
import { scheduleSecretProtectionGapReport } from '../host/deferred-secret-protection-report'
import { withholdUnreachableKeychainForServe } from '../host/serve-keychain-guard'
import { initSshHostKeyStoreFile } from '../ssh/ssh-host-key-store'
import { initQuirkydHeldFenceTokenFile } from '../ssh/quirkyd-held-fence-tokens'
import { neutralizeLegacyTerminalShimDir } from '../pty/legacy-terminal-shim-dir'
import { applyAppIcon } from '../app-icon'
import {
  shouldSuppressDevEducation,
  suppressDevEducationForStore
} from './dev-education-suppression'
import {
  awaitBrowserSessionProxies,
  setBrowserNetworkProxySettingsResolver
} from '../browser/browser-session-proxy'
import { installDocPreviewProtocolHandler } from '../browser/doc-preview-protocol'
import { installMediaPreviewProtocolHandler } from '../media/media-preview-protocol'
import { installJiraImageProtocolHandler } from '../jira/attachment-image-protocol'
import { registerDocPreviewGrantHandlers } from '../ipc/doc-preview-grant-ipc'
import { registerLocalArtifactsHandlers } from '../ipc/local-artifacts'
import { registerAppThemeBackgroundHandlers } from '../ipc/app-theme-background'
import { registerChatReleaseHandlers } from '../ipc/chat-release'
import { startLocalModules } from '../local-modules/desktop'
import { installChatReleaseProtocolHandler } from '../chat-plugin/chat-release-protocol'
import { installPluginViewProtocolHandler } from '../ipc/plugin-chat-views'
import { startChatReleaseService } from '../chat-plugin/chat-release-service'
import { chatReleaseRoot } from '../chat-plugin/chat-release-store'
import { recordCrashBreadcrumb } from '../crash-reporting/crash-breadcrumb-store'
import {
  initializeBrowserSessionsForApp,
  restoreBrowserSessionCookiesForLaunch
} from '../browser/browser-session-startup'
import { browserSessionRegistry } from '../browser/browser-session-registry'
import { logStartupMilestone } from './startup-diagnostics'
import { writeHttp1CompatibilityMarker } from './http1-compatibility-marker'
import { mainProcessState as state } from './main-process-state'
import { syncMacMenuBarIcon } from './main-window-actions'
import { updateGpuAccelerationAboutPanel } from './gpu-lifecycle'
import { agentHookServer } from '../agent-hooks/server'
import { isAgentStatusHooksEnabled } from '../agent-hooks/managed-agent-hook-controls'
import { reportProfileStateWriteFailure } from './profile-state-write-failure'
import { reportProfileStateSaveDelay } from './profile-state-save-delay'
import { preloadSsh2 } from '../ssh/ssh2-module-load'

export async function initializeReadyFoundation(): Promise<void> {
  logStartupMilestone('app-ready')
  // Why: a headless automated run or a windowless serve must not claim a macOS Dock tile or the menu bar.
  applyBackgroundActivationPolicy({
    serveWithoutDesktopWindow: state.isServeMode,
    warn: console.warn
  })
  installElectronProxyRequestGuard(session.defaultSession)
  app.on('login', (event, webContents, details, authInfo, callback) => {
    handleElectronProxyLogin(
      event,
      webContents,
      details,
      authInfo,
      callback,
      session.defaultSession
    )
    handleBrowserGuestLogin(event, webContents, details, authInfo, callback)
  })
  const canonicalUserDataPath = getCanonicalUserDataPath()
  preservePreviousHangDetection(canonicalUserDataPath)
  installMainThreadHangWatchdog({ userDataPath: canonicalUserDataPath })
  // Why: install certificate decisions before any webview or headless window issues its first TLS request.
  app.on(
    'certificate-error',
    (event, webContents, url, error, certificate, callback, isMainFrame) => {
      browserCertificateTrustController.handleCertificateError({
        event,
        webContents,
        url,
        error,
        certificate,
        callback,
        isMainFrame
      })
    }
  )
  const identity = state.devInstanceIdentity
  if (!identity) {
    throw new Error('Development identity is unavailable')
  }
  electronApp.setAppUserModelId(identity.appUserModelId)
  // Why: names the app menu/About panel. Dev already applied this pre-ready (see the
  // safeStorage note above); this call stays unconditional so packaged builds keep their
  // existing post-ready rename, which lands after the Keychain name is already resolved.
  app.setName(identity.appName)
  updateGpuAccelerationAboutPanel()
  if (state.isServeMode) {
    // Why before the profile loads: loading can decrypt secrets, which is the call that hangs.
    await withholdUnreachableKeychainForServe({
      usesMockKeychain: app.commandLine.hasSwitch('use-mock-keychain')
    })
  }
  const profile = ensureActiveQuirkyProfile()
  state.activeQuirkyProfile = profile
  // Why this early: the first window stamps the hosting id into its renderer's argv, so the durable
  // read has to have happened by then or the renderer and the browser-host lease disagree.
  initializeBrowserClientHostId(profile.profileDirectory)
  const profileState = await createProfileStateStoreForStartup({
    userDataPath: getProfileUserDataPath(),
    dataFile: profile.dataFile,
    databaseFile: profile.stateDatabaseFile,
    profileId: profile.profile.id,
    runtime: 'desktop',
    storageAuthority: state.isServeMode ? 'runtime' : 'desktop',
    onPersistenceFailure: reportProfileStateWriteFailure,
    onPersistenceSaveDelayChanged: reportProfileStateSaveDelay
  })
  state.profileStateStartup = {
    backend: profileState.backend,
    classification: profileState.classification,
    runtime: 'desktop',
    migrated: profileState.migrated
  }
  const store = profileState.store
  state.store = store
  if (store.getSshTargets().length > 0) {
    preloadSsh2()
  }
  setNodeDistMirrorSettingReader(() => store.getSettings().nodeDistMirrorUrl)
  // Why before any handler or runtime: a project a WSL move is taking must never get a new terminal.
  loadWslMoveFence(getAppEnvironment().getPath('userData'))
  // Why: create pending readiness before the guard can observe the default session.
  // Why parked on state instead of awaited here: Dock/Launchpad launches don't inherit shell
  // proxy env vars, so the persisted proxy must land before any app-owned network fetcher runs —
  // but the guard below already holds every default-session request until this settles, so
  // awaiting it inline only delayed window creation. Runtime launch awaits it before the first
  // fetcher (the desktop relay / headless serve).
  state.initialProxyApplicationReady = applyElectronProxySettings(store.getSettings()).then(
    (result) => {
      if (result.source === 'invalid-settings') {
        // Why (STA-3442): a silent DIRECT fallback made a dead configured proxy undiagnosable.
        console.warn('[proxy] persisted proxy settings are invalid; using direct networking')
      }
    },
    () => {
      console.warn('[proxy] Failed to apply network proxy settings')
    }
  )
  installElectronProxyRequestGuard(session.defaultSession)
  // Why armed here and not at install time: the report remembers what it last said, and
  // that state lives beside the profile data file, which does not exist until now.
  // Why scheduled and not called: the report probes the OS keyring, which blocks on Linux
  // and must not gate the first window (STA-5765).
  scheduleSecretProtectionGapReport({
    dataFile: profile.dataFile,
    force: process.env.QUIRKY_ALWAYS_REPORT_SECRET_PROTECTION === '1',
    deferUntilFirstWindow: !state.isServeMode,
    skipInDevelopment: is.dev
  })
  // Why here: the host key store is a sidecar of the same profile, and every SSH connect consults
  // it. Left unbound it reports nothing trusted, which is safe but silently discards our own
  // accept records on every launch.
  initSshHostKeyStoreFile(profile.dataFile)
  initQuirkydHeldFenceTokenFile(profile.dataFile)
  // Why: must precede PTY handler registration and run in headless serve too, which returns before openMainWindow.
  neutralizeLegacyTerminalShimDir(app.getPath('userData'))
  logStartupMilestone('store-loaded')
  // Why: pre-`ready` startup reads this flag from a marker so it never has to parse quirky-data.json.
  writeHttp1CompatibilityMarker(
    canonicalUserDataPath,
    store.getSettings().electronHttp1CompatibilityMode === true,
    profile.profile.id
  )
  store.onSettingsChanged((updates, settings) => {
    if ('electronHttp1CompatibilityMode' in updates) {
      writeHttp1CompatibilityMarker(
        canonicalUserDataPath,
        settings.electronHttp1CompatibilityMode === true,
        profile.profile.id
      )
    }
    if ('showMenuBarIcon' in updates) {
      // Why: Store is the mutation authority for all settings writes, so every macOS toggle updates the native item live.
      syncMacMenuBarIcon(settings.showMenuBarIcon !== false)
    }
    if ('agentStatusHooksEnabled' in updates) {
      agentHookServer.setStatusHooksEnabled(isAgentStatusHooksEnabled(settings))
    }
  })
  applyAppIcon(store.getSettings().appIcon)
  if (shouldSuppressDevEducation({ isDev: is.dev })) {
    suppressDevEducationForStore(store)
  }
  // Why: the partition installer reads the proxy through this resolver, so register it before sessions materialize.
  setBrowserNetworkProxySettingsResolver(() => state.store!.getSettings())
  // Why: the preview session is protocol-scoped, so the handler must exist before any preview webview attaches.
  installMediaPreviewProtocolHandler()
  installJiraImageProtocolHandler()
  installDocPreviewProtocolHandler()
  const chatReleaseDir = chatReleaseRoot(canonicalUserDataPath)
  const chatRelease = startChatReleaseService({
    root: chatReleaseDir,
    isPackaged: app.isPackaged,
    env: process.env,
    fetchRemote: (url, init) => net.fetch(url, init),
    recordBreadcrumb: recordCrashBreadcrumb
  })
  installChatReleaseProtocolHandler(chatReleaseDir)
  installPluginViewProtocolHandler(() => state.pluginService)
  registerDocPreviewGrantHandlers()
  if (!state.isServeMode) {
    registerLocalArtifactsHandlers(profile.profileDirectory)
    registerAppThemeBackgroundHandlers(profile.profileDirectory)
    registerChatReleaseHandlers(chatRelease)
    if (!(is.dev && process.env.ELECTRON_RENDERER_URL)) {
      // Install the protocol before any desktop renderer can commit its first document.
      startLocalModules(profile.profileDirectory)
    }
  }
  // Why: browser sessions serve desktop webviews and runtime profile commands, so init at app startup rather than via a renderer IPC path.
  initializeBrowserSessionsForApp({
    quirkyProfileId: profile.profile.id,
    profileDirectory: profile.profileDirectory,
    // Why: local direct-SSH partitions are scoped to targets, and the orphan
    // sweep must see the live target list or it would clear their cookie jars.
    listLocalSshTargetIds: () => {
      const currentStore = state.store
      if (!currentStore) {
        // Why: an empty list would read as "every SSH jar is an orphan"; throwing skips the sweep.
        throw new Error('ssh target store unavailable at partition sweep')
      }
      return currentStore.getSshTargets().map((target) => target.id)
    }
  })
  browserSiteDisplayController.followZoomSettings(store)
  browserManager.setSiteDisplayController(browserSiteDisplayController)
  try {
    // Why: awaited here so the first guest navigation cannot race the installer's fire-and-forget write.
    await awaitBrowserSessionProxies(browserSessionRegistry.listProfiles())
  } catch {
    console.warn('[proxy] Failed to apply network proxy settings to browser sessions')
  }
  await restoreBrowserSessionCookiesForLaunch()
}
