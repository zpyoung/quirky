import type { RpcRequest } from './core'
import { recordField } from './public-call-resolvers'

/** The sessions a request names as its caller, by session claim or caller hint. Neither is proof. */
export function claimedCallerSessions(request: RpcRequest): string[] {
  return [
    recordField(request.orchestrationCompatibilityEvidence, 'agentSessionId'),
    recordField(request.caller, 'agentSessionId')
  ].filter((sessionId) => typeof sessionId === 'string')
}
