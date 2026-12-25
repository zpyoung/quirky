import { addPRRefreshOutcomeObserver } from '../github/pr-refresh-coordinator'
import { getPRBody } from '../github/pr-body'
import { getGitHubLocalGitOptionArgs, getGitHubRepoConnectionId } from '../ipc/github-repo-routing'
import { dirname } from 'node:path'
import { agentUsageOwner, countActiveWorkspaceSessions } from '../plugins/plugin-agent-usage-owner'
import { executionSnapshotsOwner } from '../plugins/plugin-execution-snapshot-owner'
import { bindPluginOwner, pluginOwnerOptions } from '../plugins/plugin-owner'
import { PluginOwnerApprovalBroker } from '../plugins/plugin-owner-approvals'
import {
  bindNeedsYouPluginApprovals,
  followPluginApprovalOwners,
  followPluginConsentReviews,
  pluginApprovalAttention
} from '../needs-you/sources/plugin-approval'
import { installPluginAgentHost } from '../plugins/plugin-agent-host'
import { pluginWorkflowPorts } from '../plugins/plugin-workflow-ports'
import { app, BrowserWindow, shell } from 'electron'
import { performance } from 'node:perf_hooks'
import { PluginService } from '../plugins/plugin-service'
import { PluginMarketplaceService } from '../plugins/plugin-marketplace-service'
import { PluginMarketplaceInstaller } from '../plugins/plugin-marketplace-installer'
import { PluginBundledBootstrapCoordinator } from '../plugins/plugin-bundled-bootstrap-coordinator'
import { requestBundledPlugins } from '../plugins/plugin-bundled-bootstrap-request'
import { getPluginsDataDir } from '../plugins/plugin-discovery'
import { resolveBundledPluginRoot } from '../plugins/plugin-bundled-bootstrap'
import { resolvePluginHostEntryPath } from '../plugins/plugin-host-process'
import { projectPluginAgentStatusChangedPayload } from '../plugins/plugin-agent-status-event'
import { setMainPluginLanguagePacks, setMainUiLanguage } from '../i18n/main-i18n'
import { rebuildAppMenu } from '../menu/register-app-menu'
import { rebuildSystemTrayMenu } from '../tray/system-tray'
import { resolveLoginShellEnvironment } from './login-shell-environment'
import { logStartupMilestone } from './startup-diagnostics'
import { agentHookServer } from '../agent-hooks/server'
import { emitPluginWorktreeLifecycle } from './main-process-pty-startup'
import { mainProcessState as state } from './main-process-state'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { findLoopHistory } from '../runtime/rpc/methods/fork-loops/service-binding'

function sendToAllWindows(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload)
    }
  }
}

export async function initializeMainProcessPlugins(runtime: QuirkyRuntimeService): Promise<void> {
  const store = state.store
  const keybindings = state.keybindings
  if (!store || !keybindings) {
    throw new Error('Store and keybindings must be initialized before plugins')
  }
  const pluginSystemStartupStartedAt = performance.now()
  state.pluginMarketplaceService = new PluginMarketplaceService({
    pluginsDataDir: getPluginsDataDir(app.getPath('userData'))
  })
  state.pluginMarketplaceInstaller = new PluginMarketplaceInstaller({
    marketplace: state.pluginMarketplaceService,
    userDataPath: app.getPath('userData'),
    hostVersion: app.getVersion()
  })
  const profileDirectory = dirname(store.getDataFile())
  const ownerApprovals = new PluginOwnerApprovalBroker()
  bindNeedsYouPluginApprovals(runtime, ownerApprovals)
  state.pluginService = new PluginService({
    ...pluginOwnerOptions(store, runtime, app.getPath('userData'), app.getVersion()),
    executionSnapshots: executionSnapshotsOwner(
      store,
      runtime,
      profileDirectory,
      countActiveWorkspaceSessions
    ),
    agentUsage: agentUsageOwner(runtime),
    loopHistory: { reader: () => findLoopHistory(runtime) },
    ownerApprovals,
    ownerApprovalsPort: pluginApprovalAttention(runtime, ownerApprovals),
    workflows: pluginWorkflowPorts(runtime),
    subscribeToPullRequests: (observe) =>
      addPRRefreshOutcomeObserver((candidate, outcome) => {
        if (outcome.kind !== 'found' || !candidate.worktreeId) {
          return
        }
        const repo = store.getRepos().find((item) => item.id === candidate.repoId)
        if (!repo) {
          return
        }
        const { pr } = outcome
        observe({
          worktreeId: candidate.worktreeId,
          repoId: repo.id,
          pr,
          fetchBody: () =>
            getPRBody(
              repo.path,
              pr.number,
              pr.prRepo ?? null,
              getGitHubRepoConnectionId(repo),
              ...getGitHubLocalGitOptionArgs(repo)
            )
        })
      }),
    getKeybindings: () => state.keybindings?.getOverrides() ?? {},
    hostEntryPath: resolvePluginHostEntryPath(app.getAppPath(), app.isPackaged),
    linkHooks: {
      getWindowCount: () => BrowserWindow.getAllWindows().length,
      openExternalUrl: (url) => shell.openExternal(url),
      openPath: (p) => shell.openPath(p)
    },
    openPanelInRenderer: (pluginKey, panelId) => {
      const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      if (!target || target.isDestroyed()) {
        return false
      }
      target.webContents.send('plugins:openPanel', { pluginKey, panelId })
      return true
    },
    resolveLoginShellEnv: () => resolveLoginShellEnvironment(),
    notifyServicesChanged: (pluginKey, services) => {
      sendToAllWindows('plugins:servicesChanged', { pluginKey, services })
    }
  })
  state.pluginService.setRuntimeDelegate(runtime)
  state.pluginService.panelPush.subscribe((push) => sendToAllWindows('plugins:panelPush', push))
  const bundledPluginBootstrap = new PluginBundledBootstrapCoordinator({
    root: resolveBundledPluginRoot({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath()
    }),
    userDataPath: app.getPath('userData'),
    hostVersion: app.getVersion(),
    isEnabled: () => state.store?.getSettings().pluginSystemEnabled === true,
    refreshPlugins: () => state.pluginService?.refresh() ?? Promise.resolve()
  })
  const requestBundledPluginBootstrap = () => requestBundledPlugins(bundledPluginBootstrap)
  store.onSettingsChanged((updates) => {
    if (updates.pluginSystemEnabled === true) {
      void requestBundledPluginBootstrap()
    }
  })
  bindPluginOwner(store, state.pluginService, requestBundledPluginBootstrap)
  followPluginApprovalOwners(ownerApprovals, state.pluginService)
  followPluginConsentReviews(runtime, state.pluginService)
  installPluginAgentHost(state.pluginService)
  // Lazy kernel: initialize() only discovers manifests — no worker forks, no
  // panel reads. Zero plugin code runs before an explicit trigger.
  void state.pluginService
    .initialize()
    .then(() => {
      logStartupMilestone('plugin-system-initialized', {
        durationMs: Number((performance.now() - pluginSystemStartupStartedAt).toFixed(2)),
        installedPlugins: state.pluginService?.getDiscovered().length ?? 0
      })
    })
    .catch((error) => console.warn('[plugins] failed to initialize plugin service:', error))
  state.pluginService.onChanged((event) => {
    if (
      event.contentPacksChanged &&
      setMainPluginLanguagePacks(state.pluginService?.contentPacks.languagePacks.list() ?? [])
    ) {
      void setMainUiLanguage(store.getSettings().uiLanguage).then(() => {
        rebuildAppMenu()
        rebuildSystemTrayMenu()
      })
    }
    sendToAllWindows('plugins:changed', event)
  })
  void requestBundledPluginBootstrap()
  // v0 plugin event seams: agent status (hook pipeline tap) + worktree
  // lifecycle (runtime tap). Server-side filtered per plugin subscription.
  agentHookServer.subscribeEnrichedStatus((enriched) => {
    const payload = projectPluginAgentStatusChangedPayload(enriched)
    if (payload) {
      state.pluginService?.emitEvent('agent.status.changed', payload)
    }
  })
  runtime.onWorktreeLifecycle(emitPluginWorktreeLifecycle)
}
