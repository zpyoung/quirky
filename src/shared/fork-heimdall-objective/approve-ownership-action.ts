import { z } from 'zod'
import { ActionBase, IdSchema, ReplaySafeSchema } from './objective-action-base'
import { OwnershipTargetSchema } from './ownership-review-types'

export const OWNERSHIP_APPROVAL_SUMMARY_MAX = 8_000

/** Settles the findings of one exact assessment. Never automatic, whatever the plan capability says. */
export const ApproveOwnershipActionSchema = z
  .object({
    ...ActionBase,
    kind: z.literal('approve-ownership'),
    capability: z.literal('plan'),
    recovery: ReplaySafeSchema,
    target: OwnershipTargetSchema,
    digest: IdSchema,
    summary: z.string().trim().min(1).max(OWNERSHIP_APPROVAL_SUMMARY_MAX),
    /** Files that already implement what the findings are about. */
    writers: z.array(z.string().min(1)).max(32),
    approvalRequired: z.literal(true)
  })
  .strict()
export type ApproveOwnershipAction = z.infer<typeof ApproveOwnershipActionSchema>
