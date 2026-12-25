import { z } from 'zod'
import { projectScope } from './project-catalog'
import { sessionLimitsSchema } from './session-limits'
import { sessionLaunchParams } from './session-operations'

const handle = z.string().min(1).max(256)
const { operationId, leaseId } = sessionLaunchParams.shape

export const sessionContinueChatParams = z.strictObject({
  operationId,
  projectKey: projectScope,
  sessionId: handle,
  prompt: z.string().min(1).max(65_536),
  leaseId,
  /** A lower total for the whole chat, never a higher one. */
  costMicros: sessionLimitsSchema.shape.costMicros
})

export const sessionContinueChatResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('continued'),
    sessionId: handle,
    /** A repeat's answer when the agent never received the message. */
    promptDelivered: z.literal(false).optional()
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum([
      'not_found',
      'not_ready',
      'limit_reached',
      'spend_unknown',
      'conversation_lost',
      'lease_denied',
      'peer_offline',
      'limit_raised',
      'access_unsupported',
      'operation_reused',
      'continue_failed'
    ]),
    reason: z.string().min(1).max(1000)
  })
])

export type SessionContinueChatParams = z.infer<typeof sessionContinueChatParams>
export type SessionContinueChatResult = z.infer<typeof sessionContinueChatResult>
