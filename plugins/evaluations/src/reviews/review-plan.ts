import { randomInt } from 'node:crypto'
import { z } from 'zod'
import { DatasetProblem } from '../dataset/case-store'
import { contentDigest } from '../dataset/evaluation-case'
import { behaviorPlanSchema } from './behavior-plan'

/** Raise it whenever the same reviews and rulings could score differently. */
export const REVIEW_SCORING_VERSION = 1

const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
const label = z.string().trim().min(1).max(200)
const micros = z.string().regex(/^\d{1,18}$/)

const charge = z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), micros })
/** Null stands for a charge nobody reported. It is never zero. */
export const spendSchema = charge.nullable()
/** What one review cost. `quality` is there only when that is an estimate. */
export const reviewSpendSchema = charge
  .extend({ quality: z.literal('estimated').optional() })
  .nullable()
const tokenCount = z.number().int().nonnegative()
/** Null when nobody reported them. They are never estimated. */
export const tokensSchema = z.strictObject({ input: tokenCount, output: tokenCount }).nullable()

const armSchema = z.strictObject({
  id: identifier,
  name: label,
  prompt: z.string().trim().min(1).max(8000),
  /** Given as text, so a reviewer reads exactly this revision. */
  skills: z
    .array(z.strictObject({ name: label, revision: label, text: z.string().min(1).max(32_000) }))
    .max(5),
  agent: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  effort: z.string().min(1).max(64),
  tools: z.array(z.string().min(1).max(64)).min(1).max(40),
  /** What the reviewer gets besides the change. Without it, nothing. */
  evidence: z.literal('behavior-records').optional()
})

export const recordingSchema = z.strictObject({
  /** The digest of the participant inputs it answers. */
  input: z.string().regex(/^[0-9a-f]{64}$/),
  arm: identifier,
  repeat: z.number().int().positive(),
  ended: z.enum(['answered', 'timed-out']),
  /** The report as JSON, or as text to reproduce one that can't be read. */
  report: z.json(),
  durationMs: z.number().int().nonnegative(),
  spend: spendSchema,
  tokens: tokensSchema.optional()
})

export const ARM_SETTINGS = [
  'prompt',
  'skills',
  'agent',
  'model',
  'effort',
  'tools',
  'evidence'
] as const
export type ArmSetting = (typeof ARM_SETTINGS)[number]

const planSchema = z
  .strictObject({
    format: z.literal('quirky.reviewer-experiment'),
    version: z.literal(1),
    name: label,
    purpose: z.enum(['search', 'shortlist', 'qualification']),
    /** The first is the baseline that the others change one setting of. */
    arms: z.array(armSchema).min(1).max(4),
    change: z
      .strictObject({ setting: z.enum(ARM_SETTINGS), why: z.string().trim().min(1).max(2000) })
      .nullable(),
    repeats: z.number().int().min(1).max(10),
    /** Issue families a specialist is meant for, chosen before anything runs. */
    eligible: z
      .strictObject({
        families: z.array(z.string().min(1).max(64)).min(1).max(100),
        why: z.string().trim().min(1).max(2000)
      })
      .nullable(),
    rubric: z.strictObject({
      version: z.literal(REVIEW_SCORING_VERSION),
      /** How many lines away from a known defect a finding may point. */
      lineWindow: z.number().int().min(0).max(50),
      /** How many telling words it must share with the defect to need no ruling. */
      sharedWords: z.number().int().min(1).max(10)
    }),
    budget: z.strictObject({
      maxReviews: z.number().int().min(1).max(2000),
      minutesPerReview: z.number().int().min(1).max(120),
      maxSpend: spendSchema
    }),
    runner: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('sessions') }),
      z.strictObject({
        kind: z.literal('recorded'),
        source: z.string().trim().min(1).max(500),
        recordings: z.array(recordingSchema).max(2000)
      })
    ]),
    /** Set when the second reviewer also gets behaviour records, which is all that may differ. */
    behavior: behaviorPlanSchema.optional()
  })
  .refine(({ arms }) => new Set(arms.map(({ id }) => id)).size === arms.length, {
    path: ['arms'],
    message: 'must have different ids'
  })
  .refine(({ runner, budget }) => runner.kind !== 'sessions' || budget.maxSpend !== null, {
    path: ['budget', 'maxSpend'],
    message: 'must be set when agents are started'
  })
  .refine(
    ({ arms, behavior }) => {
      const given = arms.map(({ evidence }) => evidence !== undefined)
      return behavior ? given.join() === 'false,true' : !given.includes(true)
    },
    {
      path: ['behavior'],
      message: 'needs exactly two reviewers, of which only the second gets the records'
    }
  )
  .refine(
    ({ runner, behavior }) =>
      runner.kind !== 'sessions' || (behavior?.cohort ?? 'agents') === 'agents',
    {
      path: ['behavior', 'cohort'],
      message: 'must be agents when agents are started'
    }
  )

export type ReviewPlan = z.infer<typeof planSchema>
export type ReviewerArm = ReviewPlan['arms'][number]
export type ReviewRubric = ReviewPlan['rubric']
export type Recording = z.infer<typeof recordingSchema>
export type Spend = z.infer<typeof reviewSpendSchema>
export type Tokens = z.infer<typeof tokensSchema>

export function changedSettings(baseline: ReviewerArm, arm: ReviewerArm): ArmSetting[] {
  return ARM_SETTINGS.filter(
    (setting) => JSON.stringify(baseline[setting]) !== JSON.stringify(arm[setting])
  )
}

/** Refuses a comparison whose arms differ in anything but the one change it names. */
export function parseReviewPlan(raw: unknown): ReviewPlan {
  const parsed = planSchema.safeParse(raw)
  if (!parsed.success) {
    throw new DatasetProblem('invalid_plan', z.prettifyError(parsed.error))
  }
  const plan = parsed.data
  const [baseline, ...others] = plan.arms
  if (others.length > 0 !== (plan.change !== null)) {
    throw new DatasetProblem('arms_not_matched', plan.change ? 'one arm' : 'no change named')
  }
  for (const arm of others) {
    const changed = baseline ? changedSettings(baseline, arm) : []
    if (changed.length !== 1 || changed[0] !== plan.change?.setting) {
      throw new DatasetProblem('arms_not_matched', `${arm.id}: ${changed.join(', ') || 'nothing'}`)
    }
  }
  return plan
}

export const planDigest = (plan: ReviewPlan): string => contentDigest(plan)

/** Names an arm by its settings, so another prompt can't pass for a shortlisted one. */
export function armSubject({ id, ...arm }: ReviewerArm): string {
  // One that is unset stays out, so that arms from before it existed keep their name.
  const pinned = ARM_SETTINGS.map((setting) => arm[setting]).filter((value) => value !== undefined)
  return `${id}@${contentDigest(pinned).slice(0, 16)}`
}

/** What an experiment registers. With behaviour records that is the whole plan, criteria included. */
export function planSubjects({
  plan,
  planDigest: digest
}: {
  plan: ReviewPlan
  planDigest: string
}): string[] {
  return plan.behavior
    ? plan.arms.map(({ id }) => `${id}@${digest.slice(0, 16)}`)
    : plan.arms.map((arm) => armSubject(arm))
}

export type PlannedReview = { taskId: string; armId: string; repeat: number }

function shuffled<T>(items: readonly T[], pick: (below: number) => number): T[] {
  const result = [...items]
  for (let last = result.length - 1; last > 0; last -= 1) {
    const other = pick(last + 1)
    const [a, b] = [result[last], result[other]]
    if (a !== undefined && b !== undefined) {
      result[last] = b
      result[other] = a
    }
  }
  return result
}

/** Random, but the arms take turns on one case, so an experiment cut short still has pairs. */
export function randomOrder(
  taskIds: readonly string[],
  { arms, repeats }: Pick<ReviewPlan, 'arms' | 'repeats'>,
  pick: (below: number) => number = randomInt
): PlannedReview[] {
  const rounds = taskIds.flatMap((taskId) =>
    Array.from({ length: repeats }, (_, index) => ({ taskId, repeat: index + 1 }))
  )
  return shuffled(rounds, pick).flatMap((round) =>
    shuffled(arms, pick).map(({ id }) => ({ ...round, armId: id }))
  )
}

export type BudgetUse = { started: number; spends: Spend[] }

/** Why no further review may start, or null. A charge nobody reported counts as over the limit. */
export function budgetReached(
  { budget }: Pick<ReviewPlan, 'budget'>,
  { started, spends }: BudgetUse
): 'reviews' | 'spend' | 'spend_unknown' | null {
  if (started >= budget.maxReviews) {
    return 'reviews'
  }
  const { maxSpend } = budget
  if (!maxSpend) {
    return null
  }
  if (spends.some((spend) => spend?.currency !== maxSpend.currency)) {
    return 'spend_unknown'
  }
  const spent = spends.reduce((sum, spend) => sum + BigInt(spend?.micros ?? 0), 0n)
  return spent + reviewSpendLimit(maxSpend.micros, budget.maxReviews) > BigInt(maxSpend.micros)
    ? 'spend'
    : null
}

/** An equal share for each review. An agent can go over it with the reply it is writing. */
export function reviewSpendLimit(total: string, maxReviews: number): bigint {
  return BigInt(total) / BigInt(maxReviews)
}
