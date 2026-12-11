import { z } from 'zod'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import {
  approvalOptionFor,
  prepareChatMutation,
  type PreparedAvatarChatMutation
} from './avatar-chat-requests'
import { AvatarGateError } from './avatar-gate-contract'
import type { ReadApproval } from './avatar-gate-rpc-plan'
import type { AvatarRpcPort } from './avatar-rpc-port'

const SESSION = z.looseObject({ sessionId: z.string() })

type PlainWireCall = { kind: 'rpc'; method: string; params: unknown }
export type AvatarWireCall = PlainWireCall | PreparedAvatarChatMutation

/** Fills owner-derived fields while planning, so after a hold the rebuilt plan is what gets sent. */
export async function planAvatarWireCall(
  rpc: AvatarRpcPort,
  hostId: string,
  call: PreparedAvatarCall,
  approval: ReadApproval | null
): Promise<AvatarWireCall> {
  if (approval?.kind === 'chat') {
    const { sessionId, request, decision } = approval
    const optionId = approvalOptionFor(request, decision)
    if (optionId === null) {
      throw new AvatarGateError('avatar_verb_refused', `That request has no ${decision} option.`, {
        sessionId
      })
    }
    return prepareChatMutation(rpc, hostId, {
      method: 'agentSession.respondToApproval',
      fingerprintMethod: 'agentSession.respondTo:approval',
      sessionId,
      fields: { itemId: request.itemId, expectedRevision: request.revision, optionId }
    })
  }
  if (approval?.kind === 'heimdall') {
    return {
      kind: 'rpc',
      method: 'heimdall:command',
      params: {
        target: localWatcherTarget(approval.watcherId),
        expectedOwner: approval.open.ownerFence,
        command: { kind: 'approve', scope: approval.open.scope }
      }
    }
  }
  if (call.method === 'agentSession.cancel') {
    return prepareChatMutation(rpc, hostId, {
      method: call.method,
      sessionId: SESSION.parse(call.params).sessionId,
      fields: {}
    })
  }
  return { kind: 'rpc', method: call.method, params: call.params }
}
