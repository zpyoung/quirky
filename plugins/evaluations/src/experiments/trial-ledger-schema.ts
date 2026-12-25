import { z } from 'zod'
import { budgetStateSchema } from '../evidence/budget-state'
import {
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import { trialResultSchema } from './trial-result'

const trialEntrySchema = z
  .strictObject({
    state: z.enum(['planned', 'reserved', 'dispatched', 'recorded', 'omitted', 'cancelled']),
    attempt: z.number().int().positive(),
    result: trialResultSchema.nullable(),
    reason: decisionReasonSchema.nullable()
  })
  .refine(({ state, result }) => (state === 'recorded') === (result !== null), 'result_mismatch')
  .refine(
    ({ state, reason }) => (state === 'omitted' || state === 'cancelled') === (reason !== null),
    'reason_mismatch'
  )

export const trialLedgerSchema = z.strictObject({
  version: z.literal(1),
  planDigest: sha256Schema,
  phase: z.enum(['running', 'cancelled', 'exhausted', 'complete']),
  startedAt: epochMsSchema.nullable(),
  trials: z.record(tokenSchema, trialEntrySchema),
  stoppedArms: z.record(tokenSchema, decisionReasonSchema),
  /** Ended trials whose cost or time may still come. */
  awaitedUsage: z.array(tokenSchema),
  budget: budgetStateSchema
})
