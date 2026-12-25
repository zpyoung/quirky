import { z } from 'zod'

export const currency = z.string().regex(/^[A-Z]{3}$/)
export const chargeMicros = z.string().regex(/^\d+$/).max(18)

/** What a project calls a success. Cost is deliberately not part of it. */
export const outcomeRuleSchema = z.strictObject({
  /** The fix must stay in place this long after the last delivery. */
  windowDays: z.union([z.literal(7), z.literal(30)]),
  requireChecks: z.boolean(),
  requireReview: z.boolean(),
  /** The share of issues a revision must get right, in percent. */
  qualityBar: z.number().int().min(1).max(100).nullable(),
  laborRate: z.strictObject({ currency, microsPerHour: chargeMicros }).nullable(),
  /** Also shows a total that adds experiment spend. The delivery figure never includes it. */
  allocateExperiments: z.boolean()
})
export type OutcomeRule = z.infer<typeof outcomeRuleSchema>

export const LIVE_CHARGE_KINDS = ['referee', 'reset', 'verification', 'other-live'] as const
export const EXPERIMENT_CHARGE_KINDS = ['replay', 'optimization', 'shadow', 'validation'] as const
export const chargeKindSchema = z.enum([...LIVE_CHARGE_KINDS, ...EXPERIMENT_CHARGE_KINDS])
export type ChargeKind = z.infer<typeof chargeKindSchema>

const live: ReadonlySet<ChargeKind> = new Set(LIVE_CHARGE_KINDS)
export const isLiveCharge = (kind: ChargeKind): boolean => live.has(kind)

export const TASK_CLASSES = ['bug-fix', 'feature', 'refactor', 'review', 'other'] as const
export const RISKS = ['low', 'medium', 'high'] as const

/** Evidence that the delivered work did not last. */
export const PROBLEM_FACTS = ['reverted', 'reopened', 'corrective', 'regression'] as const
export type ProblemFact = (typeof PROBLEM_FACTS)[number]
