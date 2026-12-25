import {
  compareCandidates,
  selectCandidate,
  type CandidateRow,
  type ComparisonCandidate,
  type ObjectiveComparison
} from '@quirky/plugin-sdk/objective-comparison'
import { z } from 'zod'
import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  measuredEffectSchema,
  toComparisonCandidate,
  type EvaluationVerdict
} from '../evidence/evaluation-verdict'
import {
  cohortKey,
  comparisonBasis,
  configurationDigest,
  configurationRefSchema,
  decisionReason,
  decisionReasonSchema,
  epochMsSchema,
  metricDefinitionSchema,
  revisionRefSchema,
  MIXED_COHORT_VALUE,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  toSdkMetric,
  type DecisionReason,
  type RevisionRef
} from '../evidence/evidence-records'
import {
  availabilityProblems,
  eligibilityProblems,
  routeEnvironmentSchema,
  routeSchema,
  safetyProblems,
  type ApprovedRoute,
  type RouteEnvironment,
  type RouteRecord
} from './approved-route'

const wholeAmount = z.number().int().positive()
const values = z.array(tokenSchema).min(1).max(32)

export const selectionRuleSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  revision: wholeAmount,
  projectKey: z.string().min(1).max(512),
  /** Null matches any known value. A signal must have one of the listed values. */
  when: z.strictObject({
    taskClasses: values.nullable(),
    risks: values.nullable(),
    signals: z.record(tokenSchema, values)
  }),
  /** Configuration digests. */
  targets: z.array(sha256Schema).min(1).max(8),
  comparison: z.strictObject({
    metrics: z.array(metricDefinitionSchema).min(1).max(16),
    constraints: z.array(tokenSchema).min(1).max(32),
    /** The project's preference among routes that meet every limit, most important first. */
    order: z.array(tokenSchema).max(16)
  }),
  minimumUnits: wholeAmount,
  minimumFollowUpMs: z.number().int().nonnegative(),
  expiresAt: epochMsSchema,
  rollbackTarget: configurationRefSchema,
  provenance: z.array(tokenSchema).min(1).max(64)
})

export const routingTaskSchema = z.strictObject({
  taskId: tokenSchema,
  cohort: taskCohortSchema,
  signals: z.array(
    z.strictObject({ name: tokenSchema, value: tokenSchema, knownAt: epochMsSchema })
  ),
  decidedAt: epochMsSchema
})

export const routeDecisionSchema = z.strictObject({
  version: z.literal(1),
  taskId: tokenSchema,
  kind: z.enum(['user-choice', 'rule', 'default', 'pause']),
  /** False means show it only: the task keeps whatever ordinary selection gives it. */
  apply: z.boolean(),
  configuration: configurationRefSchema.nullable(),
  /** The exact text of the rule, not only its number. */
  rule: revisionRefSchema.nullable(),
  rollbackTarget: configurationRefSchema.nullable(),
  alternative: configurationRefSchema.nullable(),
  considered: z.array(
    z.strictObject({
      configurationDigest: sha256Schema,
      status: z.enum([
        'selected',
        'alternative',
        'dominated',
        'below-requirements',
        'uncertain',
        'not-eligible'
      ]),
      units: z.number().int().nonnegative().nullable(),
      observedRuns: z.number().int().nonnegative().nullable(),
      /** Against the baseline of its own experiment. */
      effects: z.record(tokenSchema, measuredEffectSchema),
      reasons: z.array(decisionReasonSchema)
    })
  ),
  reasons: z.array(decisionReasonSchema),
  evidenceIds: z.array(tokenSchema)
})

export type SelectionRule = z.infer<typeof selectionRuleSchema>
export type RoutingTask = z.infer<typeof routingTaskSchema>
export type RouteDecision = z.infer<typeof routeDecisionSchema>
type Considered = RouteDecision['considered'][number]

export const selectorEnvironmentSchema = routeEnvironmentSchema.extend({
  /** The project's approved default. It is never ranked against an approved route. */
  fallback: routeSchema.nullable(),
  userChoice: z
    .strictObject({
      configuration: configurationRefSchema,
      providers: z.array(tokenSchema),
      mandatoryChecks: z.array(tokenSchema)
    })
    .nullable()
})

/** What is known about the project when a task is routed. */
export type SelectorEnvironment = z.infer<typeof selectorEnvironmentSchema>

export type SelectorInput = SelectorEnvironment & {
  rules: readonly SelectionRule[]
  routes: readonly ApprovedRoute[]
  enabled: boolean
  mode: 'recommend' | 'apply'
}

/** Contradictions the schema can't see. A rule with any is never used. */
export function ruleProblems({ comparison, id }: SelectionRule): DecisionReason[] {
  const metricIds = comparison.metrics.map((metric) => metric.id)
  const checks: [boolean, string][] = [
    [new Set(metricIds).size !== metricIds.length, 'metric_repeated'],
    [new Set(comparison.constraints).size !== comparison.constraints.length, 'constraint_repeated'],
    [comparison.order.some((entry) => !metricIds.includes(entry)), 'order_metric_unknown'],
    [
      !comparison.metrics.some(({ category, limit }) => category === 'quality' && limit !== null),
      'quality_floor_missing'
    ]
  ]
  return checks.flatMap(([isProblem, code]) => (isProblem ? [decisionReason(code, id)] : []))
}

function matchesTask({ projectKey, when }: SelectionRule, task: RoutingTask): boolean {
  const { taskClass, risk } = task.cohort
  const known = task.signals.filter(({ knownAt }) => knownAt <= task.decidedAt)
  return (
    projectKey === task.cohort.projectKey &&
    taskClass !== null &&
    risk !== null &&
    (when.taskClasses === null || when.taskClasses.includes(taskClass)) &&
    (when.risks === null || when.risks.includes(risk)) &&
    Object.entries(when.signals).every(([name, accepted]) => {
      const readings = known.filter((signal) => signal.name === name)
      return readings.length > 0 && readings.every(({ value }) => accepted.includes(value))
    })
  )
}

/** Two texts under one revision both stay, so they end as a conflict and not as a coin toss. */
function latestRevisions(rules: readonly SelectionRule[]): SelectionRule[] {
  const isLatest = (rule: SelectionRule): boolean =>
    rules.every(({ id, revision }) => id !== rule.id || revision <= rule.revision)
  const byContent = new Map(rules.filter(isLatest).map((rule) => [canonicalJson(rule), rule]))
  return [...byContent.entries()]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([, rule]) => rule)
}

const effectOf = (rule: SelectionRule): string =>
  canonicalJson([
    rule.targets.toSorted(),
    rule.comparison,
    rule.minimumUnits,
    rule.minimumFollowUpMs,
    configurationDigest(rule.rollbackTarget)
  ])

function findRule(
  rules: readonly SelectionRule[],
  task: RoutingTask,
  now: number
): { rule: SelectionRule | null; reasons: DecisionReason[] } {
  const { taskClass, risk } = task.cohort
  if (cohortKey(task.cohort) === null) {
    return { rule: null, reasons: [decisionReason('task_unknown')] }
  }
  if (taskClass === MIXED_COHORT_VALUE || risk === MIXED_COHORT_VALUE) {
    return { rule: null, reasons: [decisionReason('task_not_specific')] }
  }
  const late = task.signals
    .filter(({ knownAt }) => knownAt > task.decidedAt)
    .map(({ name }) => decisionReason('signal_after_decision', name))
  const matching = latestRevisions(rules).filter((rule) => matchesTask(rule, task))
  const expired = matching
    .filter(({ expiresAt }) => expiresAt <= now)
    .map(({ id }) => decisionReason('rule_expired', id))
  const [first, ...rest] = matching.filter(({ expiresAt }) => expiresAt > now)
  if (!first) {
    return { rule: null, reasons: [decisionReason('no_matching_rule'), ...expired, ...late] }
  }
  if (rest.some((rule) => effectOf(rule) !== effectOf(first))) {
    const conflicts = [first, ...rest].map(({ id }) => decisionReason('rules_conflict', id))
    return { rule: null, reasons: [...conflicts, ...late] }
  }
  const invalid = ruleProblems(first)
  return invalid.length > 0
    ? { rule: null, reasons: [decisionReason('rule_invalid', first.id), ...invalid] }
    : { rule: first, reasons: [...expired, ...late] }
}

const ruleRef = (rule: SelectionRule): RevisionRef => ({
  id: rule.id,
  revision: rule.revision,
  digest: canonicalDigest('selection-rule', rule)
})

type EligibleRoute = { digest: string; route: ApprovedRoute; verdict: EvaluationVerdict }

const considered = (
  digest: string,
  route: ApprovedRoute | null,
  status: Considered['status'],
  reasons: DecisionReason[]
): Considered => ({
  configurationDigest: digest,
  status,
  units: route?.verdict?.coverage.units ?? null,
  observedRuns: route?.observedRuns ?? null,
  effects: route?.verdict?.effects ?? {},
  reasons
})

function sortTargets(
  rule: SelectionRule,
  task: RoutingTask,
  input: SelectorInput
): { eligible: EligibleRoute[]; excluded: Considered[] } {
  const key = cohortKey(task.cohort)
  const eligible: EligibleRoute[] = []
  const excluded: Considered[] = []
  for (const digest of [...new Set(rule.targets)].sort()) {
    const routes = input.routes.filter(
      ({ configuration, cohort }) =>
        configurationDigest(configuration) === digest && cohortKey(cohort) === key
    )
    const route = routes[0] ?? null
    const problems =
      route === null
        ? [decisionReason('not_approved', digest)]
        : routes.length > 1
          ? [decisionReason('route_ambiguous', digest)]
          : eligibilityProblems({
              route,
              cohort: task.cohort,
              metrics: rule.comparison.metrics,
              minimumUnits: rule.minimumUnits,
              minimumFollowUpMs: rule.minimumFollowUpMs,
              environment: input
            })
    if (route?.verdict && problems.length === 0) {
      eligible.push({ digest, route, verdict: route.verdict })
    } else {
      excluded.push(considered(digest, route, 'not-eligible', problems))
    }
  }
  return { eligible, excluded }
}

const STATUS_BY_STANDING: Record<CandidateRow['standing'], Considered['status']> = {
  frontier: 'alternative',
  dominated: 'dominated',
  infeasible: 'below-requirements',
  inconclusive: 'uncertain',
  'not-comparable': 'uncertain',
  withdrawn: 'not-eligible',
  unreadable: 'not-eligible'
}

type Ranking = {
  selected: ApprovedRoute | null
  alternative: ApprovedRoute | null
  considered: Considered[]
  reason: DecisionReason
}

/** Results are only comparable on one dataset, scorer, environment and set of providers. */
function rankRoutes(
  rule: SelectionRule,
  eligible: readonly EligibleRoute[],
  incumbentId: string | null
): Ranking {
  const [first] = eligible
  if (!first) {
    return {
      selected: null,
      alternative: null,
      considered: [],
      reason: decisionReason('no_eligible_route', rule.id)
    }
  }
  const basis = comparisonBasis(first.verdict.basis)
  const hasOneBasis = eligible.every(
    ({ verdict }) => canonicalJson(comparisonBasis(verdict.basis)) === canonicalJson(basis)
  )
  const comparison: ObjectiveComparison = {
    version: 1,
    id: rule.id,
    revision: String(rule.revision),
    basis: Object.fromEntries(
      Object.entries(basis).flatMap(([key, value]) => (value === null ? [] : [[key, value]]))
    ),
    constraints: rule.comparison.constraints,
    metrics: rule.comparison.metrics.map(toSdkMetric),
    uncertainty: 'supported-only'
  }
  const candidates = eligible.map(({ verdict }) =>
    toComparisonCandidate(verdict, 'candidate', null)
  )
  const pick = (entries: ComparisonCandidate[]) =>
    selectCandidate(comparison, entries, {
      mode: 'order',
      order: rule.comparison.order,
      chosenId: null,
      incumbentId
    })
  const choice = hasOneBasis
    ? pick(candidates)
    : ({ kind: 'none', reason: 'results_not_comparable' } as const)
  const selectedId = choice.kind === 'selected' ? choice.id : null
  const second = selectedId === null ? null : pick(candidates.filter(({ id }) => id !== selectedId))
  const routeOf = (id: string | null): ApprovedRoute | null =>
    eligible.find(({ digest }) => digest === id)?.route ?? null
  const { rows } = compareCandidates(comparison, candidates)
  return {
    selected: routeOf(selectedId),
    alternative: routeOf(second?.kind === 'selected' ? second.id : null),
    considered: eligible.map(({ digest, route, verdict }) => {
      const row = rows.find(({ id }) => id === digest)
      const isSelected = digest === selectedId
      const status = row ? STATUS_BY_STANDING[row.standing] : 'uncertain'
      const reasons = [
        ...(row?.reasons ?? []).map(({ code, subject }) =>
          decisionReason(code, subject, [verdict.id])
        ),
        ...(row?.uncertainAgainst ?? []).map((id) =>
          decisionReason('uncertain_against', id, [verdict.id])
        ),
        ...(status === 'alternative' && !isSelected && selectedId !== null
          ? [decisionReason('not_preferred', selectedId, [verdict.id])]
          : [])
      ]
      return considered(digest, route, isSelected ? 'selected' : status, reasons)
    }),
    reason: decisionReason(choice.reason, rule.id)
  }
}

function fallbackProblems(
  fallback: RouteRecord | null,
  task: RoutingTask,
  environment: RouteEnvironment
): DecisionReason[] {
  return fallback === null
    ? [decisionReason('default_missing')]
    : [
        ...(fallback.cohort.projectKey === task.cohort.projectKey
          ? []
          : [decisionReason('default_other_project', fallback.cohort.projectKey)]),
        ...availabilityProblems(fallback, environment)
      ]
}

/** Deterministic and read-only. It can't start a run, a search or a change to the live selection. */
export function selectRoute(task: RoutingTask, input: SelectorInput): RouteDecision {
  const { fallback, userChoice, enabled } = input
  const isApplied = enabled && input.mode === 'apply'
  const decide = (
    decision: Pick<RouteDecision, 'kind' | 'apply' | 'configuration' | 'reasons'> &
      Partial<Pick<RouteDecision, 'rule' | 'rollbackTarget' | 'alternative' | 'considered'>>
  ): RouteDecision => {
    const rows = decision.considered ?? []
    return {
      version: 1,
      taskId: task.taskId,
      rule: null,
      rollbackTarget: null,
      alternative: null,
      ...decision,
      considered: rows,
      evidenceIds: [
        ...new Set(
          [...decision.reasons, ...rows.flatMap(({ reasons }) => reasons)].flatMap(
            ({ evidenceIds }) => evidenceIds
          )
        )
      ]
    }
  }
  if (userChoice) {
    const problems = safetyProblems(userChoice, input)
    return decide({
      kind: problems.length > 0 ? 'pause' : 'user-choice',
      apply: true,
      configuration: problems.length > 0 ? null : userChoice.configuration,
      reasons: [decisionReason('user_choice'), ...problems]
    })
  }
  const fallBack = (
    reasons: DecisionReason[],
    rows: Considered[] = [],
    rule: SelectionRule | null = null
  ): RouteDecision => {
    const problems = fallbackProblems(fallback, task, input)
    return decide({
      kind: problems.length > 0 ? 'pause' : 'default',
      apply: isApplied,
      configuration: problems.length > 0 ? null : (fallback?.configuration ?? null),
      rule: rule && ruleRef(rule),
      considered: rows,
      reasons: [...reasons, ...problems]
    })
  }
  if (!enabled) {
    return fallBack([decisionReason('selector_disabled')])
  }
  const { rule, reasons } = findRule(input.rules, task, input.now)
  if (!rule) {
    return fallBack(reasons)
  }
  const { eligible, excluded } = sortTargets(rule, task, input)
  const incumbentId = fallback && configurationDigest(fallback.configuration)
  const ranking = rankRoutes(rule, eligible, incumbentId)
  const rows = [...ranking.considered, ...excluded]
  if (!ranking.selected) {
    return fallBack([ranking.reason, ...reasons], rows, rule)
  }
  const evidence = ranking.selected.verdict ? [ranking.selected.verdict.id] : []
  return decide({
    kind: 'rule',
    apply: isApplied,
    configuration: ranking.selected.configuration,
    rule: ruleRef(rule),
    rollbackTarget: rule.rollbackTarget,
    alternative: ranking.alternative?.configuration ?? null,
    considered: rows,
    reasons: [{ ...ranking.reason, evidenceIds: evidence }, ...reasons]
  })
}

/** Always recommendation-only, whatever mode the selector is in. */
export function previewRoutes(
  tasks: readonly RoutingTask[],
  input: SelectorInput
): { decisions: RouteDecision[]; byKind: Record<RouteDecision['kind'], number> } {
  const decisions = tasks.map((task) =>
    selectRoute(task, { ...input, userChoice: null, mode: 'recommend' })
  )
  const byKind = { 'user-choice': 0, rule: 0, default: 0, pause: 0 }
  for (const { kind } of decisions) {
    byKind[kind] += 1
  }
  return { decisions, byKind }
}
