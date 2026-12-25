import { z } from 'zod'
import { scopeToken } from './workstreams-scope-v1'

export const scopeDecisionStatusParams = z.strictObject({
  scopeId: scopeToken,
  correlationIds: z.array(scopeToken).min(1).max(20)
})

/** Who answers next. No question, option, answer, actor, session or token belongs here. */
export const decisionStatusSchema = z.strictObject({
  correlationId: scopeToken,
  decisionId: scopeToken,
  lifecycleEpoch: z.number().int().nonnegative(),
  occurrence: z.number().int().nonnegative(),
  state: z.enum(['awaiting-liaison', 'waiting-on-you', 'settled']),
  responder: z.enum(['liaison', 'owner']).nullable(),
  respondBy: z.number().int().nonnegative().nullable(),
  delivery: z.enum(['sent', 'refused', 'no_inbox', 'unreachable']).nullable()
})

export const scopeDecisionStatusResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('read'), decisions: z.array(decisionStatusSchema).max(20) }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum(['not_found', 'scope_denied'])
  })
])

export type DecisionStatus = z.infer<typeof decisionStatusSchema>
export type ScopeDecisionStatusRequest = z.infer<typeof scopeDecisionStatusParams>
export type ScopeDecisionStatusResult = z.infer<typeof scopeDecisionStatusResult>
