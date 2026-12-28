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
import { bindPluginApprovalAttention } from '../needs-you/plugin-approval-brokers'
import { installPluginAgentHost } from '../plugins/plugin-agent-host'
import { openChatsWithSavedWork } from '../pi-durable/durable-saved-work-startup'
import { getProfileUserDataPath } from '../quirky-profiles/profile-storage-paths'
import { pluginWorkflowPorts } from '../plugins/plugin-workflow-ports'
import { app, BrowserWindow, shell } from 'electron'
import { performance } from 'node:perf_hooks'
import type { FileReferencesPort } from '../plugins/plugin-file-references'
import { showSingleFlightOpenDialog } from '../ipc/single-flight-open-dialog'
import { PluginCaptures } from '../plugins/plugin-captures'
import { capturesOwner } from '../plugins/plugin-captures-owner'
import { PluginProjectActivity } from '../plugins/plugin-project-activity'
import { loopStartsOwner } from '../plugins/plugin-loop-starts-owner'
import { projectActivityOwner } from '../plugins/plugin-project-activity-owner'
import { PluginService } from '../plugins/plugin-service'
import { snapshotWorkspaceResolver } from '../plugins/plugin-snapshot-workspace'
import { workspaceTabsOwner, type FindOrOpenPage } from '../plugins/plugin-workspace-tabs-owner'
import { whenBrowserMainWindowReady } from '../browser/browser-main-window-readiness'
import { findOrCreateBrowserTabInRenderer } from '../runtime/browser/browser-tab-renderer-create'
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

/** The window a plugin's request came from, or the only one there is. */
function pluginWindow(): BrowserWindow | null {
  const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  return target && !target.isDestroyed() ? target : null
}

function fileReferenceDesktop(
  runtime: QuirkyRuntimeService
): NonNullable<FileReferencesPort['desktop']> {
  const worktreeId = (workspaceId: string) => workspaceId.replace(/^worktree:/, '')
  return {
    choose: async (item) => {
      const { canceled, filePaths } = await showSingleFlightOpenDialog(
        { properties: [item === 'file' ? 'openFile' : 'openDirectory'] },
        pluginWindow()
      )
      return canceled ? null : (filePaths[0] ?? null)
    },
    openFile: async (workspaceId, path, line) => {
      await runtime.openMobileFile(
        `id:${worktreeId(workspaceId)}`,
        path,
        'host',
        line === undefined ? undefined : { line }
      )
    },
    openFolder: (workspaceId, path) => {
      const target = pluginWindow()
      if (!target) {
        throw new Error('window_unavailable')
      }
      target.webContents.send('plugins:revealFolder', {
        worktreeId: worktreeId(workspaceId),
        path
      })
    },
    openDiff: (diff) => {
      const target = pluginWindow()
      if (!target) {
        throw new Error('window_unavailable')
      }
      target.webContents.send('plugins:openCitedDiff', diff)
    },
    showExternal: (path) => shell.showItemInFolder(path)
  }
}

/** Leaves time for the rest of a command when the window is closed or still starts. */
const PAGE_WINDOW_WAIT_MS = 3000

const pageInWindow: FindOrOpenPage = async (request) => {
  const window = await whenBrowserMainWindowReady(PAGE_WINDOW_WAIT_MS)
  return window && findOrCreateBrowserTabInRenderer(window, request)
}

function pluginCaptures(
  runtime: QuirkyRuntimeService,
  profileDirectory: string,
  { projectCatalog, projectGrants }: ReturnType<typeof pluginOwnerOptions>
): PluginCaptures {
  return new PluginCaptures({
    catalog: projectCatalog,
    projectGrants,
    port: capturesOwner(runtime, profileDirectory, {
      showInWindow: (target) => sendToPluginWindow('plugins:openCaptureSource', target),
      showInFinder: (path) => shell.showItemInFolder(path)
    })
  })
}

/** False when there is no window, so a plugin never claims to have shown something. */
function sendToPluginWindow(channel: string, target: unknown): boolean {
  const window = pluginWindow()
  window?.webContents.send(channel, target)
  return window !== null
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
  const ownerApprovalsAttention = pluginApprovalAttention(runtime, ownerApprovals)
  bindPluginApprovalAttention(runtime, ownerApprovalsAttention)
  const ownerOptions = pluginOwnerOptions(store, runtime, app.getPath('userData'), app.getVersion())
  state.pluginService = new PluginService({
    ...ownerOptions,
    fileReferences: ownerOptions.fileReferences && {
      ...ownerOptions.fileReferences,
      desktop: fileReferenceDesktop(runtime)
    },
    workspaceTabs: workspaceTabsOwner(runtime, snapshotWorkspaceResolver(store, runtime), {
      page: pageInWindow
    }),
    executionSnapshots: executionSnapshotsOwner(
      store,
      runtime,
      profileDirectory,
      countActiveWorkspaceSessions
    ),
    agentUsage: agentUsageOwner(runtime),
    loopHistory: { reader: () => findLoopHistory(runtime) },
    ownerApprovals,
    captures: pluginCaptures(runtime, profileDirectory, ownerOptions),
    projectActivity: new PluginProjectActivity({
      catalog: ownerOptions.projectCatalog,
      projectGrants: ownerOptions.projectGrants,
      port: projectActivityOwner(
        runtime,
        store,
        (target) => sendToPluginWindow('plugins:openProjectActivity', target),
        profileDirectory
      )
    }),
    loopStarts: loopStartsOwner(runtime, (target) =>
      sendToPluginWindow('plugins:openLoopDraft', target)
    ),
    ownerApprovalsPort: ownerApprovalsAttention,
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
      const target = pluginWindow()
      if (!target) {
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
  openChatsWithSavedWork({
    stateDirectory: getProfileUserDataPath(),
    openChatHost: () => runtime.prepareStructuredAgentSessionStartupRestoration()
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
