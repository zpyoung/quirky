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
import type { z } from 'zod'
import {
  sessionReadChatParams,
  sessionReadChatResult,
  sessionStartChatParams,
  sessionStartChatResult,
  type SessionReadChatParams,
  type SessionReadChatResult,
  type SessionStartChatResult
} from '../../shared/plugins/session-chats'
import {
  sessionAccessSupportParams,
  sessionAccessSupportResult,
  type SessionAccessSupportResult,
  type SessionIsolation
} from '../../shared/plugins/session-access'
import type { SessionLimits } from '../../shared/plugins/session-limits'
import type { ChildSessionsPort } from './plugin-child-task-owner'
import type { RequestScope } from './plugin-requests'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { approvedCatalog, type ProjectIdentities } from './plugin-project-scopes'
import { sessionWorkspace, type ProjectWorkspaces } from './plugin-session-workspaces'

export type SessionsPort = {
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
    scope: ProjectWorkspaces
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
  startChat(
    pluginKey: string,
    params: SessionLaunchParams & { limits?: SessionLimits; isolation?: SessionIsolation },
    custodyProjectKey: string
  ): Promise<SessionStartChatResult>
  readChat(pluginKey: string, params: SessionReadChatParams): Promise<SessionReadChatResult>
  accessSupport(agent: string): Promise<SessionAccessSupportResult>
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
  | 'sessions.startChat'
  | 'sessions.readChat'
  | 'sessions.accessSupport'

export function hasSessionGrant(plugin: ValidDiscoveredPlugin, projectKey: string): boolean {
  return (
    plugin.manifest.requires?.sessions === 1 &&
    plugin.manifest.requires?.projects === 1 &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'sessions:manage') &&
    plugin.manifest.capabilities.some((cap) => cap.kind === 'projects:read') &&
    Boolean(plugin.projectScopes?.includes(projectKey))
  )
}

/** The workspaces of one granted project, never of the plugin's other grants. */
export async function projectWorkspaces(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void
): Promise<ProjectWorkspaces> {
  if (!hasSessionGrant(plugin, projectKey) || !catalog) {
    throw new Error('scope_denied')
  }
  const approved = approvedCatalog(await catalog(), [projectKey])
  check()
  return {
    worktreeIds: approved.worktrees.map((worktree) => worktree.id),
    folderIds: approved.folders.map((folder) => folder.id)
  }
}

async function directoryWorkspaces(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void
): Promise<ProjectWorkspaces> {
  if (plugin.manifest.requires?.['sessions.directory'] !== 1) {
    throw new Error('unsupported_contract')
  }
  return projectWorkspaces(plugin, projectKey, catalog, check)
}

type StartScope = {
  plugin: ValidDiscoveredPlugin
  catalog: (() => Promise<ProjectIdentities>) | undefined
  port: SessionsPort
  leases: PluginExecutionLeaseRegistry
  check: () => void
  authorizeSessionLaunch?: RequestScope['authorizeSessionLaunch']
  childLaunchProblem?: (params: SessionLaunchParams) => Promise<string | null>
}

type StartRefusal = Extract<SessionLaunchResult, { status: 'refused' }>

/** Every way a plugin starts an agent: the grant, lease and child checks, before and after. */
async function startAuthorizedSession<
  Result extends { status: 'started'; sessionId: string } | { status: 'refused' }
>(
  params: SessionLaunchParams,
  result: z.ZodType<Result>,
  scope: StartScope,
  start: (resolved: SessionLaunchParams) => Promise<Result>
): Promise<Result> {
  const { plugin, catalog, port, leases, check, authorizeSessionLaunch, childLaunchProblem } = scope
  const refuse = (code: StartRefusal['code'], reason: string) =>
    result.parse({ status: 'refused', code, reason })
  const authorize = async () => {
    check()
    const ordinary = await projectWorkspaces(plugin, params.projectKey, catalog, check)
    if (sessionWorkspace(plugin.pluginKey, params.workspaceId, ordinary)) {
      return params
    }
    if (!authorizeSessionLaunch) {
      throw new Error('scope_denied')
    }
    const resolved = await authorizeSessionLaunch(params)
    const granted = await projectWorkspaces(plugin, resolved.projectKey, catalog, check)
    if (!sessionWorkspace(plugin.pluginKey, resolved.workspaceId, granted)) {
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
    return refuse('scope_denied', childProblem)
  }
  if (params.leaseId) {
    const recorded = await port.recordedLaunch?.(plugin.pluginKey, resolved, params.projectKey)
    check()
    if (recorded === 'mismatch') {
      return refuse(
        'launch_failed',
        'This operation already started a session with different settings.'
      )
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
      return refuse(leaseCheck.code, leaseCheck.reason)
    }
  }
  const parsed = result.parse(await start(resolved))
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
      await port.stop(plugin.pluginKey, {
        projectKey: params.projectKey,
        sessionId: parsed.sessionId,
        operationId: params.operationId
      })
      await port.forgetLaunch?.(plugin.pluginKey, params.operationId, params.projectKey)
    }
    throw error
  }
  if (parsed.status === 'started' && params.leaseId) {
    leases.trackWorkerSession(plugin.pluginKey, params.leaseId, parsed.sessionId)
  }
  return parsed
}

function requireContract(
  plugin: ValidDiscoveredPlugin,
  contract: 'sessions.chats' | 'sessions.limits' | 'sessions.isolated'
): void {
  if (plugin.manifest.requires?.[contract] !== 1) {
    throw new Error('unsupported_contract')
  }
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
  childLaunchProblem?: (params: SessionLaunchParams) => Promise<string | null>
): Promise<unknown> {
  if (!port) {
    throw new Error('unsupported_contract')
  }
  const startScope: StartScope = {
    plugin,
    catalog,
    port,
    leases,
    check,
    authorizeSessionLaunch,
    childLaunchProblem
  }
  switch (method) {
    case 'sessions.launch': {
      const params = sessionLaunchParams.parse(input)
      return startAuthorizedSession(params, sessionLaunchResult, startScope, (resolved) =>
        authorizeSessionLaunch
          ? port.launch(plugin.pluginKey, resolved, params.projectKey)
          : port.launch(plugin.pluginKey, resolved)
      )
    }
    case 'sessions.startChat': {
      requireContract(plugin, 'sessions.chats')
      const params = sessionStartChatParams.parse(input)
      const { limits, isolation } = params
      if (limits) {
        requireContract(plugin, 'sessions.limits')
      }
      if (isolation) {
        requireContract(plugin, 'sessions.isolated')
      }
      return startAuthorizedSession(params, sessionStartChatResult, startScope, (resolved) =>
        port.startChat(
          plugin.pluginKey,
          { ...resolved, ...(limits ? { limits } : {}), ...(isolation ? { isolation } : {}) },
          params.projectKey
        )
      )
    }
    case 'sessions.readChat': {
      requireContract(plugin, 'sessions.chats')
      const params = sessionReadChatParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.readChat(plugin.pluginKey, params)
      check()
      return sessionReadChatResult.parse(res)
    }
    case 'sessions.accessSupport': {
      requireContract(plugin, 'sessions.isolated')
      const params = sessionAccessSupportParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.accessSupport(params.agent)
      check()
      return sessionAccessSupportResult.parse(res)
    }
    case 'sessions.stop': {
      const params = sessionStopParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.stop(plugin.pluginKey, params)
      check()
      leases.untrackWorkerSession(params.sessionId)
      return sessionStopResult.parse(res)
    }
    case 'sessions.inspect': {
      const params = sessionInspectParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.inspect(plugin.pluginKey, params)
      check()
      return sessionInspectResult.parse(res)
    }
    case 'sessions.setTitle': {
      const params = sessionSetTitleParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey)) {
        throw new Error('scope_denied')
      }
      const res = await port.setTitle(plugin.pluginKey, params)
      check()
      return sessionSetTitleResult.parse(res)
    }
    case 'sessions.agents': {
      const params = sessionAgentsParams.parse(input)
      const scope = await directoryWorkspaces(plugin, params.projectKey, catalog, check)
      if (params.workspaceId && !sessionWorkspace(plugin.pluginKey, params.workspaceId, scope)) {
        throw new Error('scope_denied')
      }
      const res = await port.agents(plugin.pluginKey, params, scope)
      check()
      return sessionAgentsResult.parse(res)
    }
    case 'sessions.list': {
      const params = sessionListParams.parse(input)
      const scope = await directoryWorkspaces(plugin, params.projectKey, catalog, check)
      const res = await port.list(plugin.pluginKey, params, scope)
      check()
      return sessionListResult.parse(res)
    }
    case 'sessions.send': {
      const params = sessionSendParams.parse(input)
      const scope = await directoryWorkspaces(plugin, params.projectKey, catalog, check)
      const res = await port.send(plugin.pluginKey, params, scope)
      check()
      return sessionSendResult.parse(res)
    }
  }
}
