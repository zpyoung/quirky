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
import {
  sessionContinueChatParams,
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
import type { ChildSessionsPort } from './plugin-child-task-owner'
import type { RequestScope } from './plugin-requests'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
import {
  continueAuthorizedChat,
  startAuthorizedSession,
  type StartScope
} from './plugin-session-authorized-starts'
import { directoryWorkspaces, hasSessionGrant } from './plugin-session-project-scope'
import { sessionWorkspace, type ProjectWorkspaces } from './plugin-session-workspaces'

export type ContinueRefusal = Extract<SessionContinueChatResult, { status: 'refused' }>

/** What a chat is held to for as long as it exists. */
export type SessionChatBounds = {
  limits?: SessionLimits
  isolation?: SessionIsolation
  access?: SessionAccess
}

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
  grants?: ProjectGrantsSource,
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
    grants,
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
      if (!hasSessionGrant(plugin, params.projectKey, grants)) {
        throw new Error('scope_denied')
      }
      const res = await port.readChat(plugin.pluginKey, params)
      check()
      return sessionReadChatResult.parse(res)
    }
    case 'sessions.accessSupport': {
      requireContract(plugin, 'sessions.isolated', 'sessions.readOnly')
      const params = sessionAccessSupportParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey, grants)) {
        throw new Error('scope_denied')
      }
      const res = await port.accessSupport(params.agent)
      check()
      return sessionAccessSupportResult.parse(res)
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
