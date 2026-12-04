/**
 * The avatar's RPC boundary. The avatar's authority lives only inside the main process, so no
 * request that reaches the dispatcher may speak as the avatar, and only the user (desktop UI or a
 * paired phone) may add input to or control the avatar's chat. The host's own wake and clear are
 * in-process calls that never come through here.
 */
import { currentAvatarSessionId } from '../../avatar/avatar-session-identity'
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
  'agentSession.turnDiff',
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

function isSession(value: unknown, sessionId: string): boolean {
  return typeof value === 'string' && value.trim() === sessionId
}

/** Whether a request names the session as its caller, by session claim or by caller hint. */
function claimsSession(request: RpcRequest, sessionId: string): boolean {
  return (
    isSession(
      recordField(request.orchestrationCompatibilityEvidence, 'agentSessionId'),
      sessionId
    ) || isSession(recordField(request.caller, 'agentSessionId'), sessionId)
  )
}

/** Every place an `agentSession.*` request names the session it acts on, read before params parse. */
function targetsSession(params: unknown, sessionId: string): boolean {
  if (
    isSession(recordField(params, 'sessionId'), sessionId) ||
    isSession(recordField(recordField(params, 'envelope'), 'sessionId'), sessionId)
  ) {
    return true
  }
  const sessionIds = recordField(params, 'sessionIds')
  return Array.isArray(sessionIds) && sessionIds.some((id) => isSession(id, sessionId))
}

/**
 * The refusal message for a request that crosses the avatar's boundary, or null. Null for every
 * request when no avatar runs, at the cost of one provider call.
 */
export function refuseAvatarBoundary(
  request: RpcRequest,
  transport: RpcDispatchStreamingOptions | undefined
): string | null {
  const avatarSessionId = currentAvatarSessionId()
  if (avatarSessionId === null) {
    return null
  }
  if (claimsSession(request, avatarSessionId)) {
    return "This request names the avatar's session as its caller, and nothing outside Quirky can act as the avatar."
  }
  if (
    !request.method.startsWith('agentSession.') ||
    isAvatarSessionRead(request.method) ||
    !targetsSession(request.params, avatarSessionId)
  ) {
    return null
  }
  return hasUserTransportProvenance(resolveRpcCallerIdentity(transport), transport?.clientKind)
    ? null
    : `Only you, from the desktop app or your paired phone, can use ${request.method} on the avatar's chat.`
}
