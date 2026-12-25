import type {
  SessionAgentsParams,
  SessionAgentsResult,
  SessionListParams,
  SessionListResult,
  SessionSendParams,
  SessionSendResult,
  SessionInspectParams,
  SessionInspectResult,
  SessionLaunchParams,
  SessionLaunchResult,
  SessionReceiptResult,
  SessionSetTitleParams,
  SessionSetTitleResult,
  SessionStopParams,
  SessionStopResult
} from '../../shared/plugins/session-operations'
import {
  sessionAgentsParams,
  sessionAgentsResult,
  sessionListParams,
  sessionListResult,
  sessionSendParams,
  sessionSendResult,
  sessionInspectParams,
  sessionInspectResult,
  sessionLaunchParams,
  sessionLaunchResult,
  sessionSetTitleParams,
  sessionSetTitleResult,
  sessionStopParams,
  sessionStopResult
} from '../../shared/plugins/session-operations'
import type { ChildSessionsPort } from './plugin-child-task-owner'
import type { RequestScope } from './plugin-requests'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import {
  approvedCatalog,
  holdsProjectGrant,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'
import { sessionWorkspace, type ProjectWorkspaces } from './plugin-session-workspaces'

export type PluginOperation = { pluginKey: string; projectKey: string; operationId: string }

/** What became of a launch, for a plugin that never got its reply. */
export type SessionReceipts = {
  /** The operation reads `pending` until `work` settles. */
  track<T>(operation: PluginOperation, work: () => Promise<T>): Promise<T>
  recordStop(operation: PluginOperation): Promise<void>
  read(operation: PluginOperation): Promise<SessionReceiptResult>
}

export type SessionsPort = {
  receipts?: SessionReceipts
  launch(
    pluginKey: string,
    params: SessionLaunchParams,
    custodyProjectKey?: string
  ): Promise<SessionLaunchResult>
  /** Whether this operation already recorded a session, or recorded different settings. */
  recordedLaunch?(
    pluginKey: string,
    params: SessionLaunchParams,
    custodyProjectKey: string
  ): Promise<'none' | 'session' | 'mismatch'>
  /** Drops the record of a launch the host closed again, so a retry starts a new session. */
  forgetLaunch?(pluginKey: string, operationId: string, custodyProjectKey: string): Promise<void>
  stop(pluginKey: string, params: SessionStopParams): Promise<SessionStopResult>
  inspect(pluginKey: string, params: SessionInspectParams): Promise<SessionInspectResult>
  setTitle(pluginKey: string, params: SessionSetTitleParams): Promise<SessionSetTitleResult>
  agents(
    pluginKey: string,
    params: SessionAgentsParams,
    scope: ProjectWorkspaces,
    withStarts: boolean
  ): Promise<SessionAgentsResult>
  list(
    pluginKey: string,
    params: SessionListParams,
    scope: ProjectWorkspaces
  ): Promise<SessionListResult>
  send(
    pluginKey: string,
    params: SessionSendParams,
    scope: ProjectWorkspaces
  ): Promise<SessionSendResult>
  children?: ChildSessionsPort
}

export type SessionOperationMethod =
  | 'sessions.launch'
  | 'sessions.stop'
  | 'sessions.inspect'
  | 'sessions.setTitle'
  | 'sessions.agents'
  | 'sessions.list'
  | 'sessions.send'

export function hasSessionGrant(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  grants: ProjectGrantsSource | undefined
): boolean {
  return (
    plugin.manifest.requires?.sessions === 1 &&
    plugin.manifest.requires?.projects === 1 &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'sessions:manage') &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'projects:read') &&
    holdsProjectGrant(plugin, projectKey, grants)
  )
}

/** The workspaces of one granted project, never of the plugin's other grants. */
export async function projectWorkspaces(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void,
  grants: ProjectGrantsSource | undefined
): Promise<ProjectWorkspaces> {
  if (!hasSessionGrant(plugin, projectKey, grants) || !catalog) {
    throw new Error('scope_denied')
  }
  const approved = approvedCatalog(await catalog(), [projectKey])
  check()
  // The owner can withdraw the project while the catalog is read.
  if (!hasSessionGrant(plugin, projectKey, grants)) {
    throw new Error('scope_denied')
  }
  return {
    worktreeIds: approved.worktrees.map((worktree) => worktree.id),
    folderIds: approved.folders.map((folder) => folder.id)
  }
}

async function directoryWorkspaces(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void,
  grants: ProjectGrantsSource | undefined
): Promise<ProjectWorkspaces> {
  if (plugin.manifest.requires?.['sessions.directory'] !== 1) {
    throw new Error('unsupported_contract')
  }
  return projectWorkspaces(plugin, projectKey, catalog, check, grants)
}

type LaunchScope = {
  catalog: (() => Promise<ProjectIdentities>) | undefined
  port: SessionsPort
  leases: PluginExecutionLeaseRegistry
  check: () => void
  authorizeSessionLaunch: RequestScope['authorizeSessionLaunch']
  grants: ProjectGrantsSource | undefined
  /** Why a child attempt may not start, or null. */
  childLaunchProblem: ((params: SessionLaunchParams) => Promise<string | null>) | undefined
}

/** Launches one session, and stops it again when the plugin lost access while it started. */
async function launchInScope(
  plugin: ValidDiscoveredPlugin,
  params: SessionLaunchParams,
  { catalog, port, leases, check, authorizeSessionLaunch, grants, childLaunchProblem }: LaunchScope
): Promise<SessionLaunchResult> {
  const authorize = async () => {
    check()
    const ordinary = await projectWorkspaces(plugin, params.projectKey, catalog, check, grants)
    if (sessionWorkspace(plugin.pluginKey, params.workspaceId, ordinary)) {
      return params
    }
    if (!authorizeSessionLaunch) {
      throw new Error('scope_denied')
    }
    const resolved = await authorizeSessionLaunch(params)
    const scope = await projectWorkspaces(plugin, resolved.projectKey, catalog, check, grants)
    if (!sessionWorkspace(plugin.pluginKey, resolved.workspaceId, scope)) {
      throw new Error('scope_denied')
    }
    return resolved
  }
  const resolved = await authorize()
  if (resolved.workspaceId !== params.workspaceId) {
    throw new Error('scope_denied')
  }
  const childProblem = await childLaunchProblem?.(params)
  if (childProblem) {
    return sessionLaunchResult.parse({
      status: 'refused',
      code: 'scope_denied',
      reason: childProblem
    })
  }
  if (params.leaseId) {
    const recorded = await port.recordedLaunch?.(plugin.pluginKey, resolved, params.projectKey)
    check()
    if (recorded === 'mismatch') {
      return sessionLaunchResult.parse({
        status: 'refused',
        code: 'launch_failed',
        reason: 'This operation already started a session with different settings.'
      })
    }
    const leaseCheck = leases.authorizeWorkerStart(
      plugin.pluginKey,
      plugin.generation ?? '',
      params.projectKey,
      params.leaseId,
      params.workspaceId,
      recorded === 'session'
    )
    if (!leaseCheck.ok) {
      return sessionLaunchResult.parse({
        status: 'refused',
        code: leaseCheck.code,
        reason: leaseCheck.reason
      })
    }
  }
  const res = authorizeSessionLaunch
    ? await port.launch(plugin.pluginKey, resolved, params.projectKey)
    : await port.launch(plugin.pluginKey, resolved)
  const parsed = sessionLaunchResult.parse(res)
  try {
    const confirmed = await authorize()
    if (
      confirmed.projectKey !== resolved.projectKey ||
      confirmed.hostId !== resolved.hostId ||
      (await childLaunchProblem?.(params))
    ) {
      throw new Error('scope_denied')
    }
  } catch (error) {
    if (parsed.status === 'started') {
      const stop = await port.stop(plugin.pluginKey, {
        projectKey: params.projectKey,
        sessionId: parsed.sessionId,
        operationId: params.operationId
      })
      if (stop.status === 'stopped') {
        // First, so the launch never reads as one that didn't happen.
        await port.receipts?.recordStop({
          pluginKey: plugin.pluginKey,
          projectKey: params.projectKey,
          operationId: params.operationId
        })
      }
      await port.forgetLaunch?.(plugin.pluginKey, params.operationId, params.projectKey)
    }
    throw error
  }
  if (parsed.status === 'started' && params.leaseId) {
    leases.trackWorkerSession(plugin.pluginKey, params.leaseId, parsed.sessionId)
  }
  return parsed
}

/** Dispatches a project-scoped sessions@1 operation with lease boundary and worker-cap checks. */
export async function dispatchScopedSessionOperation(
  plugin: ValidDiscoveredPlugin,
  method: SessionOperationMethod,
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: SessionsPort | undefined,
  leases: PluginExecutionLeaseRegistry,
  check: () => void,
  authorizeSessionLaunch?: RequestScope['authorizeSessionLaunch'],
  grants?: ProjectGrantsSource,
  childLaunchProblem?: LaunchScope['childLaunchProblem']
): Promise<unknown> {
  if (!port) {
    throw new Error('unsupported_contract')
  }
  switch (method) {
    case 'sessions.launch': {
      const params = sessionLaunchParams.parse(input)
      const { projectKey, operationId } = params
      const launch = () =>
        launchInScope(plugin, params, {
          catalog,
          port,
          leases,
          check,
          authorizeSessionLaunch,
          grants,
          childLaunchProblem
        })
      return port.receipts
        ? port.receipts.track({ pluginKey: plugin.pluginKey, projectKey, operationId }, launch)
        : launch()
    }
    case 'sessions.stop': {
      const params = sessionStopParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey, grants)) {
        throw new Error('scope_denied')
      }
      const res = await port.stop(plugin.pluginKey, params)
      check()
      leases.untrackWorkerSession(params.sessionId)
      return sessionStopResult.parse(res)
    }
    case 'sessions.inspect': {
      const params = sessionInspectParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey, grants)) {
        throw new Error('scope_denied')
      }
      const res = await port.inspect(plugin.pluginKey, params)
      check()
      return sessionInspectResult.parse(res)
    }
    case 'sessions.setTitle': {
      const params = sessionSetTitleParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey, grants)) {
        throw new Error('scope_denied')
      }
      const res = await port.setTitle(plugin.pluginKey, params)
      check()
      return sessionSetTitleResult.parse(res)
    }
    case 'sessions.agents': {
      const params = sessionAgentsParams.parse(input)
      const scope = await directoryWorkspaces(plugin, params.projectKey, catalog, check, grants)
      if (params.workspaceId && !sessionWorkspace(plugin.pluginKey, params.workspaceId, scope)) {
        throw new Error('scope_denied')
      }
      const withStarts = plugin.manifest.requires?.['sessions.reviewedStart'] === 1
      const res = await port.agents(plugin.pluginKey, params, scope, withStarts)
      check()
      return sessionAgentsResult.parse(res)
    }
    case 'sessions.list': {
      const params = sessionListParams.parse(input)
      const scope = await directoryWorkspaces(plugin, params.projectKey, catalog, check, grants)
      const res = await port.list(plugin.pluginKey, params, scope)
      check()
      return sessionListResult.parse(res)
    }
    case 'sessions.send': {
      const params = sessionSendParams.parse(input)
      const scope = await directoryWorkspaces(plugin, params.projectKey, catalog, check, grants)
      const res = await port.send(plugin.pluginKey, params, scope)
      check()
      return sessionSendResult.parse(res)
    }
  }
}
