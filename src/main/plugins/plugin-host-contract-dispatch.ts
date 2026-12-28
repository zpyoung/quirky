import {
  PluginApprovedRequirements,
  type ApprovedRequirementsMethod,
  type ApprovedRequirementsPort
} from './plugin-approved-requirements'
import {
  PluginWorkEvidence,
  type WorkEvidenceMethod,
  type WorkEvidencePort
} from './plugin-work-evidence'
import type { PluginAuditLog } from './plugin-audit-log'
import { type CaptureMethod, PluginCaptures } from './plugin-captures'
import { PluginChildTasks } from './plugin-child-task-owner'
import type { RequestScope } from './plugin-requests'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  dispatchScopedExecutionLease,
  type ExecutionLeaseMethod,
  type PluginExecutionLeaseRegistry
} from './plugin-execution-leases'
import { loopWorkCauseOf, type LoopWorkPort } from './plugin-loop-work'
import type { LoopHistoryPort } from './plugin-loop-history'
import {
  dispatchScopedOwnerApproval,
  type OwnerApprovalMethod,
  type OwnerApprovalsPort,
  type PluginOwnerApprovalBroker
} from './plugin-owner-approvals'
import {
  PluginFileReferences,
  type FileReferenceMethod,
  type FileReferencesPort
} from './plugin-file-references'
import type { LanguageServersPort } from '../language-navigation/language-lease'
import {
  PluginLanguageNavigation,
  type LanguageNavigationMethod
} from './plugin-language-navigation'
import { type ProjectActivityMethod, PluginProjectActivity } from './plugin-project-activity'
import type {
  ProjectGrantsSource,
  ProjectIdentities,
  ProjectWithdrawals
} from './plugin-project-scopes'
import type { PublishResourceViewCard } from './plugin-resource-views'
import {
  PluginReviewNotes,
  type ReviewNoteMethod,
  type ReviewNotesPort
} from './plugin-review-notes'
import {
  dispatchReviewedStart,
  type LoopStartsPort,
  type ReviewedStartMethod
} from './plugin-reviewed-starts'
import {
  dispatchScopedSessionOperation,
  type SessionOperationMethod,
  type SessionsPort
} from './plugin-sessions'
import {
  PluginSourceSnapshots,
  type SourceSnapshotMethod,
  type SourceSnapshotsPort
} from './plugin-source-snapshots'
import {
  dispatchScopedWorkspaceOperation,
  type WorkspaceOperationMethod,
  type WorkspacesPort
} from './plugin-workspaces'
import {
  PluginWorkspaceTabs,
  type WorkspaceTabsMethod,
  type WorkspaceTabsPort
} from './plugin-workspace-tabs'

function asWorkspaceMethod(method: string): WorkspaceOperationMethod | null {
  switch (method) {
    case 'workspaces.createWorktree':
    case 'workspaces.removeWorktree':
    case 'workspaces.createBareWorktree':
    case 'workspaces.discardPreview':
    case 'workspaces.discardWorktree':
    case 'workspaces.createFolder':
    case 'workspaces.deleteFolder':
    case 'workspaces.inspect':
    case 'workspaces.readFile':
    case 'workspaces.writeFile':
    case 'workspaces.copyFile':
      return method
    default:
      return null
  }
}

function asSessionMethod(method: string): SessionOperationMethod | null {
  switch (method) {
    case 'sessions.launch':
    case 'sessions.stop':
    case 'sessions.inspect':
    case 'sessions.setTitle':
    case 'sessions.agents':
    case 'sessions.cancelTurn':
    case 'sessions.list':
    case 'sessions.send':
    case 'sessions.startChat':
    case 'sessions.continueChat':
    case 'sessions.readChat':
    case 'sessions.readReply':
    case 'sessions.accessSupport':
      return method
    default:
      return null
  }
}

function asReviewedStartMethod(method: string): ReviewedStartMethod | null {
  switch (method) {
    case 'sessions.receipt':
    case 'sessions.draftLoop':
    case 'sessions.loopStart':
      return method
    default:
      return null
  }
}

type ChildTaskMethod = 'sessions.recordChild' | 'sessions.readChildren'

function asChildTaskMethod(method: string): ChildTaskMethod | null {
  return method === 'sessions.recordChild' || method === 'sessions.readChildren' ? method : null
}

function asLeaseMethod(method: string): ExecutionLeaseMethod | null {
  switch (method) {
    case 'executionLeases.acquire':
    case 'executionLeases.update':
    case 'executionLeases.release':
    case 'executionLeases.status':
      return method
    default:
      return null
  }
}

function asApprovalMethod(method: string): OwnerApprovalMethod | null {
  switch (method) {
    case 'ownerApprovals.submit':
    case 'ownerApprovals.withdraw':
    case 'ownerApprovals.changes':
    case 'ownerApprovals.acknowledge':
      return method
    default:
      return null
  }
}

function asSourceMethod(method: string): SourceSnapshotMethod | null {
  switch (method) {
    case 'sourceSnapshots.open':
    case 'sourceSnapshots.list':
    case 'sourceSnapshots.read':
    case 'sourceSnapshots.close':
      return method
    default:
      return null
  }
}

function asFileReferenceMethod(method: string): FileReferenceMethod | null {
  switch (method) {
    case 'fileReferences.pick':
    case 'fileReferences.inspect':
    case 'fileReferences.open':
    case 'fileReferences.cite':
    case 'fileReferences.openCited':
      return method
    default:
      return null
  }
}

function asLanguageMethod(method: string): LanguageNavigationMethod | null {
  switch (method) {
    case 'languageNavigation.open':
    case 'languageNavigation.query':
    case 'languageNavigation.update':
    case 'languageNavigation.cancel':
    case 'languageNavigation.close':
      return method
    default:
      return null
  }
}

function asCaptureMethod(method: string): CaptureMethod | null {
  switch (method) {
    case 'captures.read':
    case 'captures.confirm':
    case 'captures.open':
      return method
    default:
      return null
  }
}

function asProjectActivityMethod(method: string): ProjectActivityMethod | null {
  switch (method) {
    case 'projectActivity.sessions':
    case 'projectActivity.decisions':
    case 'projectActivity.open':
      return method
    default:
      return null
  }
}

function asReviewNoteMethod(method: string): ReviewNoteMethod | null {
  switch (method) {
    case 'reviewNotes.add':
    case 'reviewNotes.status':
      return method
    default:
      return null
  }
}

function asApprovedRequirementsMethod(method: string): ApprovedRequirementsMethod | null {
  switch (method) {
    case 'approvedRequirements.list':
    case 'approvedRequirements.read':
    case 'approvedRequirements.verdicts':
      return method
    default:
      return null
  }
}

function asWorkEvidenceMethod(method: string): WorkEvidenceMethod | null {
  switch (method) {
    case 'workEvidence.list':
    case 'workEvidence.read':
      return method
    default:
      return null
  }
}

function asWorkspaceTabsMethod(method: string): WorkspaceTabsMethod | null {
  switch (method) {
    case 'workspaceTabs.find':
    case 'workspaceTabs.open':
    case 'workspaceTabs.startTerminal':
      return method
    default:
      return null
  }
}

export type GenericHostPorts = {
  workspaces?: WorkspacesPort
  sessions?: SessionsPort
  loopStarts?: LoopStartsPort
  loopWork?: LoopWorkPort
  executionLeases?: PluginExecutionLeaseRegistry
  ownerApprovals?: PluginOwnerApprovalBroker
  ownerApprovalsPort?: OwnerApprovalsPort
  loopHistory?: LoopHistoryPort
  sourceSnapshots?: SourceSnapshotsPort
  fileReferences?: FileReferencesPort
  languageServers?: LanguageServersPort
  captures?: PluginCaptures
  projectActivity?: PluginProjectActivity
  reviewNotes?: ReviewNotesPort
  approvedRequirements?: ApprovedRequirementsPort
  workEvidence?: WorkEvidencePort
  workspaceTabs?: WorkspaceTabsPort
  projectGrants?: ProjectGrantsSource
  projectWithdrawals?: () => ProjectWithdrawals
  audit?: Pick<PluginAuditLog, 'record'>
  publishResourceViewCard?: PublishResourceViewCard
}

export type GenericHostContractDeps = {
  catalog?: () => Promise<ProjectIdentities>
  workspaces?: WorkspacesPort
  sessions?: SessionsPort
  loopStarts?: LoopStartsPort
  projectGrants?: ProjectGrantsSource
  leases: PluginExecutionLeaseRegistry
  approvals: PluginOwnerApprovalBroker
  ownerApprovalsPort?: OwnerApprovalsPort
  authorizeSessionLaunch?: RequestScope['authorizeSessionLaunch']
  loopWork?: LoopWorkPort
  /** Of the command that makes the call. */
  scope?: RequestScope
  /** Whether any plugin that is on keeps child work, which a lease must then respect. */
  hasChildWork: () => boolean
  callStore: (method: string, input: unknown) => Promise<unknown>
} & WorkspaceSourceOwners

export type WorkspaceSourceOwners = {
  sources: PluginSourceSnapshots
  files: PluginFileReferences
  languages: PluginLanguageNavigation
  captures: PluginCaptures
  activity: PluginProjectActivity
  notes: PluginReviewNotes
  requirements: PluginApprovedRequirements
  evidence: PluginWorkEvidence
  tabs: PluginWorkspaceTabs
}

export const workspaceSourceOwners = (
  catalog: GenericHostContractDeps['catalog'],
  ports?: GenericHostPorts
): WorkspaceSourceOwners => ({
  sources: new PluginSourceSnapshots(catalog, ports),
  files: new PluginFileReferences(catalog, ports),
  languages: new PluginLanguageNavigation(catalog, ports),
  captures: ports?.captures ?? new PluginCaptures(),
  activity: ports?.projectActivity ?? new PluginProjectActivity(),
  notes: new PluginReviewNotes(catalog, ports),
  requirements: new PluginApprovedRequirements(catalog, ports),
  evidence: new PluginWorkEvidence(catalog, ports),
  tabs: new PluginWorkspaceTabs(catalog, ports)
})

/** These act on this Mac's screen, so only the person at it may ask for them. */
export const DESKTOP_HOST_METHODS: ReadonlySet<string> = new Set([
  'fileReferences.pick',
  'fileReferences.open',
  'fileReferences.openCited',
  'captures.read',
  'captures.confirm',
  'captures.open',
  'projectActivity.open',
  'sessions.draftLoop',
  'workspaceTabs.open',
  'workspaceTabs.startTerminal'
])

/** Only for someone who asked in the app, there or on a paired device, never for a job or another plugin. */
export const PERSON_HOST_METHODS: ReadonlySet<string> = new Set([
  'reviewNotes.add',
  'workspaceTabs.find'
])

export function isGenericHostContractMethod(method: string): boolean {
  return (
    asWorkspaceMethod(method) !== null ||
    asSessionMethod(method) !== null ||
    asReviewedStartMethod(method) !== null ||
    asChildTaskMethod(method) !== null ||
    asLeaseMethod(method) !== null ||
    asApprovalMethod(method) !== null ||
    asSourceMethod(method) !== null ||
    asFileReferenceMethod(method) !== null ||
    asCaptureMethod(method) !== null ||
    asProjectActivityMethod(method) !== null ||
    asLanguageMethod(method) !== null ||
    asReviewNoteMethod(method) !== null ||
    asApprovedRequirementsMethod(method) !== null ||
    asWorkEvidenceMethod(method) !== null ||
    asWorkspaceTabsMethod(method) !== null
  )
}

/** Dispatches the host contracts any approved API 2 plugin may use, whatever its purpose. */
export function dispatchGenericHostContractMethod(
  plugin: ValidDiscoveredPlugin,
  method: string,
  input: unknown,
  deps: GenericHostContractDeps,
  check: () => void
): Promise<unknown> | unknown {
  const wsMethod = asWorkspaceMethod(method)
  if (wsMethod) {
    return dispatchScopedWorkspaceOperation(
      plugin,
      wsMethod,
      input,
      deps.catalog,
      deps.workspaces,
      check
    )
  }
  const childTasks = new PluginChildTasks(plugin, {
    call: deps.callStore,
    sessions: deps.sessions?.children,
    leases: deps.leases,
    catalog: deps.catalog,
    grants: deps.projectGrants,
    check
  })
  const childMethod = asChildTaskMethod(method)
  if (childMethod) {
    return childMethod === 'sessions.recordChild'
      ? childTasks.record(input)
      : childTasks.read(input)
  }
  const sessMethod = asSessionMethod(method)
  if (sessMethod) {
    return dispatchScopedSessionOperation(
      plugin,
      sessMethod,
      input,
      deps.catalog,
      deps.sessions,
      deps.leases,
      check,
      deps.authorizeSessionLaunch,
      deps.projectGrants,
      childTasks,
      { host: deps.loopWork?.() ?? null, cause: loopWorkCauseOf(deps.scope) }
    )
  }
  const startMethod = asReviewedStartMethod(method)
  if (startMethod) {
    return dispatchReviewedStart(plugin, startMethod, input, deps, check)
  }
  const leaseMethod = asLeaseMethod(method)
  if (leaseMethod) {
    const change = () => dispatchScopedExecutionLease(plugin, leaseMethod, input, deps.leases)
    return deps.hasChildWork()
      ? childTasks.leaseRefusal(leaseMethod, input).then((refusal) => refusal ?? change())
      : change()
  }
  const approvalMethod = asApprovalMethod(method)
  if (approvalMethod) {
    return dispatchScopedOwnerApproval(
      plugin,
      approvalMethod,
      input,
      deps.approvals,
      deps.ownerApprovalsPort,
      check
    )
  }
  const sourceMethod = asSourceMethod(method)
  if (sourceMethod) {
    return deps.sources.dispatch(plugin, sourceMethod, input, check)
  }
  const fileMethod = asFileReferenceMethod(method)
  if (fileMethod) {
    return deps.files.dispatch(plugin, fileMethod, input, check)
  }
  const captureMethod = asCaptureMethod(method)
  if (captureMethod) {
    return deps.captures.dispatch(plugin, captureMethod, input, check)
  }
  const activityMethod = asProjectActivityMethod(method)
  if (activityMethod) {
    return deps.activity.dispatch(plugin, activityMethod, input, check)
  }
  const languageMethod = asLanguageMethod(method)
  if (languageMethod) {
    return deps.languages.dispatch(plugin, languageMethod, input, check)
  }
  const noteMethod = asReviewNoteMethod(method)
  if (noteMethod) {
    return deps.notes.dispatch(plugin, noteMethod, input, check)
  }
  const requirementsMethod = asApprovedRequirementsMethod(method)
  if (requirementsMethod) {
    return deps.requirements.dispatch(plugin, requirementsMethod, input, check)
  }
  const evidenceMethod = asWorkEvidenceMethod(method)
  if (evidenceMethod) {
    return deps.evidence.dispatch(plugin, evidenceMethod, input, check)
  }
  const tabsMethod = asWorkspaceTabsMethod(method)
  if (tabsMethod) {
    return deps.tabs.dispatch(plugin, tabsMethod, input, check)
  }
  throw new Error('unsupported_contract')
}
