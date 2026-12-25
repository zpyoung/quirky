import { z } from 'zod'

export const LoopRequiredLimitSchema = z.enum(['cost', 'time'])
export type LoopRequiredLimit = z.infer<typeof LoopRequiredLimitSchema>

/**
 * Limits that only an adaptive loop has. `caps` stays the one place for iterations, time and cost,
 * so a client that rebuilds `caps` can't drop anything here.
 */
export const LoopBudgetConfigSchema = z
  .object({
    /** Caps that must be enforced while work runs. Work with no enforceable bound is refused. */
    required: z
      .array(LoopRequiredLimitSchema)
      .min(1)
      .refine((limits) => new Set(limits).size === limits.length)
      .optional(),
    maxResets: z.number().int().min(0).optional(),
    maxConcurrency: z.number().int().min(1).optional(),
    /** Kept back from exploration, so the last work can still be checked. */
    finalChecks: z
      .object({
        costUsd: z.number().positive().optional(),
        activeMinutes: z.number().positive().optional()
      })
      .strict()
      .optional()
  })
  .strict()
export type LoopBudgetConfig = z.infer<typeof LoopBudgetConfigSchema>

export const BUDGET_NEEDS_ADAPTIVE = 'Only an adaptive loop can have a budget; use caps instead'
