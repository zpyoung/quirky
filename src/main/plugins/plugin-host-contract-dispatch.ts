import { PluginChildTasks } from './plugin-child-task-owner'
import type { RequestScope } from './plugin-requests'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  dispatchScopedExecutionLease,
  type ExecutionLeaseMethod,
  type PluginExecutionLeaseRegistry
} from './plugin-execution-leases'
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
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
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

function asWorkspaceMethod(method: string): WorkspaceOperationMethod | null {
  switch (method) {
    case 'workspaces.createWorktree':
    case 'workspaces.removeWorktree':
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
    case 'sessions.list':
    case 'sessions.send':
    case 'sessions.startChat':
    case 'sessions.readChat':
    case 'sessions.accessSupport':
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

export type GenericHostPorts = {
  workspaces?: WorkspacesPort
  sessions?: SessionsPort
  executionLeases?: PluginExecutionLeaseRegistry
  ownerApprovals?: PluginOwnerApprovalBroker
  ownerApprovalsPort?: OwnerApprovalsPort
  sourceSnapshots?: SourceSnapshotsPort
  fileReferences?: FileReferencesPort
  languageServers?: LanguageServersPort
  projectGrants?: ProjectGrantsSource
}

export type GenericHostContractDeps = {
  catalog?: () => Promise<ProjectIdentities>
  workspaces?: WorkspacesPort
  sessions?: SessionsPort
  leases: PluginExecutionLeaseRegistry
  approvals: PluginOwnerApprovalBroker
  ownerApprovalsPort?: OwnerApprovalsPort
  authorizeSessionLaunch?: RequestScope['authorizeSessionLaunch']
  /** Whether any plugin that is on keeps child work, which a lease must then respect. */
  hasChildWork: () => boolean
  callStore: (method: string, input: unknown) => Promise<unknown>
} & WorkspaceSourceOwners

export type WorkspaceSourceOwners = {
  sources: PluginSourceSnapshots
  files: PluginFileReferences
  languages: PluginLanguageNavigation
}

export const workspaceSourceOwners = (
  catalog: GenericHostContractDeps['catalog'],
  ports?: GenericHostPorts
): WorkspaceSourceOwners => ({
  sources: new PluginSourceSnapshots(catalog, ports),
  files: new PluginFileReferences(catalog, ports),
  languages: new PluginLanguageNavigation(catalog, ports)
})

/** These act on this Mac's screen, so only the person at it may ask for them. */
export const DESKTOP_HOST_METHODS: ReadonlySet<string> = new Set([
  'fileReferences.pick',
  'fileReferences.open'
])

export function isGenericHostContractMethod(method: string): boolean {
  return (
    asWorkspaceMethod(method) !== null ||
    asSessionMethod(method) !== null ||
    asChildTaskMethod(method) !== null ||
    asLeaseMethod(method) !== null ||
    asApprovalMethod(method) !== null ||
    asSourceMethod(method) !== null ||
    asFileReferenceMethod(method) !== null ||
    asLanguageMethod(method) !== null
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
      (params) => childTasks.launchProblem(params)
    )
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
  const languageMethod = asLanguageMethod(method)
  if (languageMethod) {
    return deps.languages.dispatch(plugin, languageMethod, input, check)
  }
  throw new Error('unsupported_contract')
}
