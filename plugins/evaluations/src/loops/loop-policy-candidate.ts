import { z } from 'zod'
import { datasetDigest } from '../dataset/experiment-basis'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  decisionReason,
  epochMsSchema,
  isSameActor,
  revisionRefSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  type Actor,
  type DecisionReason,
  type RevisionRef
} from '../evidence/evidence-records'
import { trialLimitsSchema } from '../experiments/experiment-plan'
import {
  loopConditionsSchema,
  loopRecommendationScope,
  revalidateLoopRecommendation,
  type LoopRecommendation,
  type LoopRecommendationInput
} from './loop-recommendation'
import type { JudgedLoop } from './loop-outcomes'

const positive = z.number().int().positive()

/** The slice of an approved dataset freeze this route pins. A `Freeze` satisfies it. */
export type LoopDatasetFreeze = {
  freezeId: string
  number: number
  members: readonly { caseKey: string; revision: number; digest: string; partition: string }[]
  shortfalls: readonly { partition: string; reason: string }[]
}

/**
 * A versioned native loop-policy candidate: not a pipeline definition, so it never
 * takes a `CandidateRef`. It binds one inactive hypothesis to a pinned baseline, one
 * frozen dataset partition and one limits object both arms share, for owner-requested
 * controlled paired execution. Nothing here executes or promotes anything by itself.
 */
export const loopPolicyCandidateSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('native-loop-policy-candidate'),
  isActive: z.literal(false),
  adoption: z.literal('none'),
  projectKey: z.string().min(1).max(512),
  conditions: loopConditionsSchema,
  cohort: taskCohortSchema,
  policy: z.record(z.string(), z.unknown()),
  policyDigest: sha256Schema,
  baselinePolicyDigest: sha256Schema,
  arms: z.strictObject({
    baseline: z.strictObject({ armId: z.literal('baseline'), policyDigest: sha256Schema }),
    candidate: z.strictObject({ armId: z.literal('candidate'), policyDigest: sha256Schema })
  }),
  recommendation: z.strictObject({
    evidenceDigest: sha256Schema,
    familyDigest: sha256Schema.nullable(),
    ruleDigest: sha256Schema.nullable()
  }),
  dataset: z.strictObject({
    freezeId: tokenSchema,
    revision: positive,
    digest: sha256Schema,
    partition: z.enum(['validation', 'holdout'])
  }),
  cases: z
    .array(z.strictObject({ caseKey: tokenSchema, revision: positive, digest: sha256Schema }))
    .min(1)
    .max(500),
  isExploratory: z.boolean(),
  scoring: revisionRefSchema,
  /** One limits object for both arms: the control is budget-matched by construction. */
  limits: trialLimitsSchema,
  minimumUnits: positive,
  author: actorSchema,
  reviewer: z.strictObject({
    actor: actorSchema,
    decisionId: tokenSchema,
    decidedAt: epochMsSchema,
    expiresAt: epochMsSchema
  }),
  preparedAt: epochMsSchema,
  binding: z.strictObject({
    kind: z.literal('native-loop-policy'),
    executable: z.literal(false),
    livePromotion: z.literal('none')
  })
})
export type LoopPolicyCandidate = z.infer<typeof loopPolicyCandidateSchema>

export type LoopCandidateRevalidation = {
  loops: readonly JudgedLoop[]
  isHistoryComplete: boolean
  familyOf: LoopRecommendationInput['familyOf']
  familyDigest: string | null
  ruleDigest: string | null
  withdrawnScopes: LoopRecommendationInput['withdrawnScopes']
  selectedPolicyDigest: string | null
  cohortLoops?: readonly JudgedLoop[]
  duplicatedLoopId?: string | null
}

export type LoopCandidateBuildInput = LoopCandidateRevalidation & {
  projectKey: string
  recommendation: LoopRecommendation
  /** Pinned control arm: the owner's kept choice when recorded, else a qualified alternative. */
  baselinePolicyDigest: string
  freeze: LoopDatasetFreeze
  partition: 'validation' | 'holdout'
  /** The outcome-rule revision in force. Null when the project set no rule. */
  scoring: RevisionRef | null
  limits: LoopPolicyCandidate['limits']
  minimumUnits: number
  author: Actor
  reviewer: { actor: Actor; decisionId: string; decidedAt: number; expiresAt: number }
  now: number
}

export type LoopCandidateBuildResult =
  | { ok: true; candidate: LoopPolicyCandidate }
  | { ok: false; reasons: DecisionReason[] }

/** Pins a candidate to the withdrawal scope of its hypothesis. */
export const loopCandidateScope = (candidate: LoopPolicyCandidate): string =>
  loopRecommendationScope(candidate.conditions, candidate.policyDigest)

/** Pins a candidate. The digest covers every field, so any later edit is a different candidate. */
export function loopPolicyCandidateDigest(candidate: LoopPolicyCandidate): string {
  return canonicalDigest('loop-policy-candidate', candidate)
}

/**
 * Why a candidate's hypothesis no longer stands, for the page and for every action. One that was
 * asked for again on other evidence isn't the one that the owner approved.
 */
export function candidateHypothesisReasons(
  candidate: LoopPolicyCandidate,
  hypothesis:
    | { evidence: { digest: string }; invalidReasons: readonly DecisionReason[] }
    | undefined
): readonly DecisionReason[] {
  if (hypothesis && hypothesis.invalidReasons.length > 0) {
    return hypothesis.invalidReasons
  }
  return hypothesis?.evidence.digest === candidate.recommendation.evidenceDigest
    ? []
    : [decisionReason('loop_candidate_not_intact', candidate.policyDigest)]
}

const uniqueReasons = (reasons: readonly DecisionReason[]): DecisionReason[] => {
  const kept: DecisionReason[] = []
  return reasons.filter((reason) => {
    const key = `${reason.code} ${reason.subject ?? ''}`
    if (kept.some((prior) => `${prior.code} ${prior.subject ?? ''}` === key)) {
      return false
    }
    kept.push(reason)
    return true
  })
}

/**
 * Builds one inactive native candidate from a standing hypothesis, only for the owner
 * who asked for it and reviews it. Every failed gate is named; building spends and
 * starts nothing, and the pinned baseline never moves after this point.
 */
export function buildLoopPolicyCandidate(input: LoopCandidateBuildInput): LoopCandidateBuildResult {
  const {
    recommendation,
    baselinePolicyDigest,
    freeze,
    partition,
    scoring,
    limits,
    minimumUnits,
    author,
    reviewer,
    now
  } = input
  const reasons: DecisionReason[] = []
  const block = (code: string, subject: string | null = null): void => {
    reasons.push(decisionReason(code, subject))
  }
  if (author.kind !== 'user' || !isSameActor(author, recommendation.requestedBy)) {
    block('loop_candidate_not_owner_requested', author.id)
  }
  if (reviewer.actor.kind !== 'user' || !isSameActor(reviewer.actor, author)) {
    block('loop_candidate_reviewer_not_owner', reviewer.actor.id)
  }
  if (!(reviewer.expiresAt > reviewer.decidedAt) || now > reviewer.expiresAt) {
    block('loop_candidate_approval_expired', reviewer.decisionId)
  }
  const { conditions } = recommendation
  if (conditions.model === null || conditions.taskClass === null || conditions.risk === null) {
    block('loop_cohort_incomplete', conditions.taskClass)
  }
  if (baselinePolicyDigest === recommendation.policyDigest) {
    block('loop_candidate_baseline_is_candidate', baselinePolicyDigest)
  }
  const sourcedBaseline =
    recommendation.keptPolicyDigest === baselinePolicyDigest ||
    recommendation.alternatives.some((alt) => alt.policyDigest === baselinePolicyDigest)
  if (!sourcedBaseline) {
    block('loop_candidate_baseline_unknown', baselinePolicyDigest)
  }
  if (
    recommendation.keptPolicyDigest !== null &&
    recommendation.keptPolicyDigest !== baselinePolicyDigest
  ) {
    block('loop_candidate_baseline_not_kept', recommendation.keptPolicyDigest)
  }
  if (scoring === null || recommendation.evidence.ruleDigest === null) {
    block('loop_candidate_scoring_unknown', recommendation.policyDigest)
  } else if (scoring.digest !== recommendation.evidence.ruleDigest) {
    block('loop_candidate_scoring_changed', scoring.digest)
  }
  const standing = revalidateLoopRecommendation(recommendation, input)
  if (!standing.ok) {
    reasons.push(...standing.reasons)
  }
  const members = freeze.members
    .filter((member) => member.partition === partition)
    .slice()
    .sort((a, b) => a.caseKey.localeCompare(b.caseKey))
  const caseKeys = members.map((member) => member.caseKey)
  if (members.length === 0) {
    block('loop_candidate_partition_empty', partition)
  }
  if (caseKeys.some((key, index) => caseKeys.indexOf(key) !== index)) {
    block('loop_candidate_case_duplicate', partition)
  }
  const hasShortfall = freeze.shortfalls.some((shortfall) => shortfall.partition === partition)
  if (partition === 'holdout' && hasShortfall) {
    block('loop_candidate_partition_exploratory', partition)
  }
  if (!Number.isInteger(minimumUnits) || !(minimumUnits > 0)) {
    block('loop_candidate_minimum_invalid', String(minimumUnits))
  }
  if (reasons.length > 0) {
    return { ok: false, reasons: uniqueReasons(reasons) }
  }
  const parsed = loopPolicyCandidateSchema.safeParse({
    version: 1,
    kind: 'native-loop-policy-candidate',
    isActive: false,
    adoption: 'none',
    projectKey: input.projectKey,
    conditions,
    cohort: {
      projectKey: input.projectKey,
      taskClass: conditions.taskClass,
      risk: conditions.risk
    },
    policy: recommendation.policy,
    policyDigest: recommendation.policyDigest,
    baselinePolicyDigest,
    arms: {
      baseline: { armId: 'baseline', policyDigest: baselinePolicyDigest },
      candidate: { armId: 'candidate', policyDigest: recommendation.policyDigest }
    },
    recommendation: {
      evidenceDigest: recommendation.evidence.digest,
      familyDigest: recommendation.evidence.familyDigest,
      ruleDigest: recommendation.evidence.ruleDigest
    },
    dataset: {
      freezeId: freeze.freezeId,
      revision: freeze.number,
      digest: datasetDigest(
        'qualification',
        members.map((member) => member.digest)
      ),
      partition
    },
    cases: members.map((member) => ({
      caseKey: member.caseKey,
      revision: member.revision,
      digest: member.digest
    })),
    isExploratory: partition !== 'holdout' || hasShortfall,
    scoring,
    limits,
    minimumUnits,
    author,
    reviewer,
    preparedAt: now,
    binding: { kind: 'native-loop-policy', executable: false, livePromotion: 'none' }
  })
  if (!parsed.success) {
    return { ok: false, reasons: [decisionReason('loop_candidate_invalid', null)] }
  }
  return { ok: true, candidate: parsed.data }
}
