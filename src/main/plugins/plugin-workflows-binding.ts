import type { Completion } from '../../shared/plugins/plugin-workflows'
import type { PluginAuditLog } from './plugin-audit-log'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginServiceOptions } from './plugin-service-options'
import type { PluginWorkerController } from './plugin-worker-controller'
import { PluginWorkflows, type WorkflowDispatch } from './plugin-workflows'
export type { PluginWorkflows }

export function bindWorkflows(
  options: PluginServiceOptions,
  dispatch: WorkflowDispatch,
  find: (key: string) => ValidDiscoveredPlugin | null,
  approved: (plugin: ValidDiscoveredPlugin) => boolean,
  ensure: PluginWorkerController['ensure'],
  audit: Pick<PluginAuditLog, 'record'>
) {
  const isLive = (plugin: ValidDiscoveredPlugin) =>
    find(plugin.pluginKey)?.generation === plugin.generation && approved(plugin)
  const deliver = async (key: string, event: Completion) => {
    const current = find(key)
    if (!current || !approved(current)) {
      throw new Error('stale_generation')
    }
    const handle = await ensure(current)
    if (!isLive(current)) {
      throw new Error('stale_generation')
    }
    await new Promise<void>((resolve, reject) =>
      handle.deliverEvent('agent.session.completed', event, (ok) =>
        ok ? resolve() : reject(new Error('delivery_failed'))
      )
    )
  }
  return new PluginWorkflows(
    options.profileDirectory ?? options.userDataPath,
    options.workflows,
    dispatch,
    isLive,
    deliver,
    options.projectCatalog,
    ensure,
    options.subscribeToPullRequests,
    options.inspectRepository,
    options.dispatchProjectAlert,
    options.botItems,
    options.executionSnapshots,
    options.agentUsage,
    {
      workspaces: options.workspaces,
      sessions: options.sessions,
      loopStarts: options.loopStarts,
      executionLeases: options.executionLeases,
      ownerApprovals: options.ownerApprovals,
      ownerApprovalsPort: options.ownerApprovalsPort,
      loopHistory: options.loopHistory,
      loopWork: options.loopWork,
      sourceSnapshots: options.sourceSnapshots,
      fileReferences: options.fileReferences,
      languageServers: options.languageServers,
      captures: options.captures,
      projectActivity: options.projectActivity,
      reviewNotes: options.reviewNotes,
      approvedRequirements: options.approvedRequirements,
      workEvidence: options.workEvidence,
      workspaceTabs: options.workspaceTabs,
      projectGrants: options.projectGrants,
      projectWithdrawals: options.projectWithdrawals,
      publishResourceViewCard: options.publishResourceViewCard,
      audit
    },
    options.checkRuns
  )
}
