import type { AvatarRpcVerb } from '../../shared/avatar/avatar-verb-definition'
import { readChatMutationResult } from './avatar-chat-requests'
import { AvatarGateError } from './avatar-gate-contract'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { planRpcCall, type RpcPlan } from './avatar-gate-rpc-plan'
import { AvatarRpcCallError } from './avatar-rpc-port'

/**
 * Plans the call again after you approved its hold. Anything that wasn't held for, or that no
 * longer matches what you saw, refuses `avatar_state_changed` and names what changed: the request,
 * the approved request's input, or a reason that wasn't there before.
 */
export async function recheckAfterApproval(
  svc: AvatarGateServices,
  frame: CallFrame,
  verb: AvatarRpcVerb,
  rawArgs: unknown,
  before: RpcPlan
): Promise<RpcPlan> {
  const probe: CallFrame = { ...frame, dryRun: true }
  let after: RpcPlan
  try {
    after = await planRpcCall(svc, probe, verb, rawArgs)
  } catch (error) {
    if (error instanceof AvatarGateError) {
      throw svc.refuse(frame, 'avatar_state_changed', `It changed while held: ${error.message}`, {
        changed: [error.code]
      })
    }
    throw error
  }
  const changed: string[] = []
  if (after.call.requestDigest !== before.call.requestDigest) {
    changed.push('request')
  }
  if (after.approval?.inputDigest !== before.approval?.inputDigest) {
    changed.push('approved request')
  }
  if (after.resolved?.pairingRevision !== before.resolved?.pairingRevision) {
    changed.push('workspace host pairing')
  }
  if (
    after.wire.kind === 'chat' &&
    before.wire.kind === 'chat' &&
    after.wire.params.envelope.expectedRuntimeFence !==
      before.wire.params.envelope.expectedRuntimeFence
  ) {
    changed.push('chat host fence')
  }
  for (const reason of after.reasons) {
    if (!before.reasons.includes(reason)) {
      changed.push(`new hold: ${reason}`)
    }
  }
  if (changed.length > 0) {
    throw svc.refuse(
      frame,
      'avatar_state_changed',
      `It changed while held: ${changed.join(', ')}.`,
      {
        changed
      }
    )
  }
  return after
}

/** Sends the planned call to its host, in the form the method takes, logging a failure the host reports. */
export async function dispatchPlan(
  svc: AvatarGateServices,
  frame: CallFrame,
  plan: RpcPlan
): Promise<unknown> {
  try {
    const { wire } = plan
    const revision = plan.resolved?.pairingRevision
    const result =
      revision === undefined
        ? await svc.deps.rpc.call(frame.hostId, wire.method, wire.params)
        : await svc.deps.rpc.call(frame.hostId, wire.method, wire.params, revision)
    return wire.kind === 'chat'
      ? readChatMutationResult(result, wire.params.envelope.sessionId)
      : result
  } catch (error) {
    if (error instanceof AvatarRpcCallError) {
      svc.deps.stores.log.append({
        kind: 'action',
        target: frame.target,
        body: {
          verb: frame.verb.name,
          method: plan.call.method,
          host: frame.hostId,
          failed: error.code
        }
      })
    }
    if (error instanceof AvatarGateError && error.code === 'avatar_state_changed') {
      throw svc.refuse(frame, error.code, error.message, error.detail)
    }
    throw error
  }
}
