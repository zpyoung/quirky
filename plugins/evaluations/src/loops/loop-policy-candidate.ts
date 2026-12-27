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
 * frozen dataset partition and one limits object both arms share, for owner-reviewed
 * offline shadow qualification only. Nothing here executes or promotes anything.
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
  criticalConstraints: z.array(tokenSchema).min(1).max(32),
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
  criticalConstraints: readonly string[]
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
    criticalConstraints,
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
  if (criticalConstraints.length === 0) {
    block('loop_candidate_no_constraints', recommendation.policyDigest)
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
    criticalConstraints: [...criticalConstraints],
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

/** Evidence offered for one pinned candidate. Scripted or recorded evidence never qualifies it. */
export const loopShadowEvidenceSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  candidateDigest: sha256Schema,
  baselinePolicyDigest: sha256Schema,
  scoringDigest: sha256Schema,
  datasetDigest: sha256Schema,
  partition: z.enum(['development', 'validation', 'holdout', 'live']),
  nature: z.enum(['measured', 'simulated']),
  origin: z.enum(['launched', 'recorded']),
  evaluator: actorSchema,
  providersDigest: sha256Schema.nullable(),
  coverageUnits: z.number().int().nonnegative(),
  constraints: z.array(
    z.strictObject({
      id: tokenSchema,
      status: z.enum(['passed', 'failed', 'unknown'])
    })
  ),
  evidenceIds: z.array(tokenSchema),
  decidedAt: epochMsSchema
})
export type LoopShadowEvidence = z.infer<typeof loopShadowEvidenceSchema>

export type LoopShadowQualification = {
  /** Eligible for the owner's explicit review only. It promotes and starts nothing. */
  eligibleForOwnerReview: boolean
  isActive: false
  reasons: DecisionReason[]
}

/**
 * Whether measured shadow evidence may be put to the owner. Mirrors the deployment
 * qualification gates, bound to the native candidate instead of a pipeline verdict:
 * simulated or recorded evidence, a changed baseline, scoring or dataset, a
 * non-holdout partition, a non-independent evaluator or a missing critical pass
 * each refuse it by name. Passing this still adopts nothing.
 */
export function qualifyLoopShadow(
  candidate: LoopPolicyCandidate,
  evidence: LoopShadowEvidence,
  now: number,
  isIntact: boolean
): LoopShadowQualification {
  const reasons: DecisionReason[] = []
  const block = (isBlocked: boolean, code: string, subject: string | null): void => {
    if (isBlocked) {
      reasons.push(decisionReason(code, subject, evidence.evidenceIds))
    }
  }
  block(
    now > candidate.reviewer.expiresAt,
    'loop_candidate_approval_expired',
    candidate.reviewer.decisionId
  )
  block(!isIntact, 'loop_candidate_not_intact', candidate.policyDigest)
  block(
    evidence.candidateDigest !== loopPolicyCandidateDigest(candidate),
    'loop_candidate_changed',
    evidence.candidateDigest
  )
  block(
    evidence.baselinePolicyDigest !== candidate.baselinePolicyDigest,
    'loop_baseline_changed',
    evidence.baselinePolicyDigest
  )
  block(
    evidence.scoringDigest !== candidate.scoring.digest,
    'loop_scoring_changed',
    evidence.scoringDigest
  )
  block(
    evidence.datasetDigest !== candidate.dataset.digest,
    'loop_dataset_changed',
    evidence.datasetDigest
  )
  block(
    candidate.dataset.partition !== 'holdout' || candidate.isExploratory,
    'loop_candidate_partition_exploratory',
    candidate.dataset.partition
  )
  block(evidence.partition !== 'holdout', 'deployment_partition_not_qualified', evidence.partition)
  block(evidence.nature !== 'measured', 'evidence_simulated', evidence.id)
  block(evidence.origin !== 'launched', 'evidence_recorded', evidence.id)
  block(evidence.providersDigest === null, 'loop_providers_unknown', evidence.id)
  block(
    candidate.minimumUnits > evidence.coverageUnits,
    'sample_below_minimum',
    String(evidence.coverageUnits)
  )
  block(
    isSameActor(evidence.evaluator, candidate.author) ||
      isSameActor(evidence.evaluator, candidate.reviewer.actor),
    'loop_evaluator_not_independent',
    evidence.evaluator.id
  )
  for (const id of candidate.criticalConstraints) {
    block(
      !evidence.constraints.some((entry) => entry.id === id && entry.status === 'passed'),
      'loop_critical_constraint',
      id
    )
  }
  return {
    eligibleForOwnerReview: reasons.length === 0,
    isActive: false,
    reasons: uniqueReasons(reasons)
  }
}
