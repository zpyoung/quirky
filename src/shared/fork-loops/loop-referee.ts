import { z } from 'zod'
import type {
  RefereeMode,
  RefereePolicy,
  RefereeRecommendation,
  RefereeRecord
} from '../../packages/plugin-sdk/referee'
import { REFEREE_DEFAULT_POLICY } from '../../packages/plugin-sdk/referee'

export const LOOP_REFEREE_VERSION = 1

export const REFEREE_NEEDS_OBJECTIVE =
  'Progress advice needs an adaptive objective, which tells the host what progress is'

/** Loops run no paired experiments, so `experiment` is not on offer here. */
export const LoopRefereeModeSchema = z.enum(['advise', 'act']) satisfies z.ZodType<RefereeMode>
export type LoopRefereeMode = z.infer<typeof LoopRefereeModeSchema>

/**
 * Opts an adaptive loop into progress advice. `advise` only records it. A host without
 * `LOOPS_REFEREE_RUNTIME_CAPABILITY` rejects the key.
 */
export const LoopRefereeConfigSchema = z
  .object({
    version: z.literal(LOOP_REFEREE_VERSION),
    mode: LoopRefereeModeSchema,
    /** Ask after every nth settled iteration; every one when absent. */
    every: z.number().int().min(1).max(20).optional(),
    minConfidence: z.number().min(0).max(1).optional(),
    /** Iterations that must follow one change of course before the next. */
    cooldown: z.number().int().min(1).max(20).optional()
  })
  .strict()
export type LoopRefereeConfig = z.infer<typeof LoopRefereeConfigSchema>

export function loopRefereePolicy(config: LoopRefereeConfig): RefereePolicy {
  return {
    mode: config.mode,
    minConfidence: config.minConfidence ?? REFEREE_DEFAULT_POLICY.minConfidence,
    cooldown: config.cooldown ?? REFEREE_DEFAULT_POLICY.cooldown
  }
}

const TokenSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const AmountSchema = z.number().nonnegative()
const ActionSchema = z.enum([
  'continue',
  'reset',
  'pivot',
  'rotate',
  'backtrack',
  'explore',
  'wait',
  'escalate',
  'terminate'
])
const BasisSchema = z
  .object({ subject: TokenSchema, objective: TokenSchema, attempt: TokenSchema.nullable() })
  .strict()

const RecommendationSchema = z
  .object({
    version: z.literal(1),
    basis: BasisSchema,
    action: ActionSchema,
    reason: TokenSchema,
    evidence: z.array(TokenSchema),
    confidence: AmountSchema.max(1),
    checkpoint: TokenSchema.nullable(),
    wake: z.object({ on: TokenSchema, at: AmountSchema.nullable() }).strict().nullable(),
    issuedAt: AmountSchema,
    expiresAt: AmountSchema
  })
  .strict() satisfies z.ZodType<RefereeRecommendation>

export const RefereeRecordSchema = z
  .object({
    version: z.literal(1),
    policyRevision: z.number().int(),
    at: AmountSchema,
    basis: BasisSchema,
    mode: z.enum(['advise', 'act', 'experiment']),
    source: z.enum(['rules', 'provider']),
    recommendation: RecommendationSchema.nullable(),
    veto: z.object({ reason: TokenSchema, subject: TokenSchema.nullable() }).strict().nullable(),
    effective: z
      .object({
        action: ActionSchema,
        checkpoint: TokenSchema.nullable(),
        wake: z.object({ on: TokenSchema, at: AmountSchema }).strict().nullable()
      })
      .strict()
      .nullable(),
    cost: z.object({ ms: AmountSchema, usd: AmountSchema.nullable() }).strict(),
    outcome: z
      .object({
        attempt: TokenSchema,
        progress: z.enum(['gain', 'small-gain', 'none', 'worse', 'unknown'])
      })
      .strict()
      .nullable()
  })
  .strict() satisfies z.ZodType<RefereeRecord>
