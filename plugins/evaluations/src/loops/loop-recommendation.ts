import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  decisionReason,
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { compareLoops, conditionsOf, LOOP_MINIMUM, policyOf } from './loop-cohorts'
import type { JudgedLoop } from './loop-outcomes'

export const loopConditionsSchema = z.strictObject({
  objective: z.string().min(1).max(128),
  agent: z.string().min(1).max(128),
  model: z.string().min(1).max(256).nullable(),
  judge: z.string().min(1).max(256).nullable(),
  taskClass: z.string().min(1).max(128).nullable(),
  risk: z.string().min(1).max(128).nullable()
})
export type LoopConditions = z.infer<typeof loopConditionsSchema>

const count = z.number().int().nonnegative()
const shareSchema = z.strictObject({ low: z.number(), high: z.number() })
const measureSchema = z.strictObject({
  policyDigest: sha256Schema,
  loops: count,
  confirmed: count,
  failed: count,
  unknown: count,
  uncounted: count,
  share: shareSchema
})

/**
 * An inactive, owner-requested hypothesis from comparable loop evidence. It applies
 * nothing and starts nothing: a loop setup is not a pipeline configuration, so no
 * dataset, paired-comparison or shadow path can execute it (see `binding`).
 */
export const loopRecommendationSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('bounded-hypothesis'),
  isActive: z.literal(false),
  isRecommendationOnly: z.literal(true),
  adoption: z.literal('none'),
  projectKey: z.string().min(1).max(512),
  conditions: loopConditionsSchema,
  policy: z.record(z.string(), z.unknown()),
  policyDigest: sha256Schema,
  /** The owner's stored choice, kept as it is. Null when they recorded none. */
  keptPolicyDigest: sha256Schema.nullable(),
  evidence: measureSchema.extend({
    digest: sha256Schema,
    /** The recorded issue-family grouping the independence check was made under. */
    familyDigest: sha256Schema.nullable(),
    /** The success rule under which linked-loop outcomes were judged. */
    ruleDigest: sha256Schema.nullable(),
    minimum: z.strictObject({ loops: count, knownShare: z.number() })
  }),
  alternatives: z.array(measureSchema),
  binding: z.strictObject({
    kind: z.literal('unsupported'),
    executable: z.literal(false),
    reason: z.literal('loop_policy_not_pipeline_candidate')
  }),
  requestedBy: actorSchema,
  decidedAt: epochMsSchema,
  reasons: z.array(decisionReasonSchema)
})
export type LoopRecommendation = z.infer<typeof loopRecommendationSchema>

export type LoopRecommendationInput = {
  projectKey: string
  loops: readonly JudgedLoop[]
  conditions: LoopConditions
  /** The owner who asked for this, or null when nobody did. */
  requestedBy: Actor | null
  /** False when sharing is ungranted, off, refused or the read is partial or stale. */
  isHistoryComplete: boolean
  /** Recorded issue family per qualified issue key, from the family registry. */
  familyOf: ReadonlyMap<string, string>
  /** Digest of that registry grouping, or null before anyone recorded a family. */
  familyDigest: string | null
  /** Digest of the success rule in force, or null when there is none. */
  ruleDigest: string | null
  /** Scope digests (conditions + policy) explicitly withdrawn for this project. */
  withdrawnScopes: readonly string[]
  /** The owner's stored choice for this cohort, when they recorded one. Never client-supplied. */
  selectedPolicyDigest: string | null
  now: number
}

export type LoopRecommendationResult =
  | { ok: true; recommendation: LoopRecommendation }
  | { ok: false; reasons: DecisionReason[] }

const digestOfPolicy = (policy: unknown): string => canonicalDigest('loop-policy', policy)

/** Digest of a loop policy record. Exported so paired arms bind the same identity. */
export const digestOfLoopPolicy = digestOfPolicy

/** The cohort a loop belongs to, or null when its record is unreadable. */
export function loopConditionsOf(loop: JudgedLoop): LoopConditions | null {
  if (!loop.summary) {
    return null
  }
  return { ...conditionsOf(loop.summary), taskClass: loop.taskClass, risk: loop.risk }
}

const sameConditions = (left: LoopConditions, right: LoopConditions): boolean =>
  left.objective === right.objective &&
  left.agent === right.agent &&
  left.model === right.model &&
  left.judge === right.judge &&
  left.taskClass === right.taskClass &&
  left.risk === right.risk

const matchesConditions = (loop: JudgedLoop, conditions: LoopConditions): boolean => {
  const own = loopConditionsOf(loop)
  return own !== null && sameConditions(own, conditions)
}

/** One cohort: the same setup under other conditions is a different hypothesis. */
export const loopConditionsKey = (conditions: LoopConditions): string =>
  canonicalDigest('loop-cohort-key', conditions)

/** Where the owner's stored choice for one cohort lives. */
export const loopChoiceScope = (conditions: LoopConditions): string =>
  canonicalDigest('loop-choice-scope', conditions)

/** Where one cohort's hypothesis for one setup lives. */
export const loopRecommendationScope = (conditions: LoopConditions, policyDigest: string): string =>
  canonicalDigest('loop-recommendation-scope', [conditions, policyDigest])

/** The setup a loop ran under, by digest. Null when its record is unreadable. */
export function loopPolicyDigestOf(loop: JudgedLoop): string | null {
  return loop.summary === null ? null : digestOfPolicy(policyOf(loop.summary))
}

/** The linked issue a loop is judged by, qualified when the link recorded one. */
const issueIdentityOf = (loop: JudgedLoop): string | null => loop.link?.issueKey ?? loop.issueId

const isKnown = (loop: JudgedLoop): boolean =>
  loop.outcome.state === 'confirmed' || loop.outcome.state === 'failed'

/**
 * Independence is proved, never assumed: every loop with a known outcome in the cohort,
 * under any of its setups, needs a recorded issue family of its own. A missing issue,
 * an unrecorded family, or a family used twice refuses the claim.
 */
function independenceReasons(
  loops: readonly JudgedLoop[],
  familyOf: ReadonlyMap<string, string>
): DecisionReason[] {
  const reasons: DecisionReason[] = []
  const issues = new Map<string, string>()
  const families = new Map<string, string>()
  for (const loop of loops) {
    if (!isKnown(loop)) {
      continue
    }
    const identity = issueIdentityOf(loop)
    if (identity === null) {
      reasons.push(decisionReason('loop_evidence_not_independent', loop.loopId))
      continue
    }
    const family = familyOf.get(identity)
    if (family === undefined) {
      reasons.push(decisionReason('loop_evidence_not_independent', identity))
      continue
    }
    if (issues.has(identity)) {
      reasons.push(decisionReason('loop_evidence_not_independent', identity))
    }
    if (families.has(family)) {
      reasons.push(decisionReason('loop_evidence_not_independent', family))
    }
    issues.set(identity, loop.loopId)
    families.set(family, loop.loopId)
  }
  return reasons
}

/** Every loop in the cohort, open ones included: a new or changed loop changes this. */
function evidenceDigestOf(
  loops: readonly JudgedLoop[],
  conditions: LoopConditions,
  ruleDigest: string | null
): string {
  const matching = loops
    .filter((loop) => matchesConditions(loop, conditions))
    .sort((a, b) => (a.loopId < b.loopId ? -1 : 1))
  return canonicalDigest('loop-evidence', [
    ruleDigest,
    matching.map(
      (loop) =>
        `${loop.loopId}:${loop.revision}:${loop.outcome.state}:${loop.outcome.reason}:${
          loop.link?.issueKey ?? ''
        }:${loop.issueId ?? ''}:${loop.summary === null ? 'unreadable' : digestOfPolicy(policyOf(loop.summary))}:${
          loop.summary?.roles.worker.model ?? ''
        }:${loop.taskClass ?? ''}:${loop.risk ?? ''}:${loop.laterProblem ? 1 : 0}:${loop.isGone ? 1 : 0}`
    )
  ])
}

function withPolicy(loops: readonly JudgedLoop[], digest: string): JudgedLoop[] {
  return loops.filter(
    (loop) => loop.summary !== null && digestOfPolicy(policyOf(loop.summary)) === digest
  )
}

export function duplicateLoopIdOf(loops: readonly JudgedLoop[]): string | null {
  const seen = new Set<string>()
  for (const { loopId } of loops) {
    if (seen.has(loopId)) {
      return loopId
    }
    seen.add(loopId)
  }
  return null
}

export const uniqueReasons = (reasons: readonly DecisionReason[]): DecisionReason[] => {
  const seen = new Set<string>()
  return reasons.filter(({ code, subject }) => {
    const key = `${code}:${subject ?? ''}`
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/**
 * Turns comparable loop evidence into an inactive bounded hypothesis, only when the
 * owner asked for it. Every gate that fails is named; nothing is adopted, executed
 * or spent here, and the owner's stored choice is kept rather than overwritten.
 */
export function recommendLoopPolicy(input: LoopRecommendationInput): LoopRecommendationResult {
  const { loops, conditions, requestedBy, isHistoryComplete, withdrawnScopes, now } = input
  const blockers: DecisionReason[] = []
  const block = (code: string, subject: string | null = null): void => {
    blockers.push(decisionReason(code, subject))
  }
  if (requestedBy === null || requestedBy.kind !== 'user') {
    block('loop_recommendation_not_requested')
  }
  const duplicated = duplicateLoopIdOf(loops)
  if (duplicated !== null) {
    block('loop_duplicate_identity', duplicated)
  }
  if (!isHistoryComplete) {
    block('loop_history_incomplete')
  }
  const { model, taskClass, risk } = conditions
  let aheadDigest: string | null = null
  let ahead: ReturnType<typeof compareLoops>['groups'][number]['policies'][number] | null = null
  let group: ReturnType<typeof compareLoops>['groups'][number] | null = null
  if (model === null || taskClass === null || risk === null) {
    block('loop_cohort_incomplete')
  } else {
    group =
      compareLoops(loops).groups.find((candidate) =>
        sameConditions(candidate.conditions, conditions)
      ) ?? null
    if (group === null) {
      block('loop_cohort_not_found', `${taskClass}:${risk}:${model}`)
    } else if (group.state === 'too-few') {
      block('loop_evidence_below_minimum', taskClass)
    } else if (group.state === 'no-clear-difference') {
      block('loop_no_clear_difference', taskClass)
    } else if (group.ahead !== null) {
      aheadDigest = digestOfPolicy(group.ahead)
      ahead = group.policies.find((policy) => digestOfPolicy(policy.policy) === aheadDigest) ?? null
      if (ahead === null || !ahead.isEnough) {
        block('loop_evidence_below_minimum', taskClass)
        ahead = null
        aheadDigest = null
      }
    }
  }
  if (ahead !== null && aheadDigest !== null) {
    const own = withPolicy(
      loops.filter((loop) => matchesConditions(loop, conditions)),
      aheadDigest
    )
    const late = own.filter(({ laterProblem }) => laterProblem)
    if (late.length > 0) {
      block('loop_late_regression', String(late.length))
    }
    // Both setups' attempts count: the same issue or family twice anywhere in the
    // cohort means the comparison was never between independent loops.
    blockers.push(
      ...independenceReasons(
        loops.filter((loop) => matchesConditions(loop, conditions)),
        input.familyOf
      )
    )
    if (withdrawnScopes.includes(loopRecommendationScope(conditions, aheadDigest))) {
      block('loop_policy_withdrawn', aheadDigest)
    }
    if (input.selectedPolicyDigest !== null && input.selectedPolicyDigest !== aheadDigest) {
      block('loop_selection_already_chosen', input.selectedPolicyDigest)
    }
  }
  if (
    blockers.length > 0 ||
    ahead === null ||
    aheadDigest === null ||
    group === null ||
    requestedBy === null ||
    requestedBy.kind !== 'user'
  ) {
    return {
      ok: false,
      reasons: uniqueReasons(
        blockers.length > 0
          ? blockers
          : [decisionReason('loop_no_clear_difference', conditions.taskClass)]
      )
    }
  }
  const measure = (policy: (typeof group.policies)[number]) => ({
    policyDigest: digestOfPolicy(policy.policy),
    loops: policy.loops,
    confirmed: policy.confirmed,
    failed: policy.failed,
    unknown: policy.unknown,
    uncounted: policy.uncounted,
    share: policy.share
  })
  return {
    ok: true,
    recommendation: {
      version: 1,
      kind: 'bounded-hypothesis',
      isActive: false,
      isRecommendationOnly: true,
      adoption: 'none',
      projectKey: input.projectKey,
      conditions,
      policy: ahead.policy,
      policyDigest: aheadDigest,
      keptPolicyDigest: input.selectedPolicyDigest,
      evidence: {
        ...measure(ahead),
        digest: evidenceDigestOf(loops, conditions, input.ruleDigest),
        familyDigest: input.familyDigest,
        ruleDigest: input.ruleDigest,
        minimum: LOOP_MINIMUM
      },
      alternatives: group.policies
        .filter((policy) => policy.isEnough && digestOfPolicy(policy.policy) !== aheadDigest)
        .map(measure),
      binding: {
        kind: 'unsupported',
        executable: false,
        reason: 'loop_policy_not_pipeline_candidate'
      },
      requestedBy,
      decidedAt: now,
      reasons: [
        decisionReason('loop_evidence_qualified', aheadDigest),
        decisionReason('loop_policy_not_pipeline_candidate', conditions.taskClass)
      ]
    }
  }
}

export type LoopRevalidation =
  | { ok: true }
  | { ok: false; fallbackDigest: string | null; reasons: DecisionReason[] }

/**
 * Whether a stored hypothesis still describes the loops it was built from, under the
 * sharing, families, rule and stored choice in force now. Any drift — in the cohort,
 * the links, the model, the setup or the owner's choice — a late regression or a
 * withdrawal invalidates it; the fallback is the owner's current stored choice
 * for this cohort, never the choice snapshot the record was created under.
 */
export function revalidateLoopRecommendation(
  recommendation: LoopRecommendation,
  input: {
    loops: readonly JudgedLoop[]
    isHistoryComplete: boolean
    familyOf: ReadonlyMap<string, string>
    familyDigest: string | null
    ruleDigest: string | null
    /** Recommendation scopes (conditions + policy) explicitly withdrawn. */
    withdrawnScopes: readonly string[]
    /** The owner's current stored choice for this cohort. */
    selectedPolicyDigest: string | null
    /** This cohort's loops, grouped once by the caller. The full history otherwise. */
    cohortLoops?: readonly JudgedLoop[]
    /** The duplicated loop identity in the full history, computed once by the caller. */
    duplicatedLoopId?: string | null
  }
): LoopRevalidation {
  const { policyDigest, conditions } = recommendation
  const reasons: DecisionReason[] = []
  const block = (code: string, subject: string | null = null): void => {
    reasons.push(decisionReason(code, subject))
  }
  if (digestOfPolicy(recommendation.policy) !== policyDigest) {
    block('loop_policy_changed', policyDigest)
  }
  if (input.withdrawnScopes.includes(loopRecommendationScope(conditions, policyDigest))) {
    block('loop_policy_withdrawn', policyDigest)
  }
  if (input.selectedPolicyDigest !== null && input.selectedPolicyDigest !== policyDigest) {
    block('loop_selection_already_chosen', input.selectedPolicyDigest)
  }
  if (!input.isHistoryComplete) {
    block('loop_history_incomplete')
  }
  const duplicated =
    input.duplicatedLoopId !== undefined ? input.duplicatedLoopId : duplicateLoopIdOf(input.loops)
  if (duplicated !== null) {
    block('loop_duplicate_identity', duplicated)
  }
  const matching =
    input.cohortLoops ?? input.loops.filter((loop) => matchesConditions(loop, conditions))
  const own = withPolicy(matching, policyDigest)
  const late = own.filter(({ laterProblem }) => laterProblem)
  if (late.length > 0) {
    block('loop_late_regression', String(late.length))
  }
  reasons.push(...independenceReasons(matching, input.familyOf))
  if (input.familyDigest !== recommendation.evidence.familyDigest) {
    block('loop_family_changed', policyDigest)
  }
  if (input.ruleDigest !== recommendation.evidence.ruleDigest) {
    block('loop_rule_changed', policyDigest)
  }
  if (evidenceDigestOf(matching, conditions, input.ruleDigest) !== recommendation.evidence.digest) {
    block('loop_evidence_changed', policyDigest)
  }
  return reasons.length === 0
    ? { ok: true }
    : { ok: false, fallbackDigest: input.selectedPolicyDigest, reasons: uniqueReasons(reasons) }
}
