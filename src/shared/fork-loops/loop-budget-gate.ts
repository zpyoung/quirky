import { z } from 'zod'
import { PauseReasonSchema } from './loop-types'

const GatePauseSchema = z
  .object({ reason: PauseReasonSchema, detail: z.string().optional() })
  .strict()

/**
 * What the ledger answered before a decision. When present it replaces the loop's own caps, which
 * can't see calls the worker didn't make. Admission still happens again before anything is sent.
 */
export const LoopBudgetGateSchema = z
  .object({
    /** Why the next attempt, a crash retry included, may not start. */
    work: GatePauseSchema.nullable(),
    /** Why a Maintain loop may not keep watching. */
    sampling: GatePauseSchema.nullable()
  })
  .strict()
export type LoopBudgetGate = z.infer<typeof LoopBudgetGateSchema>
