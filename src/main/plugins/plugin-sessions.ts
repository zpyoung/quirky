import type {
  SessionAgentsParams,
  SessionAgentsResult,
  SessionCancelTurnParams,
  SessionCancelTurnResult,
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
  sessionCancelTurnParams,
  sessionCancelTurnResult,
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
  sessionReadReplyParams,
  sessionReadReplyResult,
  sessionStartChatParams,
  sessionStartChatResult,
  type SessionReadChatParams,
  type SessionReadChatResult,
  type SessionReadReplyResult,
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
import {
  directoryWorkspaces,
  hasSessionGrant,
  requireSessionGrant
} from './plugin-session-project-scope'
import { sessionWorkspace, type ProjectWorkspaces } from './plugin-session-workspaces'

export type ContinueRefusal = Extract<SessionContinueChatResult, { status: 'refused' }>

/** What a chat is held to for as long as it exists. */
export type SessionChatBounds = {
  limits?: SessionLimits
  isolation?: SessionIsolation
  access?: SessionAccess
}

/** `isRepeat` when an earlier call had already started the chat. */
export type ChatStart = { result: SessionStartChatResult; isRepeat: boolean }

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
  ): Promise<ChatStart>
  /** Cancels a turn without stopping the session. Absent on hosts without turn control. */
  cancelTurn?(pluginKey: string, params: SessionCancelTurnParams): Promise<SessionCancelTurnResult>
  /** Asks `admit` before anything new is sent, never for a message an earlier call sent. */
  continueChat(
    pluginKey: string,
    params: SessionContinueChatParams,
    admit: (launched: SessionLaunchParams) => Promise<ContinueRefusal | null>
  ): Promise<SessionContinueChatResult>
  readChat(pluginKey: string, params: SessionReadChatParams): Promise<SessionReadChatResult>
  readReply(pluginKey: string, params: SessionReadChatParams): Promise<SessionReadReplyResult>
  accessSupport(agent: string): Promise<SessionAccessSupportResult>
  children?: ChildSessionsPort
}

export type SessionOperationMethod =
  | 'sessions.launch'
  | 'sessions.stop'
  | 'sessions.inspect'
  | 'sessions.setTitle'
  | 'sessions.agents'
  | 'sessions.cancelTurn'
  | 'sessions.list'
  | 'sessions.send'
  | 'sessions.startChat'
  | 'sessions.continueChat'
  | 'sessions.readChat'
  | 'sessions.readReply'
  | 'sessions.accessSupport'

// The chat contracts need no entry of their own, so a plugin that can do without them still loads
// on an older Quirky.
function requireSessions(plugin: ValidDiscoveredPlugin): void {
  if (plugin.manifest.requires?.sessions !== 1) {
    throw new Error('unsupported_contract')
  }
}

const launchStarts = {
  result: sessionLaunchResult,
  reusedCode: 'launch_failed',
  comparesEveryRepeat: false,
  isRememberedOnceStopped: false
}

// A repeat of a chat's start answers the stopped chat, so what it cost can still be read.
const chatStarts = {
  result: sessionStartChatResult,
  reusedCode: 'operation_reused',
  comparesEveryRepeat: true,
  isRememberedOnceStopped: true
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
  childTasks?: StartScope['childTasks'],
  loopWork?: StartScope['loopWork']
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
    childTasks,
    loopWork
  }
  switch (method) {
    case 'sessions.launch': {
      const params = sessionLaunchParams.parse(input)
      return startAuthorizedSession(params, launchStarts, startScope, async (resolved) => ({
        result: await (authorizeSessionLaunch
          ? port.launch(plugin.pluginKey, resolved, params.projectKey)
          : port.launch(plugin.pluginKey, resolved))
      }))
    }
    case 'sessions.startChat': {
      requireSessions(plugin)
      const params = sessionStartChatParams.parse(input)
      const { limits, isolation, access } = params
      return startAuthorizedSession(params, chatStarts, startScope, (resolved) =>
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
      requireSessions(plugin)
      return continueAuthorizedChat(sessionContinueChatParams.parse(input), startScope)
    }
    case 'sessions.readChat': {
      requireSessions(plugin)
      const params = sessionReadChatParams.parse(input)
      requireSessionGrant(plugin, params.projectKey, check, grants)
      const res = await port.readChat(plugin.pluginKey, params)
      requireSessionGrant(plugin, params.projectKey, check, grants)
      return sessionReadChatResult.parse(res)
    }
    case 'sessions.readReply': {
      requireSessions(plugin)
      const params = sessionReadReplyParams.parse(input)
      requireSessionGrant(plugin, params.projectKey, check, grants)
      const res = await port.readReply(plugin.pluginKey, params)
      requireSessionGrant(plugin, params.projectKey, check, grants)
      return sessionReadReplyResult.parse(res)
    }
    case 'sessions.accessSupport': {
      requireSessions(plugin)
      const params = sessionAccessSupportParams.parse(input)
      requireSessionGrant(plugin, params.projectKey, check, grants)
      const res = await port.accessSupport(params.agent)
      requireSessionGrant(plugin, params.projectKey, check, grants)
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
    case 'sessions.cancelTurn': {
      requireSessions(plugin)
      const params = sessionCancelTurnParams.parse(input)
      if (!hasSessionGrant(plugin, params.projectKey, grants)) {
        return sessionCancelTurnResult.parse({
          status: 'refused',
          code: 'scope_denied',
          reason: 'This plugin is not granted this project.'
        })
      }
      if (!port.cancelTurn) {
        throw new Error('unsupported_contract')
      }
      const res = await port.cancelTurn(plugin.pluginKey, params)
      check()
      return sessionCancelTurnResult.parse(res)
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
