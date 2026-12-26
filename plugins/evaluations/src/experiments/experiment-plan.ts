import { compareCandidates } from '@quirky/plugin-sdk/objective-comparison'
import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  candidateRefSchema,
  cohortKey,
  comparisonBasis,
  configurationDigest,
  COST_UNIT,
  decisionReason,
  epochMsSchema,
  evidenceBasisSchema,
  metricDefinitionSchema,
  MIXED_COHORT_VALUE,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  toSdkMetric,
  type DecisionReason,
  type EvaluationMetric,
  type TaskCohort
} from '../evidence/evidence-records'
import { trialOriginSchema } from '../evidence/evaluation-verdict'
import {
  smallestShownSaving,
  unitsToRuleOutLoss,
  type ValueBounds
} from '../evidence/mean-interval'

export const BUDGET_AMOUNTS = ['costMicros', 'activeMs'] as const
/** Each step rereads and saves the whole experiment, which takes up to about 100 ms at this size. */
const TRIAL_LIMIT = 800

const wholeAmount = z.number().int().positive()
const amountOrZero = z.number().int().nonnegative()

const experimentArmSchema = z.strictObject({
  armId: tokenSchema,
  candidate: candidateRefSchema,
  /** What follows a failed check in a repair experiment. Null in every other experiment. */
  strategy: z.enum(['persistent', 'fresh', 'adaptive']).nullable(),
  reviewerIds: z.array(tokenSchema).max(16)
})

const plannedCaseSchema = z.strictObject({
  caseId: tokenSchema,
  /** The independent unit. Cases made from one issue share it. */
  familyId: tokenSchema,
  contentDigest: sha256Schema,
  inputDigest: sha256Schema,
  /** Pinned upstream handoff that a stage starts from. */
  handoffDigest: sha256Schema.nullable(),
  cohort: taskCohortSchema,
  /** Such as `defect`, `clean-control` or `stalled`. */
  kind: tokenSchema
})

const plannedMetricSchema = z.strictObject({
  definition: metricDefinitionSchema,
  role: z.enum(['primary', 'guardrail', 'observed']),
  /** Null covers every case. */
  caseKinds: z.array(tokenSchema).min(1).max(32).nullable(),
  /** What a timed-out or failed trial scores. Null uses whatever was measured. */
  failureValue: z.number().nullable()
})

const groupLimitsSchema = z.strictObject({
  costMicros: wholeAmount,
  activeMs: wholeAmount,
  concurrency: wholeAmount
})

/** What one trial may use. */
export const trialLimitsSchema = z.strictObject({
  currency: z.literal('USD'),
  costMicros: wholeAmount,
  activeMs: wholeAmount,
  trialTimeoutMs: wholeAmount,
  maximumRepairs: amountOrZero
})

const experimentPlanSchema = z.strictObject({
  version: z.literal(1),
  experimentId: tokenSchema,
  scope: z.enum(['reviewer', 'stage', 'pipeline']),
  stageId: tokenSchema.nullable(),
  nature: z.enum(['measured', 'simulated']),
  origin: trialOriginSchema,
  author: actorSchema,
  intendedChange: z.string().min(1).max(4096),
  /** Model, effort, tools and everything else that every arm has in common. */
  sharedSettings: sha256Schema,
  basis: evidenceBasisSchema,
  shortlistDigest: sha256Schema.nullable(),
  baseline: experimentArmSchema,
  candidates: z.array(experimentArmSchema).min(1).max(8),
  cases: z.array(plannedCaseSchema).min(1).max(500),
  metrics: z.array(plannedMetricSchema).min(1).max(16),
  constraints: z.array(tokenSchema).min(1).max(32),
  repetitions: wholeAmount.max(20),
  confidence: z.number().min(0.8).max(0.999),
  seed: z.string().min(1).max(256),
  maximumRepairs: amountOrZero.max(100),
  minimumEvidence: z.strictObject({
    units: wholeAmount,
    unitsByKind: z.record(tokenSchema, wholeAmount),
    maximumOmittedShare: z.number().min(0).max(1)
  }),
  limits: z.strictObject({
    /** Of every amount here, and the one that `COST_UNIT` counts. */
    currency: z.literal('USD'),
    experiment: groupLimitsSchema,
    perArm: groupLimitsSchema,
    perTrial: z.strictObject({ costMicros: wholeAmount, activeMs: wholeAmount }),
    strict: z.array(z.enum(BUDGET_AMOUNTS)).max(2),
    finalReserve: z.strictObject({ costMicros: amountOrZero, activeMs: amountOrZero }),
    /** `enforced` needs a launcher that declares it: the runner only looks now and then. */
    bounds: z.enum(['enforced', 'estimate']),
    deadlineAt: epochMsSchema.nullable()
  }),
  trialTimeoutMs: wholeAmount,
  stopArmAfterViolations: wholeAmount
})

export type ExperimentPlan = z.infer<typeof experimentPlanSchema>
export type ExperimentArm = z.infer<typeof experimentArmSchema>
export type RepairStrategy = NonNullable<ExperimentArm['strategy']>
export type PlannedCase = z.infer<typeof plannedCaseSchema>
export type PlannedMetric = z.infer<typeof plannedMetricSchema>
export type FrozenPlan = { plan: ExperimentPlan; digest: string; advisories: DecisionReason[] }
type TrialLimits = z.infer<typeof trialLimitsSchema>
type FreezeResult = { ok: true; frozen: FrozenPlan } | { ok: false; reasons: DecisionReason[] }

export function experimentArms(plan: ExperimentPlan): ExperimentArm[] {
  return [plan.baseline, ...plan.candidates]
}

export function trialLimits({
  limits,
  trialTimeoutMs,
  maximumRepairs
}: ExperimentPlan): TrialLimits {
  const { currency, perTrial } = limits
  return { currency, ...perTrial, trialTimeoutMs, maximumRepairs }
}

export function coversCase({ caseKinds }: PlannedMetric, { kind }: PlannedCase): boolean {
  return caseKinds === null || caseKinds.includes(kind)
}

export function isLedgerCost({ category, unit }: EvaluationMetric): boolean {
  return category === 'cost' && unit === COST_UNIT
}

/**
 * What one trial can measure. Money and run time are capped only by a limit the launcher enforces,
 * whatever range the metric states. A run-time metric must use the clock that limit stops.
 */
export function trialBounds(
  { limits: { perTrial, bounds } }: Pick<ExperimentPlan, 'limits'>,
  metric: EvaluationMetric
): ValueBounds {
  const { category, unit, range } = metric
  const cap = isLedgerCost(metric)
    ? perTrial.costMicros
    : category === 'latency' && unit === 'ms'
      ? perTrial.activeMs
      : null
  return cap === null
    ? (range ?? { min: 0, max: null })
    : { min: 0, max: bounds === 'enforced' ? cap : null }
}

/** The rules the shared comparison judges every candidate by. */
export function planComparison(plan: ExperimentPlan, digest: string) {
  return {
    version: 1,
    id: plan.experimentId,
    revision: digest,
    basis: comparisonBasis(plan.basis),
    constraints: plan.constraints,
    metrics: plan.metrics
      .filter(({ role }) => role !== 'observed')
      .map(({ definition }) => toSdkMetric(definition)),
    uncertainty: 'supported-only'
  }
}

/** The error allowed at each end of an interval, shared out over the candidates. */
export function comparisonTail({ confidence, candidates }: ExperimentPlan): number {
  return (1 - confidence) / 2 / candidates.length
}

function repeated(values: readonly string[]): string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))]
}

function isInCohort(target: TaskCohort, cohort: TaskCohort): boolean {
  return (['projectKey', 'taskClass', 'risk'] as const).every(
    (dimension) =>
      target[dimension] === MIXED_COHORT_VALUE || target[dimension] === cohort[dimension]
  )
}

function each(code: string, subjects: readonly string[]): DecisionReason[] {
  return subjects.map((subject) => decisionReason(code, subject))
}

function when(isProblem: boolean, code: string, subject: string | null = null): DecisionReason[] {
  return isProblem ? [decisionReason(code, subject)] : []
}

function basisProblems({ basis, candidates, shortlistDigest }: ExperimentPlan): DecisionReason[] {
  const isHoldout = basis.partition === 'holdout'
  return [
    ...each(
      'basis_unrecorded',
      (['dataset', 'environment', 'providers'] as const).filter((key) => basis[key] === null)
    ),
    ...when(cohortKey(basis.cohort) === null, 'cohort_unknown'),
    ...when(basis.partition === 'live', 'partition_not_replayable', basis.partition),
    ...when(isHoldout && candidates.length > 1, 'holdout_needs_one_candidate'),
    ...when(isHoldout && shortlistDigest === null, 'holdout_needs_shortlist')
  ]
}

function caseProblems({ basis, cases, scope, stageId }: ExperimentPlan): DecisionReason[] {
  const caseIds = (isProblem: (entry: PlannedCase) => boolean): string[] =>
    cases.filter(isProblem).map(({ caseId }) => caseId)
  return [
    ...each('case_repeated', repeated(cases.map(({ caseId }) => caseId))),
    ...each('case_content_repeated', repeated(cases.map(({ contentDigest }) => contentDigest))),
    ...each(
      'case_outside_cohort',
      caseIds(({ cohort }) => !isInCohort(basis.cohort, cohort))
    ),
    ...when(scope === 'stage' && stageId === null, 'stage_missing'),
    ...when(scope === 'pipeline' && stageId !== null, 'stage_unexpected', stageId),
    ...(scope === 'stage'
      ? each(
          'handoff_missing',
          caseIds(({ handoffDigest }) => handoffDigest === null)
        )
      : []),
    ...(scope === 'pipeline'
      ? each(
          'handoff_unexpected',
          caseIds(({ handoffDigest }) => handoffDigest !== null)
        )
      : [])
  ]
}

function metricProblems(plan: ExperimentPlan) {
  const { metrics, cases, minimumEvidence } = plan
  const primary = metrics.filter(({ role }) => role === 'primary')
  const deciding = metrics.filter(({ role }) => role !== 'observed')
  const unguarded = cases.filter(
    (entry) =>
      !deciding.some(
        (metric) => metric.definition.category === 'quality' && coversCase(metric, entry)
      )
  )
  const kinds = new Set(cases.map(({ kind }) => kind))
  const named = [
    ...metrics.flatMap(({ caseKinds }) => caseKinds ?? []),
    ...Object.keys(minimumEvidence.unitsByKind)
  ]
  const isWorst = ({ definition, failureValue }: PlannedMetric): boolean => {
    const { min, max } = trialBounds(plan, definition)
    const worst = definition.direction === 'maximize' ? min : max
    return failureValue === null || worst === null || failureValue === worst
  }
  return [
    ...when(primary.length !== 1, 'one_primary_metric_required', String(primary.length)),
    // a regression on these cases would show in no metric that can block the candidate
    ...each('case_kind_without_quality_metric', [...new Set(unguarded.map(({ kind }) => kind))]),
    ...each(
      'tolerance_covers_range',
      deciding
        .filter(
          ({ definition: { range, tolerance } }) => range && tolerance >= range.max - range.min
        )
        .map(({ definition }) => definition.id)
    ),
    ...each('metric_repeated', repeated(metrics.map(({ definition }) => definition.id))),
    ...each('case_kind_unknown', [...new Set(named.filter((kind) => !kinds.has(kind)))]),
    // a better score for a failed trial would count the failure as a win
    ...each(
      'failure_value_not_worst',
      metrics.filter((metric) => !isWorst(metric)).map(({ definition }) => definition.id)
    ),
    ...each(
      'ledger_cost_has_range',
      metrics
        .filter(({ definition }) => isLedgerCost(definition) && definition.range !== null)
        .map(({ definition }) => definition.id)
    )
  ]
}

const sameTokens = (left: readonly string[], right: readonly string[]): boolean => {
  const sorted = (values: readonly string[]): string[] => [...values].sort()
  return JSON.stringify(sorted(left)) === JSON.stringify(sorted(right))
}

function armProblems(plan: ExperimentPlan): DecisionReason[] {
  const arms = experimentArms(plan)
  const digests = arms.map(({ candidate }) => configurationDigest(candidate.configuration))
  const isRepair = arms.some(({ strategy }) => strategy !== null)
  const { baseline, metrics } = plan
  const primary = metrics.find(({ role }) => role === 'primary')
  const baseDefinition = baseline.candidate.configuration.definition
  return [
    ...each('arm_repeated', repeated(arms.map(({ armId }) => armId))),
    ...each(
      'arm_configuration_repeated',
      arms.filter((_, index) => digests.indexOf(digests[index]) !== index).map(({ armId }) => armId)
    ),
    ...(isRepair
      ? [
          ...each(
            'strategy_missing',
            arms.filter(({ strategy }) => strategy === null).map(({ armId }) => armId)
          ),
          ...when(baseline.strategy !== 'persistent', 'baseline_not_persistent', baseline.armId),
          // An adaptive arm without a bound policy would inherit whatever the engine defaults to.
          ...each(
            'adaptive_policy_unbound',
            arms
              .filter(
                ({ strategy, candidate }) =>
                  strategy === 'adaptive' && candidate.configuration.contextPolicy === null
              )
              .map(({ armId }) => armId)
          ),
          ...each(
            'repair_changes_more_than_context',
            arms
              .filter(
                ({ candidate }) =>
                  candidate.configuration.definition.id !== baseDefinition.id ||
                  candidate.configuration.definition.revision !== baseDefinition.revision ||
                  candidate.configuration.definition.digest !== baseDefinition.digest
              )
              .map(({ armId }) => armId)
          ),
          ...each(
            'repair_parent_changed',
            arms
              .filter(({ candidate }) => candidate.parentDigest !== baseline.candidate.parentDigest)
              .map(({ armId }) => armId)
          ),
          ...each(
            'repair_capabilities_changed',
            arms
              .filter(
                ({ candidate }) =>
                  !sameTokens(candidate.capabilities, baseline.candidate.capabilities)
              )
              .map(({ armId }) => armId)
          ),
          ...each(
            'repair_reviewers_changed',
            arms
              .filter(({ reviewerIds }) => !sameTokens(reviewerIds, baseline.reviewerIds))
              .map(({ armId }) => armId)
          ),
          ...when(
            primary?.definition.category !== 'quality' || primary.failureValue === null,
            'repair_primary_ignores_failures',
            primary?.definition.id ?? null
          )
        ]
      : [])
  ]
}

function limitProblems(plan: ExperimentPlan): DecisionReason[] {
  const { experiment, perArm, perTrial, finalReserve, strict, bounds } = plan.limits
  const armCount = experimentArms(plan).length
  const trialCount = plan.cases.length * plan.repetitions * armCount
  return [
    ...when(trialCount > TRIAL_LIMIT, 'too_many_trials', String(trialCount)),
    ...each(
      'limit_below_one_pair',
      BUDGET_AMOUNTS.filter(
        (amount) =>
          perTrial[amount] > perArm[amount] ||
          perTrial[amount] * armCount > experiment[amount] - finalReserve[amount]
      )
    ),
    ...when(strict.length > 0 && bounds !== 'enforced', 'strict_limit_needs_enforced_bounds'),
    ...when(plan.trialTimeoutMs > perTrial.activeMs, 'timeout_exceeds_trial_time')
  ]
}

function planAdvisories(plan: ExperimentPlan): DecisionReason[] {
  const { cases, metrics, minimumEvidence, limits, repetitions } = plan
  const familiesOf = (entries: readonly PlannedCase[]): number =>
    new Set(entries.map(({ familyId }) => familyId)).size
  const tail = comparisonTail(plan)
  const deciding = metrics.filter(({ role }) => role !== 'observed')
  const power = deciding.map((metric) => {
    const { id, category, tolerance } = metric.definition
    const { min, max } = trialBounds(plan, metric.definition)
    const width = min === null || max === null ? null : max - min
    const families = familiesOf(cases.filter((entry) => coversCase(metric, entry)))
    // an amount that is the goal, or may not rise at all, has to show a real saving
    const saving =
      width !== null && category !== 'quality' && (metric.role === 'primary' || tolerance === 0)
        ? smallestShownSaving(families, width, tolerance, tail)
        : undefined
    return {
      id,
      isUncapped: width === null,
      saving: saving ?? null,
      isUnderpowered:
        width !== null &&
        (saving === undefined
          ? families < unitsToRuleOutLoss(tolerance, width, tail)
          : saving === null)
    }
  })
  const perArmTrials = cases.length * repetitions
  const isExploratory =
    familiesOf(cases) < minimumEvidence.units ||
    Object.entries(minimumEvidence.unitsByKind).some(
      ([kind, units]) => familiesOf(cases.filter((entry) => entry.kind === kind)) < units
    )
  return [
    ...each(
      'underpowered',
      power.filter(({ isUnderpowered }) => isUnderpowered).map(({ id }) => id)
    ),
    // without an enforced cap one unseen runaway trial could undo any saving
    ...each(
      'amount_without_enforced_cap',
      power.filter(({ isUncapped }) => isUncapped).map(({ id }) => id)
    ),
    ...each(
      'smallest_saving_shown',
      power.flatMap(({ id, saving }) => (saving === null ? [] : [`${id}:${Math.ceil(saving)}`]))
    ),
    ...when(isExploratory, 'exploratory_sample'),
    ...each(
      'limit_may_end_early',
      BUDGET_AMOUNTS.filter((amount) => {
        const perArm = limits.perTrial[amount] * perArmTrials
        const free = limits.experiment[amount] - limits.finalReserve[amount]
        return perArm > limits.perArm[amount] || perArm * experimentArms(plan).length > free
      })
    )
  ]
}

/** Everything that decides the outcome is fixed here, before the first dispatch. */
export function freezeExperimentPlan(draft: unknown): FreezeResult {
  const parsed = experimentPlanSchema.safeParse(draft)
  if (!parsed.success) {
    const paths = parsed.error.issues.map(({ path }) => path.join('.'))
    return { ok: false, reasons: each('plan_malformed', [...new Set(paths)]) }
  }
  const { basis } = parsed.data
  const resourceLimits = canonicalDigest('trial-limits', trialLimits(parsed.data))
  const plan = { ...parsed.data, basis: { ...basis, resourceLimits } }
  const reasons = [
    ...when(
      basis.resourceLimits !== null && basis.resourceLimits !== resourceLimits,
      'resource_limits_mismatch'
    ),
    ...basisProblems(plan),
    ...caseProblems(plan),
    ...metricProblems(plan),
    ...armProblems(plan),
    ...limitProblems(plan)
  ]
  if (reasons.length > 0) {
    return { ok: false, reasons }
  }
  const digest = canonicalDigest('experiment-plan', plan)
  // asked now, because at the end every trial would already be paid for
  const { status, reason } = compareCandidates(planComparison(plan, digest), [])
  return status === 'unreadable'
    ? { ok: false, reasons: [decisionReason('comparison_unreadable', reason)] }
    : { ok: true, frozen: { plan, digest, advisories: planAdvisories(plan) } }
}

/** For a stored plan. A plan that no longer matches its digest is a different experiment. */
export function reopenFrozenPlan(plan: unknown, digest: string): FreezeResult {
  const result = freezeExperimentPlan(plan)
  return result.ok && result.frozen.digest !== digest
    ? { ok: false, reasons: [decisionReason('plan_changed', result.frozen.plan.experimentId)] }
    : result
}
