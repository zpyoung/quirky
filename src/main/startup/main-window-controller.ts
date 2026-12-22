import { app, type BrowserWindow } from 'electron'
import { createMainWindow, loadMainWindow } from '../window/createMainWindow'
import type { MainWindowOpenOptions } from '../window/main-window-contracts'
import { argvRequestsBackgroundOpen } from '../../shared/background-open-argv'
import {
  recordCrashBreadcrumb,
  recordCoalescedCrashBreadcrumb
} from '../crash-reporting/crash-breadcrumb-store'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/durable-crash-breadcrumb'
import { shouldRecoverRendererAfterProcessGone } from '../crash-reporting/process-gone-classification'
import { logStartupMilestone } from './startup-diagnostics'
import { notifyMainWindowBecameVisible } from '../window/main-window-visibility'
import { setTrayAttention } from '../tray/system-tray'
import { createSystemTrayDeferred, showRendererRecoveryPrompt } from './main-window-actions'
import { attachMainWindowCoreServices } from './main-window-core-services'
import {
  clearMainWindowAgentStatusListeners,
  installMainWindowAgentStatusListeners
} from './main-window-agent-status'
import { mainProcessState as state } from './main-process-state'
import {
  clearExpectedRendererReload,
  markExpectedRendererReload,
  markRecoveryReloadInFlight,
  getExpectedTeardownScope,
  recordProcessGoneCrash
} from './main-window-lifecycle-flags'
import { presentGpuFallbackRecoveredLaunchPrompt } from './gpu-lifecycle'
import {
  resumeSyntheticTitleSpinnerTimer,
  stopSyntheticTitleSpinnerTimer
} from './synthetic-title-runtime'
import { requireMainWindowServices } from './main-window-service-readiness'
import {
  applyBackgroundActivationPolicy,
  applyServeDesktopWindowActivationPolicy
} from '../window/foreground-activation-policy'
import { recordRendererLaunchFailureProbe } from '../window/renderer-launch-failure-probe'
import { getChatReleaseService } from '../chat-plugin/chat-release-service'
import { installChatReleaseWindowRecovery } from '../chat-plugin/chat-release-recovery'
import {
  installPluginViewFreezeRecovery,
  turnOffPluginViews
} from '../plugins/plugin-view-freeze-recovery'

import { isResourceWindowVisible } from '../window/resource-view-admission'

const TRAY_CREATE_FALLBACK_MS = 12_000
const AGENT_STATE_CRASH_BREADCRUMB_MIN_INTERVAL_MS = 30_000

export function openMainWindow(options: MainWindowOpenOptions = {}): BrowserWindow {
  logStartupMilestone('open-main-window-start')
  // The launch's first window honours the background request `quirky open` put on its argv.
  const revealInBackground =
    options.revealInBackground ??
    (!state.hasOpenedMainWindow && argvRequestsBackgroundOpen(process.argv))
  const { store, keybindings } = requireMainWindowServices({
    store: state.store,
    runtime: state.runtime,
    stats: state.stats,
    usage: state.usage,
    rateLimits: state.rateLimits,
    automations: state.automations,
    codexAccounts: state.codexAccounts,
    codexRuntimeHome: state.codexRuntimeHome,
    claudeAccounts: state.claudeAccounts,
    claudeRuntimeAuth: state.claudeRuntimeAuth,
    keybindings: state.keybindings
  })
  if (state.isServeMode) {
    applyServeDesktopWindowActivationPolicy({ warn: console.warn })
  }
  const window = createMainWindow(store, {
    getIsQuitting: () => state.isQuitting,
    onQuitAborted: () => {
      state.isQuitting = false
      clearExpectedRendererReload()
    },
    onRendererProcessGone: (details, webContentsId, liveness) => {
      recordProcessGoneCrash(
        'renderer',
        'renderer',
        details.reason,
        details.exitCode ?? null,
        { processType: 'renderer', ...liveness },
        webContentsId
      )
      // Why before the recovery reload: the reloaded renderer must already see the failed trial.
      void getChatReleaseService()?.onRendererGone()
      // Why: launch-failed only says a spawn failed; the probe's errno (EAGAIN = process limit) names the cause.
      if (details.reason === 'launch-failed' && !state.isQuitting) {
        void recordRendererLaunchFailureProbe(details)
      }
    },
    shouldRecoverRenderer: (details, webContentsId) =>
      shouldRecoverRendererAfterProcessGone({
        reason: details.reason,
        expectedTeardown: getExpectedTeardownScope(webContentsId, false)
      }),
    onRendererRecoveryExhausted: ({ details, recentRecoveryCount, cause, lowCommit, retry }) => {
      // Why distinct names: a stalled reload or a low-commit hold never opened the breaker, and a bundle that says it did misreads the failure.
      recordDurableCrashBreadcrumb(
        cause === 'reload-stalled'
          ? 'renderer_recovery_reload_exhausted'
          : cause === 'launch-failed'
            ? 'renderer_recovery_launch_backoff_exhausted'
            : cause === 'low-commit'
              ? 'renderer_recovery_low_commit_prompt'
              : 'renderer_recovery_circuit_breaker_open',
        {
          reason: details.reason,
          exitCode: details.exitCode ?? null,
          recentRecoveryCount,
          ...lowCommit
        }
      )
      void showRendererRecoveryPrompt(
        recentRecoveryCount,
        cause,
        retry,
        lowCommit?.availableCommitMB
      )
    },
    deferLoad: true,
    ...(options.revealOnDidFinishLoad === true ? { revealOnDidFinishLoad: true } : {}),
    revealInBackground,
    title: state.devInstanceIdentity?.name ?? app.name,
    getKeybindings: () => keybindings.getOverrides(),
    onBeforeReload: ({ ignoreCache, webContentsId }) => {
      if (state.mainWindow?.webContents.id === webContentsId) {
        markExpectedRendererReload(webContentsId)
      }
      recordCrashBreadcrumb('manual_reload_requested', { ignoreCache })
    },
    // Manual retries also preserve PTYs, but have their own intent breadcrumb.
    onBeforeRecoveryReload: (webContentsId, trigger) => {
      markRecoveryReloadInFlight(webContentsId)
      if (trigger === 'automatic') {
        recordDurableCrashBreadcrumb('renderer_recovery_reload')
      }
    },
    // Pair the intent breadcrumb with its path-free outcome.
    onRecoveryReloadOutcome: ({ status, ...outcome }) => {
      recordDurableCrashBreadcrumb(`renderer_recovery_reload_${status}`, outcome)
    }
  })
  recordCrashBreadcrumb('main_window_created')
  logStartupMilestone('window-created')
  const createTray = createSystemTrayDeferred(window, () => logStartupMilestone('tray-created'))
  window.once('ready-to-show', () => {
    logStartupMilestone('ready-to-show')
    setImmediate(createTray)
  })
  window.once('show', () => {
    logStartupMilestone('window-shown')
    void presentGpuFallbackRecoveredLaunchPrompt(window)
  })
  const trayCreateFallback = setTimeout(createTray, TRAY_CREATE_FALLBACK_MS)
  trayCreateFallback.unref?.()
  const rendererWebContentsId = window.webContents.id
  const onFirstWindowLoad = (): void => {
    clearExpectedRendererReload(rendererWebContentsId)
    recordCrashBreadcrumb('main_window_loaded')
    logStartupMilestone('did-finish-load')
    // Why cleared here: a reload drops the old ui:openMarkdownFiles listener, and the fresh
    // renderer re-attaches by pulling. Pushing into the gap between would be silently lost.
    state.osDocumentOpenListenerReady = false
  }
  window.webContents.on('did-finish-load', onFirstWindowLoad)
  attachMainWindowCoreServices(window, {
    markExpectedRendererReload,
    recordRendererReload: (ignoreCache) =>
      recordCrashBreadcrumb('renderer_reload_requested', { ignoreCache })
  })
  state.mainWindow = window
  state.hasOpenedMainWindow = true
  // Why first: its hang timer must fire before the release trial's, so one reload follows both.
  const pluginViewRecovery = installPluginViewFreezeRecovery({
    window,
    contents: window.webContents,
    turnOff: (views, reason) => turnOffPluginViews(store, views, reason),
    isQuitting: () => state.isQuitting
  })
  const chatRelease = getChatReleaseService()
  const disposeChatReleaseRecovery = chatRelease
    ? installChatReleaseWindowRecovery({
        service: chatRelease,
        window,
        reload: () => {
          if (pluginViewRecovery.isRestarting()) {
            return
          }
          markExpectedRendererReload(rendererWebContentsId)
          loadMainWindow(window)
        }
      })
    : null
  const publishResourceVisibility = (): void => {
    if (!window.isDestroyed()) {
      window.webContents.send('memory:resourceWindowVisibility', isResourceWindowVisible(window))
    }
  }
  window.on('show', publishResourceVisibility)
  window.on('restore', publishResourceVisibility)
  window.on('hide', publishResourceVisibility)
  window.on('minimize', publishResourceVisibility)
  window.on('show', resumeSyntheticTitleSpinnerTimer)
  window.on('restore', resumeSyntheticTitleSpinnerTimer)
  window.on('hide', stopSyntheticTitleSpinnerTimer)
  window.on('minimize', stopSyntheticTitleSpinnerTimer)
  window.on('show', notifyMainWindowBecameVisible)
  window.on('restore', notifyMainWindowBecameVisible)
  window.on('show', () => setTrayAttention(false))
  window.on('restore', () => setTrayAttention(false))
  installMainWindowAgentStatusListeners({
    window,
    onRecordAgentState: (agentType, status) =>
      recordCoalescedCrashBreadcrumb({
        name: 'agent_state_changed',
        data: { agentType, state: status },
        coalesceKey: `agent:${agentType}:${status}`,
        minIntervalMs: AGENT_STATE_CRASH_BREADCRUMB_MIN_INTERVAL_MS
      })
  })
  window.on('closed', () => {
    if (state.mainWindow === window) {
      state.mainWindow = null
      if (state.isServeMode) {
        applyBackgroundActivationPolicy({ serveWithoutDesktopWindow: true, warn: console.warn })
      }
    }
    clearExpectedRendererReload(rendererWebContentsId)
    disposeChatReleaseRecovery?.()
    pluginViewRecovery.dispose()
    state.automations?.setWebContents(null)
    clearMainWindowAgentStatusListeners()
  })
  logStartupMilestone('load-start')
  loadMainWindow(window, options.loadObserver)
  return window
}
