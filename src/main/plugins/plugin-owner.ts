import { scopedBotItems } from './plugin-bot-items'
import { getBotServices } from '../bots/bot-services'
import { WorkspaceLanguageServers } from '../language-navigation/workspace-language-servers'
import { resourceViewChatCards } from '../native-chat/agent-session-wire/resource-view-chat-card'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { installPluginPiFolderSettings } from '../pi/rpc-plugin-agent-folder'
import {
  executionSnapshotsOwner,
  reconcileOwnedExecutionSnapshots
} from './plugin-execution-snapshot-owner'
import { checkRunsOwner } from './plugin-check-runs-owner'
import { repositoryInspector } from './plugin-repository-owner'
import { PinnedSourceTrees } from './pinned-source-trees'
import { loopStartsOwner } from './plugin-loop-starts-owner'
import { findLoopNestedWork } from '../runtime/rpc/methods/fork-loops/service-binding'
import { sessionsOwner } from './plugin-sessions-owner'
import { approvedRequirementsOwner } from './plugin-approved-requirements-owner'
import { resolveObjectiveWorkspaceTarget } from '../fork-heimdall-objective/workspace-target'
import { workEvidenceOwner } from './plugin-work-evidence-owner'
import { reviewNotesOwner } from './plugin-review-notes-owner'
import { snapshotWorkspaceResolver } from './plugin-snapshot-workspace'
import { workspacesOwner } from './plugin-workspaces-owner'
import { workspaceTabsOwner } from './plugin-workspace-tabs-owner'
import { externalFileHandles } from './external-file-handle'
import { fileSightings } from './file-sighting'
import { sourceCitationSeals } from './source-citation-seal'
import { dirname, join } from 'node:path'
import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../shared/plugins/plugin-consent-state'
import type { Store } from '../persistence'
import { observedChatCollection } from '../trace-observation/observed-chat-collection'
import { getTraceObservation } from '../trace-observation/runtime-trace-observation'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { requireHeimdallKernel } from '../runtime/rpc/methods/fork-heimdall/kernel-binding'
import { requireHeimdallObjectiveStore } from '../runtime/rpc/methods/fork-heimdall-objective/objective-binding'
import { setPluginServiceForRpc } from '../runtime/rpc/methods/plugins'
import {
  applyPluginConsent,
  applyPluginEnablement,
  applyPluginProjectGrants,
  grantNewProjects
} from './plugin-enablement'
import { normalizePluginApprovals } from './plugin-approval-settings'
import {
  futureProjectExclusions,
  normalizeProjectGrants,
  normalizeProjectWithdrawals,
  readProjectGrants
} from './plugin-project-scopes'
import type { PluginService } from './plugin-service'
import type { PluginServiceOptions } from './plugin-service-options'

export function pluginOwnerOptions(
  store: Store,
  runtime: QuirkyRuntimeService,
  userDataPath: string,
  hostVersion: string
): PluginServiceOptions {
  const profileDirectory = dirname(store.getDataFile())
  void reconcileOwnedExecutionSnapshots(profileDirectory).catch(() => {})
  const environmentProjectGrants = readProjectGrants(process.env.QUIRKY_PLUGIN_PROJECT_SCOPES)
  const executionSnapshots = executionSnapshotsOwner(store, runtime, profileDirectory)
  return {
    userDataPath,
    hostVersion,
    profileDirectory,
    projectId: process.env.QUIRKY_PLUGIN_PROJECT_ID,
    autoGrantFuture: (key) => !!futureProjectExclusions(store.getSettings(), key),
    projectGrants: () => ({
      ...normalizeProjectGrants(store.getSettings().pluginProjectGrants),
      ...environmentProjectGrants
    }),
    projectWithdrawals: () =>
      normalizeProjectWithdrawals(store.getSettings().pluginProjectWithdrawals),
    environmentProjectGrants,
    botItems: (plugin, method, input, catalog, call, check) =>
      scopedBotItems(
        plugin,
        method,
        input,
        () => getBotServices(runtime)?.runtime,
        catalog,
        call,
        check
      ),
    dispatchProjectAlert: (input) => runtime.dispatchPluginNotification(input),
    inspectRepository: repositoryInspector(store, runtime),
    executionSnapshots,
    checkRuns: checkRunsOwner(store, runtime, executionSnapshots),
    sourceSnapshots: {
      resolveWorkspace: snapshotWorkspaceResolver(store, runtime),
      pinnedTrees: new PinnedSourceTrees()
    },
    fileReferences: {
      resolveWorkspace: snapshotWorkspaceResolver(store, runtime),
      handles: externalFileHandles(join(profileDirectory, 'file-reference-key')),
      sightings: fileSightings(join(profileDirectory, 'file-reference-key')),
      citations: sourceCitationSeals(join(profileDirectory, 'file-reference-key'))
    },
    languageServers: new WorkspaceLanguageServers(),
    chatTraces: observedChatCollection({
      service: () => getTraceObservation(runtime),
      record: (sessionId) => readAgentSessionRecordStore()?.getRecord(sessionId) ?? null
    }),
    reviewNotes: reviewNotesOwner({
      folders: () => store.getFolderWorkspaces(),
      updateFolder: (id, updates) => runtime.updateFolderWorkspace(id, updates),
      worktree: (selector) => runtime.showManagedWorktree(selector),
      updateWorktree: (selector, updates) => runtime.updateManagedWorktreeMeta(selector, updates)
    }),
    approvedRequirements: approvedRequirementsOwner({
      watchers: () => requireHeimdallKernel(runtime).list(),
      objectiveStore: () => requireHeimdallObjectiveStore(runtime),
      resolveTarget: (enrollment) => resolveObjectiveWorkspaceTarget(runtime, enrollment)
    }),
    workEvidence: workEvidenceOwner({
      chats: async () => {
        await runtime.ensureStructuredAgentSessionHost()
        const host = getStructuredAgentSessionHost()
        return (
          host && {
            records: () => host.deps.store.listRecords(),
            facts: host.chatRecords.workFacts
          }
        )
      },
      traces: () => getTraceObservation(runtime)
    }),
    workspaceTabs: workspaceTabsOwner(runtime, snapshotWorkspaceResolver(store, runtime)),
    workspaces: workspacesOwner(store, runtime, profileDirectory),
    sessions: sessionsOwner(store, runtime, profileDirectory),
    loopStarts: loopStartsOwner(runtime),
    loopWork: () => findLoopNestedWork(runtime),
    publishResourceViewCard: resourceViewChatCards(async () => {
      await runtime.ensureStructuredAgentSessionHost()
      return getStructuredAgentSessionHost()
    }),
    // a host with an owner inbox replaces this; elsewhere a request must not look delivered
    ownerApprovalsPort: {
      onSubmit: () => {
        throw new Error('owner_approvals_unavailable')
      }
    },
    projectCatalog: async () => ({
      projects: store.getProjects(),
      groups: store.getProjectGroups(),
      folders: store.getFolderWorkspaces(),
      worktrees: await runtime.listPluginWorkspaceIdentities(),
      repos: runtime
        .listRepos()
        .map(({ id, projectGroupId }) => ({ id, projectGroupId: projectGroupId ?? null }))
    }),
    isPluginSystemEnabled: () =>
      process.env.QUIRKY_PLUGIN_RECOVERY !== '1' &&
      store.getSettings().pluginSystemEnabled === true,
    getDisabledPlugins: () => normalizePluginIdList(store.getSettings().disabledPlugins),
    getPluginConsents: () => normalizePluginConsents(store.getSettings().pluginConsents),
    approvalStore: {
      read: () => normalizePluginApprovals(store.getSettings().pluginApprovals),
      write: (pluginApprovals) =>
        store.updateSettings({ pluginApprovals }, { notifyListeners: true })
    },
    setDevPluginPaths: (devPluginPaths) =>
      store.updateSettings({ devPluginPaths }, { notifyListeners: true }),
    getDevPluginPaths: () => normalizePluginIdList(store.getSettings().devPluginPaths)
  }
}

export function bindPluginOwner(
  store: Store,
  pluginService: PluginService,
  bootstrapBundled: () => Promise<string[]> = async () => []
) {
  installPluginPiFolderSettings(() => store.getSettings())
  setPluginServiceForRpc(pluginService, {
    isSystemEnabled: () => store.getSettings().pluginSystemEnabled === true,
    turnOnSystem: async () => {
      store.updateSettings({ pluginSystemEnabled: true }, { notifyListeners: true })
      const errors = await bootstrapBundled()
      await pluginService.refresh()
      return errors
    },
    applyConsent: (request) => applyPluginConsent({ store, pluginService, ...request }),
    applyEnablement: (pluginKey, enabled) =>
      applyPluginEnablement({ store, pluginService, pluginKey, enabled }),
    applyProjectGrants: (params) => applyPluginProjectGrants({ store, pluginService, ...params })
  })
  let queued = false
  const schedule = () => {
    if (queued || !Object.keys(store.getSettings().pluginFutureProjectExclusions ?? {}).length) {
      return
    }
    queued = true
    queueMicrotask(() => {
      queued = false
      void grantNewProjects(store, pluginService).catch((error) =>
        console.warn('[plugins] Could not grant new projects:', error)
      )
    })
  }
  // Discovery also catches projects added while plugins were off or the host was offline.
  const stopDiscovery = pluginService.onChanged(schedule)
  const stopWrites = store.onStateWritten((domains) => {
    if (!domains || domains.includes('projects') || domains.includes('folderWorkspaces')) {
      schedule()
    }
  })
  return () => {
    stopDiscovery()
    stopWrites()
  }
}
