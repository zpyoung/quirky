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
  sessionContinueChatParams,
  sessionContinueChatResult,
  type SessionContinueChatParams,
  type SessionContinueChatResult
} from '../../shared/plugins/session-continuation'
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
  type SessionAccess,
  type SessionAccessSupportResult,
  type SessionIsolation
} from '../../shared/plugins/session-access'
import type { SessionLimits } from '../../shared/plugins/session-limits'
import type { ChildSessionsPort, PluginChildTasks } from './plugin-child-task-owner'
import type { RequestScope } from './plugin-requests'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { approvedCatalog, type ProjectIdentities } from './plugin-project-scopes'
import { sessionWorkspace, type ProjectWorkspaces } from './plugin-session-workspaces'

export type ContinueRefusal = Extract<SessionContinueChatResult, { status: 'refused' }>

/** What a chat is held to for as long as it exists. */
export type SessionChatBounds = {
  limits?: SessionLimits
  isolation?: SessionIsolation
  access?: SessionAccess
}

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
    params: SessionLaunchParams & SessionChatBounds,
    custodyProjectKey: string
  ): Promise<SessionStartChatResult>
  /** Asks `admit` before anything new is sent, never for a message an earlier call sent. */
  continueChat(
    pluginKey: string,
    params: SessionContinueChatParams,
    admit: (launched: SessionLaunchParams) => Promise<ContinueRefusal | null>
  ): Promise<SessionContinueChatResult>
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
  | 'sessions.continueChat'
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
  childTasks?: Pick<PluginChildTasks, 'launchProblem' | 'continueProblem'>
}

type StartRefusal = Extract<SessionLaunchResult, { status: 'refused' }>

/** Checks the grant again; answers the project the workspace belongs to. */
async function authorizeStart(
  params: SessionLaunchParams,
  { plugin, catalog, check, authorizeSessionLaunch }: StartScope
): Promise<SessionLaunchParams> {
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
  if (
    resolved.workspaceId !== params.workspaceId ||
    !sessionWorkspace(plugin.pluginKey, resolved.workspaceId, granted)
  ) {
    throw new Error('scope_denied')
  }
  return resolved
}

/** Every way a plugin starts an agent: the grant, lease and child checks, before and after. */
async function startAuthorizedSession<
  Result extends { status: 'started'; sessionId: string } | { status: 'refused' }
>(
  params: SessionLaunchParams,
  result: z.ZodType<Result>,
  scope: StartScope,
  start: (resolved: SessionLaunchParams) => Promise<Result>
): Promise<Result> {
  const { plugin, port, leases, check, childTasks } = scope
  const refuse = (code: StartRefusal['code'], reason: string) =>
    result.parse({ status: 'refused', code, reason })
  const resolved = await authorizeStart(params, scope)
  const childProblem = await childTasks?.launchProblem(params)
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
    const confirmed = await authorizeStart(params, scope)
    if (
      confirmed.projectKey !== resolved.projectKey ||
      confirmed.hostId !== resolved.hostId ||
      (await childTasks?.launchProblem(params))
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

/** One more message in a chat, under the grant, lease and child checks its start had. */
async function continueAuthorizedChat(
  params: SessionContinueChatParams,
  scope: StartScope
): Promise<SessionContinueChatResult> {
  const { plugin, port, leases, check, childTasks } = scope
  const { projectKey, sessionId, operationId, leaseId } = params
  if (!hasSessionGrant(plugin, projectKey)) {
    throw new Error('scope_denied')
  }
  const admission: { launched: SessionLaunchParams | null } = { launched: null }
  const admit = async (launched: SessionLaunchParams): Promise<ContinueRefusal | null> => {
    await authorizeStart(launched, scope)
    const childProblem = await childTasks?.continueProblem(launched)
    if (childProblem) {
      return { status: 'refused', code: 'not_ready', reason: childProblem }
    }
    if (leaseId) {
      const lease = leases.authorizeWorkerStart(
        plugin.pluginKey,
        plugin.generation ?? '',
        projectKey,
        leaseId,
        launched.workspaceId,
        leases.isWorkerSession(plugin.pluginKey, leaseId, sessionId)
      )
      if (!lease.ok) {
        return { status: 'refused', code: 'lease_denied', reason: lease.reason }
      }
    }
    admission.launched = launched
    return null
  }
  const result = sessionContinueChatResult.parse(
    await port.continueChat(plugin.pluginKey, params, admit)
  )
  const { launched } = admission
  // Without an admission an earlier call sent it, and only its answer was asked for.
  if (result.status === 'refused' || !launched) {
    check()
    return result
  }
  try {
    await authorizeStart(launched, scope)
    if (await childTasks?.continueProblem(launched)) {
      throw new Error('scope_denied')
    }
  } catch (error) {
    await port.stop(plugin.pluginKey, { projectKey, sessionId, operationId })
    throw error
  }
  if (leaseId) {
    leases.untrackWorkerSession(sessionId)
    leases.trackWorkerSession(plugin.pluginKey, leaseId, sessionId)
  }
  return result
}

/** Any one of `contracts` will do. */
function requireContract(
  plugin: ValidDiscoveredPlugin,
  ...contracts: readonly (
    | 'sessions.chats'
    | 'sessions.limits'
    | 'sessions.isolated'
    | 'sessions.readOnly'
    | 'sessions.continue'
  )[]
): void {
  if (!contracts.some((contract) => plugin.manifest.requires?.[contract] === 1)) {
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
  childTasks?: StartScope['childTasks']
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
    childTasks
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
      const { limits, isolation, access } = params
      if (limits) {
        requireContract(plugin, 'sessions.limits')
      }
      if (isolation) {
        requireContract(plugin, 'sessions.isolated')
      }
      if (access) {
        requireContract(plugin, 'sessions.readOnly')
      }
      return startAuthorizedSession(params, sessionStartChatResult, startScope, (resolved) =>
        port.startChat(
          plugin.pluginKey,
          {
            ...resolved,
            ...(limits ? { limits } : {}),
            ...(isolation ? { isolation } : {}),
            ...(access ? { access } : {})
          },
          params.projectKey
        )
      )
    }
    case 'sessions.continueChat': {
      requireContract(plugin, 'sessions.chats')
      requireContract(plugin, 'sessions.continue')
      const params = sessionContinueChatParams.parse(input)
      if (params.costMicros !== undefined) {
        requireContract(plugin, 'sessions.limits')
      }
      return continueAuthorizedChat(params, startScope)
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
      requireContract(plugin, 'sessions.isolated', 'sessions.readOnly')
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
