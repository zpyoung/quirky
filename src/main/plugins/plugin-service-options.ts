import type { PluginApprovalSettings } from '../../shared/plugins/plugin-approval'
import type { PluginCaller } from '../../shared/plugins/plugin-host-protocol'
import type { RequestScope } from './plugin-requests'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { AgentUsagePort } from './plugin-agent-usage'
import type { CheckRunsPort } from './plugin-check-reconciler'
import type { LoopHistoryPort } from './plugin-loop-history'
import type { LoopWorkPort } from './plugin-loop-work'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import type { PluginCaptures } from './plugin-captures'
import type { PluginProjectActivity } from './plugin-project-activity'
import type { ExecutionSnapshotsPort } from './plugin-execution-snapshots'
import type { FileReferencesPort } from './plugin-file-references'
import type { OwnerApprovalsPort, PluginOwnerApprovalBroker } from './plugin-owner-approvals'
import type { ApprovedRequirementsPort } from './plugin-approved-requirements'
import type { WorkEvidencePort } from './plugin-work-evidence'
import type { ReviewNotesPort } from './plugin-review-notes'
import type { LoopStartsPort } from './plugin-reviewed-starts'
import type { SessionsPort } from './plugin-sessions'
import type { LanguageServersPort } from '../language-navigation/language-lease'
import type { TraceCollectionGate } from '../trajectory-capture/trace-collection-gate'
import type { SourceSnapshotsPort } from './plugin-source-snapshots'
import type { WorkspacesPort } from './plugin-workspaces'
import type { WorkspaceTabsPort } from './plugin-workspace-tabs'
import type { DispatchProjectAlert } from './plugin-project-alerts'
import type { InspectRepository } from './plugin-repository-reviews'
import type { SubscribeToPullRequests } from './plugin-pull-requests'
import type {
  ProjectGrantsSource,
  ProjectIdentities,
  ProjectWithdrawals
} from './plugin-project-scopes'
import type { PublishResourceViewCard } from './plugin-resource-views'
import type { WorkflowPorts } from './plugin-workflows'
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
  projectGrants?: ProjectGrantsSource
  projectWithdrawals?: () => ProjectWithdrawals
  /** Whether future projects and folder workspaces are automatically granted to this plugin. */
  autoGrantFuture?: (pluginKey: string) => boolean
  /** Grants this host's environment fixes; the owner cannot edit them in the app. */
  environmentProjectGrants?: Record<string, string[]>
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
  sourceSnapshots?: SourceSnapshotsPort
  fileReferences?: FileReferencesPort
  languageServers?: LanguageServersPort
  chatTraces?: TraceCollectionGate
  captures?: PluginCaptures
  projectActivity?: PluginProjectActivity
  reviewNotes?: ReviewNotesPort
  approvedRequirements?: ApprovedRequirementsPort
  workEvidence?: WorkEvidencePort
  workspaceTabs?: WorkspaceTabsPort
  agentUsage?: AgentUsagePort
  checkRuns?: CheckRunsPort
  loopHistory?: LoopHistoryPort
  workspaces?: WorkspacesPort
  sessions?: SessionsPort
  loopStarts?: LoopStartsPort
  /** Charges a loop for what plugins start for it. */
  loopWork?: LoopWorkPort
  publishResourceViewCard?: PublishResourceViewCard
  executionLeases?: PluginExecutionLeaseRegistry
  ownerApprovals?: PluginOwnerApprovalBroker
  ownerApprovalsPort?: OwnerApprovalsPort
  subscribeToPullRequests?: SubscribeToPullRequests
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
  /** Where decisions on plugin agents and chat views are kept; without it nothing can be approved. */
  approvalStore?: {
    read: () => PluginApprovalSettings
    write: (approvals: PluginApprovalSettings) => void
  }
  linkHooks?: PluginLinkHostHooks
  notifyServicesChanged?: (pluginKey: string, services: unknown[]) => void
}
