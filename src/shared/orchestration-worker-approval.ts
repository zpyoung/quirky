import { z } from 'zod'

export const workerApprovalPreview = z.object({
  dispatchId: z.string(),
  consumerGeneration: z.number().int().nonnegative(),
  promptId: z.string(),
  revision: z.number().int().nonnegative().optional(),
  title: z.string(),
  detail: z.string().optional(),
  canAllow: z.boolean(),
  canDeny: z.boolean()
})

export const workerApprovalList = z.object({
  coordinating: z.boolean(),
  approvals: z.array(workerApprovalPreview).max(8)
})

export const workerApprovalRespondResult = z.object({
  dispatchId: z.string(),
  approvalId: z.string(),
  decision: z.enum(['allow', 'deny']),
  outcome: z.literal('delivered_not_confirmed_executed')
})

export type WorkerApprovalPreview = z.output<typeof workerApprovalPreview>
export type WorkerApprovalList = z.output<typeof workerApprovalList>
