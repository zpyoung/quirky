import { addPRRefreshOutcomeObserver } from '../github/pr-refresh-coordinator'
import { getPRBody } from '../github/pr-body'
import { getGitHubLocalGitOptionArgs, getGitHubRepoConnectionId } from '../ipc/github-repo-routing'
import { readProjectGrants } from '../plugins/plugin-project-scopes'
import { dirname } from 'node:path'
import { pluginWorkflowPorts } from '../plugins/plugin-workflow-ports'
import { app, BrowserWindow, shell } from 'electron'
import { performance } from 'node:perf_hooks'
import { requireWorkstreamService } from '../runtime/rpc/methods/fork-workstreams/workstream-rpc-caller'
import { PluginService } from '../plugins/plugin-service'
import { PluginMarketplaceService } from '../plugins/plugin-marketplace-service'
import { PluginMarketplaceInstaller } from '../plugins/plugin-marketplace-installer'
import { PluginBundledBootstrapCoordinator } from '../plugins/plugin-bundled-bootstrap-coordinator'
import { getPluginsDataDir } from '../plugins/plugin-discovery'
import { resolveBundledPluginRoot } from '../plugins/plugin-bundled-bootstrap'
import { resolvePluginHostEntryPath } from '../plugins/plugin-host-process'
import { applyPluginConsent, applyPluginEnablement } from '../plugins/plugin-enablement'
import { setPluginServiceForRpc } from '../runtime/rpc/methods/plugins'
import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../shared/plugins/plugin-consent-state'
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
  state.pluginService = new PluginService({
    userDataPath: app.getPath('userData'),
    hostVersion: app.getVersion(),
    profileDirectory: dirname(store.getDataFile()),
    workflows: pluginWorkflowPorts(runtime),
    projectId: process.env.QUIRKY_PLUGIN_PROJECT_ID,
    projectGrants: readProjectGrants(process.env.QUIRKY_PLUGIN_PROJECT_SCOPES),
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
              ...getGitHubLocalGitOptionArgs(store, repo)
            )
        })
      }),
    projectCatalog: async () => ({
      projects: store.getProjects(),
      groups: store.getProjectGroups(),
      folders: store.getFolderWorkspaces(),
      worktrees: await runtime.listPluginWorkspaceIdentities(),
      repos: runtime
        .listRepos()
        .map(({ id, projectGroupId }) => ({ id, projectGroupId: projectGroupId ?? null }))
    }),
    resolveSession: (project, runId, sessionId) =>
      requireWorkstreamService(runtime).resolveHistorySession(project, runId, sessionId),
    pipelineHistory: (project) => requireWorkstreamService(runtime).pipelineHistory(project),
    currentRuns: (projectId) => requireWorkstreamService(runtime).currentPipelineRuns(projectId),
    subscribeToRuns: (listener) => requireWorkstreamService(runtime).onChanged(listener),
    isPluginSystemEnabled: () =>
      process.env.QUIRKY_PLUGIN_RECOVERY !== '1' &&
      state.store?.getSettings().pluginSystemEnabled === true,
    getDisabledPlugins: () => normalizePluginIdList(state.store?.getSettings().disabledPlugins),
    getPluginConsents: () => normalizePluginConsents(state.store?.getSettings().pluginConsents),
    setDevPluginPaths: (devPluginPaths) =>
      store.updateSettings({ devPluginPaths }, { notifyListeners: true }),
    getDevPluginPaths: () => normalizePluginIdList(state.store?.getSettings().devPluginPaths),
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
  const requestBundledPluginBootstrap = (): void => {
    void bundledPluginBootstrap
      .request()
      .then((result) => {
        for (const failure of result?.errors ?? []) {
          console.warn(`[plugins] failed to publish bundled ${failure.pluginKey}:`, failure.error)
        }
      })
      .catch((error) => console.warn('[plugins] failed to bootstrap bundled plugins:', error))
  }
  store.onSettingsChanged((updates) => {
    if (updates.pluginSystemEnabled === true) {
      requestBundledPluginBootstrap()
    }
  })
  // Why: headless `quirky serve` clients reach plugins through the runtime RPC
  // methods, which resolve the service via this module-level setter. Consent
  // over RPC uses the same hash-keyed write path as the desktop dialog.
  setPluginServiceForRpc(state.pluginService, {
    applyConsent: (request) =>
      applyPluginConsent({ store, pluginService: state.pluginService!, ...request }),
    applyEnablement: (pluginKey, enabled) =>
      applyPluginEnablement({ store, pluginService: state.pluginService!, pluginKey, enabled })
  })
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
  requestBundledPluginBootstrap()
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
