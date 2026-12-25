import { z } from 'zod'
import { ActionBase, IdSchema, ReplaySafeSchema } from './objective-action-base'
import {
  REQUIREMENTS_MAX,
  REQUIREMENT_SUMMARY_MAX_LENGTH,
  RequirementIdSchema
} from './requirement-contract'

/** Makes one exact proposal the approved scope. Never automatic, whatever the plan capability says. */
export const ApproveRequirementsActionSchema = z
  .object({
    ...ActionBase,
    kind: z.literal('approve-requirements'),
    capability: z.literal('plan'),
    recovery: ReplaySafeSchema,
    proposalId: IdSchema,
    baseRevision: z.number().int().nonnegative(),
    digest: IdSchema,
    summary: z.string().trim().min(1).max(REQUIREMENT_SUMMARY_MAX_LENGTH),
    /** Approved scope this proposal removes, weakens or supersedes. */
    reducedIds: z.array(RequirementIdSchema).max(REQUIREMENTS_MAX),
    approvalRequired: z.literal(true)
  })
  .strict()
export type ApproveRequirementsAction = z.infer<typeof ApproveRequirementsActionSchema>
