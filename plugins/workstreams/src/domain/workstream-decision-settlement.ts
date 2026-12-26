import { LIAISON_ROUTING_POLICY } from './workstream-types'
import type { WorkstreamDecision, WorkstreamRecord } from './workstream-types'

export type DecisionSettlement = {
  expectedEpoch?: number
  /** The reopen count the answer was given for. */
  expectedGeneration?: number
  optionId?: string | null
  text?: string | null
  actor: string
  role: 'owner' | 'liaison' | 'domain-owner'
  precedentId?: string | null
  /** The domain that answers, for the `domain-owner` role. */
  domain?: string
  /** When Needs you accepted this answer. Nothing given elsewhere can settle a close request. */
  acceptedAt?: number
}

type Refusal = { code: string; reason: string }

export const DECISION_NOT_FOUND: Refusal = {
  code: 'decision_not_found',
  reason: 'Decision not found.'
}

/** Why this answer can't settle the decision, or null when it can. */
export function settlementRefusal(
  ws: WorkstreamRecord,
  dec: WorkstreamDecision | undefined,
  input: DecisionSettlement
): Refusal | null {
  if (input.expectedEpoch !== undefined && ws.lifecycleEpoch !== input.expectedEpoch) {
    return { code: 'epoch_mismatch', reason: 'Stale workstream epoch.' }
  }
  if (!dec) {
    return DECISION_NOT_FOUND
  }
  if (dec.state === 'settled') {
    return { code: 'already_settled', reason: 'Decision was already settled.' }
  }
  if (input.expectedGeneration !== undefined && dec.reopenCount !== input.expectedGeneration) {
    return {
      code: 'stale_generation',
      reason: 'The answer is for an earlier opening of this decision.'
    }
  }
  if (dec.closeRequest && input.acceptedAt === undefined) {
    return { code: 'owner_required', reason: 'Only the owner can answer this, in Needs you.' }
  }
  if (
    input.role === 'domain-owner' &&
    (dec.state !== 'awaiting-liaison' ||
      !dec.consultation ||
      dec.consultation.domain !== input.domain)
  ) {
    return {
      code: 'owner_required',
      reason: 'This decision is not waiting for that domain owner.'
    }
  }
  if (input.role === 'liaison') {
    if (dec.consultation) {
      return {
        code: 'owner_required',
        reason: 'A consultation is answered by its domain owner or by you.'
      }
    }
    if (dec.floor && LIAISON_ROUTING_POLICY.requireOwnerForFloors.includes(dec.floor)) {
      return {
        code: 'owner_required',
        reason: `Decisions with floor "${dec.floor}" must be answered by the owner.`
      }
    }
    if (!input.precedentId || !ws.rules.some((r) => r.id === input.precedentId)) {
      return {
        code: 'precedent_required',
        reason: 'Liaison settlement requires an existing standing rule ID.'
      }
    }
  }
  if (
    input.optionId &&
    dec.options.length > 0 &&
    !dec.options.some((option) => option.id === input.optionId)
  ) {
    return { code: 'invalid_option', reason: `Unknown option ${input.optionId}.` }
  }
  return null
}
