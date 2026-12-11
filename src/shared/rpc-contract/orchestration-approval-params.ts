import { z } from 'zod'

export const ApprovalAnswerParams = z
  .object({
    from: z.string().min(1).optional(),
    dispatch: z.string().min(1),
    prompt: z.string().min(1).max(4096),
    revision: z.number().int().nonnegative().optional(),
    consumerGeneration: z.number().int().nonnegative().optional(),
    decision: z.enum(['allow', 'deny']),
    reason: z.string().trim().min(1).max(2000).optional()
  })
  .strict()

export const WorkerApprovalListParams = z.object({ sessionId: z.string().min(1).max(4096) })

export const WorkerApprovalRespondParams = ApprovalAnswerParams.extend({
  sessionId: z.string().min(1).max(4096),
  consumerGeneration: z.number().int().nonnegative()
})
