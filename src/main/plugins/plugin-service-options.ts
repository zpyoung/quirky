import type { PluginCaller } from '../../shared/plugins/plugin-host-protocol'
import type { RequestScope } from './plugin-requests'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { AgentUsagePort } from './plugin-agent-usage'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import type { ExecutionSnapshotsPort } from './plugin-execution-snapshots'
import type { OwnerApprovalsPort, PluginOwnerApprovalBroker } from './plugin-owner-approvals'
import type { SessionsPort } from './plugin-sessions'
import type { WorkspacesPort } from './plugin-workspaces'
import type { DispatchProjectAlert } from './plugin-project-alerts'
import type { InspectRepository } from './plugin-repository-reviews'
import type { SubscribeToPullRequests } from './plugin-pull-requests'
import type { ProjectIdentities } from './plugin-project-scopes'
import type { RunSessionTarget } from '../../shared/plugins/plugin-host-api'
import type { WorkflowPorts } from './plugin-workflows'
import type { HistoryRun } from '../../shared/fork-workstreams/pipeline-history'
import type { CurrentRun } from './plugin-pipeline-runs'
import type { PluginWorkerFactory } from './plugin-worker-manager'
import type { PluginLinkHostHooks } from './plugin-host-service-bindings'
import type { KeybindingOverrides } from '../../shared/keybindings'

export type PluginHostCallOrigin = {
  viaPanel: boolean
  caller?: PluginCaller
  scope?: RequestScope
}

export type PluginServiceOptions = {
  userDataPath: string
  profileDirectory?: string
  hostVersion: string
  workflows?: WorkflowPorts
  projectId?: string
  projectGrants?: Record<string, string[]>
  projectCatalog?: () => Promise<ProjectIdentities>
  botItems?: (
    plugin: ValidDiscoveredPlugin,
    method: 'botItems.list' | 'botItems.execute',
    input: unknown,
    catalog: PluginServiceOptions['projectCatalog'],
    call: (method: string, data: unknown) => Promise<unknown>,
    check: () => void
  ) => Promise<unknown>
  dispatchProjectAlert?: DispatchProjectAlert
  inspectRepository?: InspectRepository
  executionSnapshots?: ExecutionSnapshotsPort
  agentUsage?: AgentUsagePort
  workspaces?: WorkspacesPort
  sessions?: SessionsPort
  executionLeases?: PluginExecutionLeaseRegistry
  ownerApprovals?: PluginOwnerApprovalBroker
  ownerApprovalsPort?: OwnerApprovalsPort
  subscribeToPullRequests?: SubscribeToPullRequests
  subscribeToRuns?: (listener: (id: string) => void) => () => void
  resolveSession?: (
    project: string,
    runId: string,
    sessionId: string
  ) => Promise<RunSessionTarget | null>
  pipelineHistory?: (projectId: string) => { runs: HistoryRun[]; degraded: boolean }
  currentRuns?: (projectId: string) => CurrentRun[]
  isPluginSystemEnabled: () => boolean
  getDisabledPlugins: () => string[]
  getPluginConsents: () => Record<string, string>
  setDevPluginPaths?: (paths: string[]) => void
  getDevPluginPaths: () => string[]
  getKeybindings?: () => KeybindingOverrides
  hostEntryPath?: string
  workerFactory?: PluginWorkerFactory
  maxActiveWorkers?: number
  idleReapMs?: number
  /** Returns false when no window exists (headless). */
  openPanelInRenderer?: (pluginKey: string, panelId: string) => boolean
  /** Defaults to the login-shell environment capture. */
  resolveLoginShellEnv?: () => Promise<NodeJS.ProcessEnv>
  linkHooks?: PluginLinkHostHooks
  notifyServicesChanged?: (pluginKey: string, services: unknown[]) => void
}
