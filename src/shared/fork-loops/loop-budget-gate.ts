import { z } from 'zod'
import { PauseReasonSchema } from './loop-types'

const GatePauseSchema = z
  .object({ reason: PauseReasonSchema, detail: z.string().optional() })
  .strict()

/** Whether the rules call the next attempt worth its money, whatever the loop then does. */
const AllocationDecisionSchema = z
  .object({
    rule: z.enum(['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7']),
    granted: z.boolean(),
    explanation: z.string(),
    gainPerDollar: z.number().nullable()
  })
  .strict()
export type AllocationDecision = z.infer<typeof AllocationDecisionSchema>

/**
 * What the ledger answered before a decision. When present it replaces the loop's own caps, which
 * can't see calls the worker didn't make. Admission still happens again before anything is sent.
 */
export const LoopBudgetGateSchema = z
  .object({
    /** Why the next attempt, a crash retry included, may not start. */
    work: GatePauseSchema.nullable(),
    /** Why a Maintain loop may not keep watching. */
    sampling: GatePauseSchema.nullable(),
    /** Advice about the next attempt. Decisions read `work`, never this. */
    allocation: AllocationDecisionSchema.optional()
  })
  .strict()
export type LoopBudgetGate = z.infer<typeof LoopBudgetGateSchema>
