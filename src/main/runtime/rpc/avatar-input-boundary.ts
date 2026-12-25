/**
 * The avatar's RPC boundary. The avatar's authority lives only inside the main process, so no
 * request that reaches the dispatcher may speak as the avatar, and only the user (desktop UI or a
 * paired phone) may add input to or control the avatar's chat. The host's own wake and clear are
 * in-process calls that never come through here.
 */
import {
  hasGatedSessions,
  isGatedHomeWorkspace,
  isGatedSession
} from '../../avatar/avatar-session-identity'
import type { RpcRequest } from './core'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'
import { recordField } from './public-call-resolvers'
import { resolveRpcCallerIdentity } from './rpc-caller-identity'
import { hasUserTransportProvenance } from './user-transport-provenance'

/** `agentSession.*` methods anyone allowed on the surface may aim at the avatar's session. */
const AVATAR_SESSION_READ_METHODS: ReadonlySet<string> = new Set([
  'agentSession.history',
  'agentSession.item',
  'agentSession.conversationOutline',
  'agentSession.turnBehavior',
  'agentSession.turnDiff',
  'agentSession.turnSource',
  'agentSession.options',
  'agentSession.commands',
  'agentSession.currentRequests',
  'agentSession.handoffStatus',
  'agentSession.modelCatalog',
  'agentSession.readVisual',
  'agentSession.readSkillFile'
])

function isAvatarSessionRead(method: string): boolean {
  return method.startsWith('agentSession.subscribe') || AVATAR_SESSION_READ_METHODS.has(method)
}

function isAvatar(value: unknown): boolean {
  return typeof value === 'string' && isGatedSession(value)
}

/** Whether a request names one of the avatar's sessions as its caller, by session claim or caller hint. */
function claimsSession(request: RpcRequest): boolean {
  return (
    isAvatar(recordField(request.orchestrationCompatibilityEvidence, 'agentSessionId')) ||
    isAvatar(recordField(request.caller, 'agentSessionId'))
  )
}

/** Restart methods that act on every offered session when `sessionIds` is left out. */
const OFFERED_SET_METHODS: ReadonlySet<string> = new Set([
  'agentSession.restartResume',
  'agentSession.restartContinue',
  'agentSession.restartResumableDismiss'
])

function isHome(value: unknown): boolean {
  return typeof value === 'string' && isGatedHomeWorkspace(value)
}

/** Every place an `agentSession.*` request names the session it acts on, read before params parse. */
function targetsSession(method: string, params: unknown): boolean {
  if (
    isAvatar(recordField(params, 'sessionId')) ||
    isAvatar(recordField(params, 'leadSessionId')) ||
    isAvatar(recordField(recordField(params, 'envelope'), 'sessionId'))
  ) {
    return true
  }
  if (
    isHome(recordField(params, 'workspaceId')) ||
    isHome(recordField(recordField(params, 'location'), 'workspaceId'))
  ) {
    return true
  }
  const sessionIds = recordField(params, 'sessionIds')
  if (sessionIds === undefined) {
    return OFFERED_SET_METHODS.has(method)
  }
  return Array.isArray(sessionIds) && sessionIds.some(isAvatar)
}

/**
 * The refusal message for a request that crosses the avatar's boundary, or null. Null for every
 * request when no avatar runs, at the cost of one provider call.
 */
export function refuseAvatarBoundary(
  request: RpcRequest,
  transport: RpcDispatchStreamingOptions | undefined
): string | null {
  if (!hasGatedSessions()) {
    return null
  }
  if (claimsSession(request)) {
    return "This request names the avatar's or a bot's session as its caller, and nothing outside Quirky can act as either."
  }
  if (
    !request.method.startsWith('agentSession.') ||
    isAvatarSessionRead(request.method) ||
    !targetsSession(request.method, request.params)
  ) {
    return null
  }
  if (request.method.startsWith('agentSession.consult.')) {
    return "The avatar and bots don't consult or debate with peers, so nothing was sent."
  }
  return hasUserTransportProvenance(resolveRpcCallerIdentity(transport), transport?.clientKind)
    ? null
    : `Only you, from the desktop app or your paired phone, can use ${request.method} on the avatar's or a bot's chat.`
}
