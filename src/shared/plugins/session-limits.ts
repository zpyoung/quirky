import { z } from 'zod'

/** What a chat may use before the host ends it. */
export const sessionLimitsSchema = z
  .strictObject({
    costMicros: z.number().int().positive().max(1_000_000_000).optional(),
    activeMs: z.number().int().min(10_000).max(86_400_000).optional()
  })
  .refine(({ costMicros, activeMs }) => costMicros !== undefined || activeMs !== undefined, {
    message: 'Set costMicros, activeMs or both'
  })

/** The limits of a chat, as `sessions.readChat` answers them. */
export const sessionLimitStateSchema = z.strictObject({
  costMicros: z.number().int().positive().nullable(),
  /** How the cost limit works: the reply in progress is finished and paid. `none`: no cost limit. */
  costEnforcement: z.enum(['between-replies', 'none']),
  deadlineAt: z.number().int().nullable(),
  endedBy: z.enum(['cost', 'time', 'app-closed']).nullable(),
  /** Known spend above the limit; null while the cost is unknown. */
  overrunMicros: z.number().int().nonnegative().nullable()
})

export type SessionLimits = z.infer<typeof sessionLimitsSchema>
export type SessionLimitState = z.infer<typeof sessionLimitStateSchema>
