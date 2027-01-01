import { z } from 'zod'
import {
  configurationDigest,
  decisionReason,
  decisionReasonSchema,
  epochMsSchema,
  isSameActor,
  sha256Schema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import { RISKS, TASK_CLASSES } from '../outcomes/outcome-rule'
import {
  isSelectionRuleIntact,
  type FrozenSelectionRule,
  type SelectionRule,
  type SelectionTarget
} from './selection-rule'

export const selectionTaskSchema = z.strictObject({
  projectKey: z.string().min(1).max(512),
  taskClass: z.enum(TASK_CLASSES).nullable(),
  risk: z.enum(RISKS).nullable(),
  /** Facts known before assignment, and nothing else. A hint only the outcome knows never belongs here. */
  signals: z.record(tokenSchema, z.string().max(512))
})

export type SelectionTask = z.infer<typeof selectionTaskSchema>

const alternativeSchema = z.strictObject({
  configurationDigest: sha256Schema,
  isApprovedTarget: z.boolean(),
  standing: z.enum(['selected', 'eligible', 'excluded']),
  reasons: z.array(decisionReasonSchema),
  verdictId: tokenSchema.nullable(),
  units: z.number().int().nonnegative(),
  measurements: z.record(tokenSchema, z.number().nullable())
})

/** One recommendation, with the evidence and the road not taken. It applies nothing. */
export const recommendationSchema = z.strictObject({
  version: z.literal(1),
  kind: z.enum(['target', 'default', 'explicit', 'paused']),
  /** The selector recommends only. Applying a route stays with live dispatch elsewhere. */
  isRecommendationOnly: z.literal(true),
  ruleId: tokenSchema.nullable(),
  ruleDigest: sha256Schema.nullable(),
  configurationDigest: sha256Schema.nullable(),
  model: tokenSchema.nullable(),
  scoringDigest: sha256Schema.nullable(),
  /** Where future assignments go back to when this recommendation is not taken. */
  rollbackDigest: sha256Schema,
  reasons: z.array(decisionReasonSchema),
  alternatives: z.array(alternativeSchema),
  eligibleVerdicts: z.number().int().nonnegative(),
  decidedAt: epochMsSchema
})

export type Recommendation = z.infer<typeof recommendationSchema>
type Alternative = z.infer<typeof alternativeSchema>

export type RecommendSelectionInput = {
  rules: readonly FrozenSelectionRule[]
  task: SelectionTask
  verdicts: readonly EvaluationVerdict[]
  /** Provider digest at assignment time. Null when nobody recorded it. */
  providersDigest: string | null
  /** Candidate digests withdrawn since their evidence was taken. */
  withdrawnDigests: readonly string[]
  /** Verdicts that stopped counting, such as after a provider change or an erased case. */
  withdrawnVerdictIds: readonly string[]
  /** A person's explicit choice for this assignment, when they made one. */
  explicitChoiceDigest: string | null
  /** The project's approved default, used when no rule matches or none can recommend. */
  approvedDefault: SelectionTarget
  /** Support for disabling the selector: while false it only ever falls back. */
  isEnabled?: boolean
  now: number
}

const digestOf = (target: SelectionTarget): string =>
  configurationDigest(target.candidate.configuration)

/** Whether a rule's cohort and required pre-run signals match this task. Expiry is not checked here. */
export const matchesSelectionRule = (rule: SelectionRule, task: SelectionTask): boolean =>
  rule.cohort.projectKey === task.projectKey &&
  rule.cohort.taskClass === task.taskClass &&
  rule.cohort.risk === task.risk &&
  rule.requiredSignals.every(({ key, value }) => task.signals[key] === value)

function verdictBlockers(
  rule: SelectionRule,
  target: SelectionTarget,
  targetDigest: string,
  verdict: EvaluationVerdict,
  input: RecommendSelectionInput
): DecisionReason[] {
  const { now, providersDigest, withdrawnDigests, withdrawnVerdictIds } = input
  const { eligibility } = rule
  const blockers: DecisionReason[] = []
  const block = (isBlocked: boolean, code: string, subject: string | null): void => {
    if (isBlocked) {
      blockers.push(decisionReason(code, subject, verdict.evidenceIds))
    }
  }
  block(
    verdict.candidate.configurationDigest !== targetDigest,
    'selection_candidate_mismatch',
    verdict.candidate.configurationDigest
  )
  block(
    verdict.baseline.configurationDigest !== rule.defaultDigest,
    'selection_parent_changed',
    verdict.baseline.configurationDigest
  )
  block(
    verdict.basis.scoring.digest !== target.scoring.digest,
    'selection_scoring_changed',
    verdict.basis.scoring.digest
  )
  const { cohort } = verdict.basis
  block(
    cohort.projectKey !== rule.cohort.projectKey ||
      cohort.taskClass !== rule.cohort.taskClass ||
      cohort.risk !== rule.cohort.risk,
    'selection_cohort_mismatch',
    verdict.id
  )
  block(
    verdict.basis.partition !== 'validation' && verdict.basis.partition !== 'holdout',
    'selection_partition_not_qualified',
    verdict.basis.partition
  )
  // Scripted and recorded scores stay ineligible here, exactly as for live deployment.
  block(verdict.nature !== 'measured', 'evidence_simulated', verdict.id)
  block(verdict.origin !== 'launched', 'evidence_recorded', verdict.id)
  block(verdict.outcome !== 'eligible', 'verdict_not_eligible', verdict.outcome)
  block(
    verdict.coverage.units < eligibility.minimumUnits,
    'sample_below_minimum',
    String(verdict.coverage.units)
  )
  block(
    now < verdict.decidedAt + eligibility.followUpMs,
    'selection_followup_insufficient',
    verdict.id
  )
  block(now > eligibility.expiresAt, 'selection_evidence_expired', verdict.id)
  block(
    isSameActor(verdict.evaluator, rule.author) ||
      isSameActor(verdict.evaluator, rule.approver.actor),
    'selection_evaluator_not_independent',
    verdict.evaluator.id
  )
  block(
    providersDigest !== null &&
      verdict.basis.providers !== null &&
      providersDigest !== verdict.basis.providers,
    'selection_provider_drift',
    verdict.basis.providers
  )
  block(withdrawnDigests.includes(targetDigest), 'selection_candidate_withdrawn', targetDigest)
  block(withdrawnVerdictIds.includes(verdict.id), 'withdrawn', verdict.id)
  // Every required constraint and floor needs a positive pass. Missing is unknown, never a pass.
  for (const id of eligibility.requiredConstraints) {
    block(
      !verdict.candidate.constraints.some((entry) => entry.id === id && entry.status === 'passed'),
      'selection_critical_constraint',
      id
    )
  }
  for (const { metricId, minimum } of eligibility.floors) {
    // A floor is read on the conservative bound: a point value above it with a range below
    // it does not pass, and a missing range never passes at all.
    const value = verdict.candidate.measurements[metricId]?.uncertainty?.low
    block(
      value === undefined || value === null || value < minimum,
      'selection_floor_failed',
      metricId
    )
  }
  return blockers
}

/** The newest qualifying verdict speaks for a target. Ties break on its digest, never on order. */
function representativeOf(verdicts: readonly EvaluationVerdict[]): EvaluationVerdict | null {
  const [first] = [...verdicts].sort(
    (left, right) =>
      right.decidedAt - left.decidedAt ||
      (evaluationVerdictDigest(right) < evaluationVerdictDigest(left) ? -1 : 1)
  )
  return first ?? null
}

function measurementsOf(verdict: EvaluationVerdict | null): Record<string, number | null> {
  if (verdict === null) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(verdict.candidate.measurements).map(([id, measurement]) => [
      id,
      measurement.value
    ])
  )
}

type Ranked = {
  target: SelectionTarget
  digest: string
  verdict: EvaluationVerdict | null
  eligibleVerdicts: number
  preferenceValue: number | null
  preferenceBlocker: DecisionReason | null
}

function preferenceValueOf(
  rule: SelectionRule,
  verdict: EvaluationVerdict
): { value: number | null; blocker: DecisionReason | null } {
  // Preference reads the conservative bound of the range, never the point value: the high
  // bound for cost and time, the low bound for quality. No readable range, no preference.
  const boundOf = (metricId: string, bound: 'low' | 'high'): number | null => {
    const measurement = verdict.candidate.measurements[metricId]
    if (
      measurement === undefined ||
      measurement.value === null ||
      measurement.uncertainty === null
    ) {
      return null
    }
    return measurement.uncertainty[bound]
  }
  if (rule.preference === 'lowest-cost') {
    const value = boundOf('cost', 'high')
    return {
      value,
      blocker:
        value === null
          ? decisionReason('selection_cost_unknown', verdict.id, verdict.evidenceIds)
          : null
    }
  }
  if (rule.preference === 'fastest') {
    const value = boundOf('time', 'high')
    return {
      value,
      blocker:
        value === null
          ? decisionReason('selection_latency_unknown', verdict.id, verdict.evidenceIds)
          : null
    }
  }
  const value = rule.qualityMetricId === null ? null : boundOf(rule.qualityMetricId, 'low')
  return {
    value,
    blocker:
      value === null
        ? decisionReason('selection_quality_unknown', verdict.id, verdict.evidenceIds)
        : null
  }
}

/** Unapproved candidates are excluded before any ranking, however good their numbers look. */
function unapprovedAlternatives(
  rule: SelectionRule,
  input: RecommendSelectionInput
): Alternative[] {
  const approved = new Set([rule.defaultDigest, ...rule.targets.map((target) => digestOf(target))])
  const byDigest = new Map<string, EvaluationVerdict[]>()
  for (const verdict of input.verdicts) {
    const { cohort } = verdict.basis
    const isSameCohort =
      cohort.projectKey === input.task.projectKey &&
      cohort.taskClass === input.task.taskClass &&
      cohort.risk === input.task.risk
    if (!isSameCohort || approved.has(verdict.candidate.configurationDigest)) {
      continue
    }
    const group = byDigest.get(verdict.candidate.configurationDigest) ?? []
    group.push(verdict)
    byDigest.set(verdict.candidate.configurationDigest, group)
  }
  return [...byDigest.entries()]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([digest, verdicts]) => {
      const verdict = representativeOf(verdicts)
      const reasons = [decisionReason('selection_candidate_unapproved', digest)]
      if (verdict !== null && verdict.nature !== 'measured') {
        reasons.push(decisionReason('evidence_simulated', verdict.id, verdict.evidenceIds))
      }
      if (verdict !== null && verdict.origin !== 'launched') {
        reasons.push(decisionReason('evidence_recorded', verdict.id, verdict.evidenceIds))
      }
      return {
        configurationDigest: digest,
        isApprovedTarget: false,
        standing: 'excluded' as const,
        reasons,
        verdictId: verdict?.id ?? null,
        units: verdict?.coverage.units ?? 0,
        measurements: measurementsOf(verdict)
      }
    })
}

function fallbackRecommendation(
  input: RecommendSelectionInput,
  {
    target,
    ruleId,
    ruleDigest,
    reasons,
    alternatives
  }: {
    target: SelectionTarget
    ruleId: string | null
    ruleDigest: string | null
    reasons: DecisionReason[]
    alternatives: Alternative[]
  }
): Recommendation {
  const digest = digestOf(target)
  const isWithdrawn = input.withdrawnDigests.includes(digest)
  return {
    version: 1,
    kind: isWithdrawn ? 'paused' : 'default',
    isRecommendationOnly: true,
    ruleId,
    ruleDigest,
    configurationDigest: isWithdrawn ? null : digest,
    model: isWithdrawn ? null : target.model,
    scoringDigest: isWithdrawn ? null : target.scoring.digest,
    rollbackDigest: digestOf(input.approvedDefault),
    reasons: isWithdrawn
      ? [...reasons, decisionReason('selection_no_safe_route', digest)]
      : reasons,
    alternatives,
    eligibleVerdicts: 0,
    decidedAt: input.now
  }
}

/**
 * Recommend a route for one task from approved rules and measured, launched evidence. The
 * selector only recommends: it applies nothing, starts no search and changes no live
 * selection. Unknown tasks, conflicts, drift and withdrawn candidates fall back to the
 * approved default, or pause when even that default is gone.
 */
export function recommendSelection(input: RecommendSelectionInput): Recommendation {
  const { task, rules, now, approvedDefault, explicitChoiceDigest } = input
  const approvedDefaultDigest = digestOf(approvedDefault)
  if (explicitChoiceDigest !== null) {
    // A withdrawn candidate is gone even when a person names it: fall back, or pause when
    // the approved default is withdrawn too.
    if (input.withdrawnDigests.includes(explicitChoiceDigest)) {
      return fallbackRecommendation(input, {
        target: approvedDefault,
        ruleId: null,
        ruleDigest: null,
        reasons: [decisionReason('selection_candidate_withdrawn', explicitChoiceDigest)],
        alternatives: []
      })
    }
    const known = [
      approvedDefault,
      ...rules.flatMap(({ rule }) => [rule.default, ...rule.targets])
    ].find((target) => digestOf(target) === explicitChoiceDigest)
    return {
      version: 1,
      kind: 'explicit',
      isRecommendationOnly: true,
      ruleId: null,
      ruleDigest: null,
      configurationDigest: explicitChoiceDigest,
      model: known?.model ?? null,
      scoringDigest: known?.scoring.digest ?? null,
      rollbackDigest: approvedDefaultDigest,
      reasons: [decisionReason('selection_explicit_choice', explicitChoiceDigest)],
      alternatives: [],
      eligibleVerdicts: 0,
      decidedAt: now
    }
  }
  if (input.isEnabled === false) {
    return fallbackRecommendation(input, {
      target: approvedDefault,
      ruleId: null,
      ruleDigest: null,
      reasons: [decisionReason('selection_disabled', approvedDefaultDigest)],
      alternatives: []
    })
  }
  const intact = rules.filter(isSelectionRuleIntact)
  const matched = intact.filter(({ rule }) => matchesSelectionRule(rule, task))
  const active = matched.filter(({ rule }) => now <= rule.approver.expiresAt)
  if (matched.length > 0 && active.length === 0) {
    return fallbackRecommendation(input, {
      target: approvedDefault,
      ruleId: null,
      ruleDigest: null,
      reasons: matched.map(({ rule }) => decisionReason('selection_rule_expired', rule.ruleId)),
      alternatives: []
    })
  }
  if (active.length > 1) {
    return fallbackRecommendation(input, {
      target: approvedDefault,
      ruleId: null,
      ruleDigest: null,
      reasons: active.map(({ rule }) => decisionReason('selection_rules_conflict', rule.ruleId)),
      alternatives: []
    })
  }
  const [match] = active
  if (!match) {
    return fallbackRecommendation(input, {
      target: approvedDefault,
      ruleId: null,
      ruleDigest: null,
      reasons: [decisionReason('selection_no_matching_rule', task.projectKey)],
      alternatives: []
    })
  }
  const { rule } = match
  const ranked: Ranked[] = rule.targets.map((target) => {
    const digest = digestOf(target)
    const eligible = input.verdicts.filter(
      (verdict) =>
        verdict.candidate.configurationDigest === digest &&
        verdictBlockers(rule, target, digest, verdict, input).length === 0
    )
    const verdict = representativeOf(eligible)
    const preference =
      verdict === null ? { value: null, blocker: null } : preferenceValueOf(rule, verdict)
    return {
      target,
      digest,
      verdict,
      eligibleVerdicts: eligible.length,
      preferenceValue: preference.value,
      preferenceBlocker: preference.blocker
    }
  })
  const blockedOf = (entry: Ranked): DecisionReason[] => {
    const pool = input.verdicts.filter(
      (verdict) => verdict.candidate.configurationDigest === entry.digest
    )
    const verdict = representativeOf(pool)
    if (pool.length === 0) {
      return [decisionReason('selection_evidence_missing', entry.digest)]
    }
    if (verdict === null) {
      return [decisionReason('selection_evidence_missing', entry.digest)]
    }
    const blockers = verdictBlockers(rule, entry.target, entry.digest, verdict, input)
    return entry.preferenceBlocker === null ? blockers : [...blockers, entry.preferenceBlocker]
  }
  const contenders = ranked.filter(
    (entry) => entry.eligibleVerdicts > 0 && entry.preferenceBlocker === null
  )
  contenders.sort((left, right) => {
    const byPreference =
      rule.preference === 'highest-quality'
        ? (right.preferenceValue ?? 0) - (left.preferenceValue ?? 0)
        : (left.preferenceValue ?? 0) - (right.preferenceValue ?? 0)
    return byPreference === 0 ? (left.digest < right.digest ? -1 : 1) : byPreference
  })
  const [selected] = contenders
  const alternatives: Alternative[] = [
    ...ranked
      .map((entry) => {
        const verdict =
          entry.verdict ??
          representativeOf(
            input.verdicts.filter((item) => item.candidate.configurationDigest === entry.digest)
          )
        const isSelected = selected !== undefined && entry.digest === selected.digest
        const isEligible = contenders.some((item) => item.digest === entry.digest)
        return {
          configurationDigest: entry.digest,
          isApprovedTarget: true,
          standing: isSelected
            ? ('selected' as const)
            : isEligible
              ? ('eligible' as const)
              : ('excluded' as const),
          reasons: isEligible ? [] : blockedOf(entry),
          verdictId: verdict?.id ?? null,
          units: verdict?.coverage.units ?? 0,
          measurements: measurementsOf(verdict)
        }
      })
      .sort((left, right) => (left.configurationDigest < right.configurationDigest ? -1 : 1)),
    ...unapprovedAlternatives(rule, input)
  ]
  if (!selected || selected.verdict === null) {
    const { default: fallback } = rule
    const reasons = ranked.flatMap((entry) => blockedOf(entry))
    const seen = new Set<string>()
    const unique = reasons.filter(({ code, subject }) => {
      const key = `${code}:${subject ?? ''}`
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
    return fallbackRecommendation(input, {
      target: fallback,
      ruleId: rule.ruleId,
      ruleDigest: match.digest,
      reasons: unique,
      alternatives
    })
  }
  return {
    version: 1,
    kind: 'target',
    isRecommendationOnly: true,
    ruleId: rule.ruleId,
    ruleDigest: match.digest,
    configurationDigest: selected.digest,
    model: selected.target.model,
    scoringDigest: selected.target.scoring.digest,
    rollbackDigest: rule.defaultDigest,
    reasons: [
      decisionReason('selection_target_eligible', selected.digest, selected.verdict.evidenceIds),
      decisionReason('selection_preference_applied', rule.preference, [selected.verdict.id])
    ],
    alternatives,
    eligibleVerdicts: selected.eligibleVerdicts,
    decidedAt: now
  }
}

/** Preview the selector on historical tasks. Previewing applies nothing, like recommending. */
export function previewSelection(
  input: Omit<RecommendSelectionInput, 'task'> & { tasks: readonly SelectionTask[] }
): Recommendation[] {
  const { tasks, ...rest } = input
  return tasks.map((task) => recommendSelection({ ...rest, task }))
}
