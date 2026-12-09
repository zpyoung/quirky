import { z } from 'zod'

export const ApprovalAnswerParams = z
  .object({
    from: z.string().min(1).optional(),
    dispatch: z.string().min(1),
    prompt: z.string().min(1).max(4096),
    decision: z.enum(['allow', 'deny']),
    reason: z.string().trim().min(1).max(2000).optional()
  })
  .strict()
