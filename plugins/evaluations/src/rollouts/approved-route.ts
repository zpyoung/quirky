import { z } from 'zod'
import { evaluationVerdictSchema, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  cohortKey,
  configurationDigest,
  configurationRefSchema,
  decisionReason,
  decisionReasonSchema,
  epochMsSchema,
  taskCohortSchema,
  tokenSchema,
  type DecisionReason,
  type EvaluationMetric,
  type TaskCohort
} from '../evidence/evidence-records'
import type { DeploymentState } from './deployment-state'
import { currentOutcome } from './live-outcome'
import type { Assignment } from './run-assignment'

const count = z.number().int().nonnegative()

export const routeSchema = z
  .strictObject({
    version: z.literal(1),
    configuration: configurationRefSchema,
    cohort: taskCohortSchema,
    deploymentId: tokenSchema,
    status: z.enum(['approved', 'withdrawn', 'suspended']),
    suspension: z
      .strictObject({
        at: epochMsSchema,
        provider: tokenSchema,
        reasons: z.array(decisionReasonSchema).min(1)
      })
      .nullable(),
    /** Paired evidence only. Ordinary history may just reflect easier tasks, so it has none. */
    verdict: evaluationVerdictSchema.nullable(),
    /** For display. */
    observedRuns: count,
    /** Null when nobody recorded how long outcomes were followed. */
    followUpMs: count.nullable(),
    /** Every provider the configuration needs. */
    providers: z.array(tokenSchema).min(1).max(32),
    mandatoryChecks: z.array(tokenSchema).max(64),
    expiresAt: epochMsSchema
  })
  .refine(
    ({ status, suspension }) => (status === 'suspended') === (suspension !== null),
    'suspension_mismatch'
  )

const approvedRouteSchema = routeSchema.brand<'ApprovedRoute'>()

/** What a route says, whoever wrote it. The project's default is one: it needs no deployment. */
export type RouteRecord = z.infer<typeof routeSchema>
/** A configuration that a deployment qualified and promoted for one cohort. */
export type ApprovedRoute = z.infer<typeof approvedRouteSchema>
export type RouteResult =
  | { ok: true; route: ApprovedRoute }
  | { ok: false; reasons: DecisionReason[] }

function parseRoute({ phase, deployment }: DeploymentState, record: unknown): RouteResult {
  if (phase !== 'promoted') {
    return { ok: false, reasons: [decisionReason('deployment_not_promoted', phase)] }
  }
  const parsed = approvedRouteSchema.safeParse(record)
  if (!parsed.success) {
    return { ok: false, reasons: [decisionReason('route_invalid', deployment.id)] }
  }
  const { deploymentId, cohort, configuration, followUpMs } = parsed.data
  const isOwn =
    deploymentId === deployment.id &&
    followUpMs === deployment.followUpMs &&
    cohortKey(cohort) === cohortKey(deployment.cohort) &&
    configurationDigest(configuration) === configurationDigest(deployment.candidate.configuration)
  return isOwn
    ? { ok: true, route: parsed.data }
    : { ok: false, reasons: [decisionReason('route_other_deployment', deploymentId)] }
}

/**
 * The only way to an approved route. Everything that claims approval comes from the deployment.
 * `stored` is its route so far, if any: this can renew one, but not lift a suspension.
 */
export function approveRoute(
  state: DeploymentState,
  terms: Pick<RouteRecord, 'providers' | 'mandatoryChecks' | 'expiresAt'>,
  stored: RouteRecord | null
): RouteResult {
  const earlier = stored && reopenApprovedRoute(stored, state)
  if (earlier && !earlier.ok) {
    return earlier
  }
  if (earlier && earlier.route.status !== 'approved') {
    return {
      ok: false,
      reasons: [decisionReason(`route_${earlier.route.status}`, state.deployment.id)]
    }
  }
  const { deployment, history, assignments, outcomes } = state
  const { providers, mandatoryChecks, expiresAt } = terms
  const started = history.find(({ event }) => event.type === 'start-limited')?.event
  const isReported = ({ arm, runId }: Assignment): boolean =>
    arm === 'candidate' && currentOutcome(outcomes, runId)?.status === 'final'
  return parseRoute(state, {
    version: 1,
    configuration: deployment.candidate.configuration,
    cohort: deployment.cohort,
    deploymentId: deployment.id,
    status: 'approved',
    suspension: null,
    verdict:
      earlier?.route.verdict ??
      (started?.type === 'start-limited' ? started.evidence.verdict : null),
    observedRuns: assignments.filter(isReported).length,
    followUpMs: deployment.followUpMs,
    providers,
    mandatoryChecks,
    expiresAt
  })
}

/** Reads back a stored route. A deployment that was rolled back since no longer vouches for it. */
export function reopenApprovedRoute(stored: unknown, state: DeploymentState): RouteResult {
  return parseRoute(state, stored)
}

export const routeEnvironmentSchema = z.strictObject({
  /** Null when provider state couldn't be read. */
  availableProviders: z.array(tokenSchema).nullable(),
  /** Checks the project always requires. */
  projectChecks: z.array(tokenSchema),
  now: epochMsSchema
})

export type RouteEnvironment = z.infer<typeof routeEnvironmentSchema>

/** Applies to any configuration, including the user's own choice. */
export function safetyProblems(
  { providers, mandatoryChecks }: Pick<ApprovedRoute, 'providers' | 'mandatoryChecks'>,
  { availableProviders, projectChecks }: RouteEnvironment
): DecisionReason[] {
  return [
    ...projectChecks
      .filter((check) => !mandatoryChecks.includes(check))
      .map((check) => decisionReason('project_check_missing', check)),
    ...(availableProviders === null
      ? [decisionReason('provider_status_unknown')]
      : providers
          .filter((provider) => !availableProviders.includes(provider))
          .map((provider) => decisionReason('provider_unavailable', provider)))
  ]
}

/** What rules out an approved route whatever its results are. */
export function availabilityProblems(
  route: RouteRecord,
  environment: RouteEnvironment
): DecisionReason[] {
  const { status, suspension, deploymentId, expiresAt } = route
  return [
    ...(status === 'withdrawn' ? [decisionReason('route_withdrawn', deploymentId)] : []),
    ...(status === 'suspended'
      ? [decisionReason('route_suspended', suspension?.provider ?? deploymentId)]
      : []),
    ...(expiresAt <= environment.now ? [decisionReason('route_expired', deploymentId)] : []),
    ...safetyProblems(route, environment)
  ]
}

/** Whether a verdict is about this configuration and cohort, and good enough to route on. */
export function verdictProblems(
  { configuration, cohort }: Pick<ApprovedRoute, 'configuration' | 'cohort'>,
  verdict: EvaluationVerdict
): DecisionReason[] {
  const { outcome, nature, basis, candidate } = verdict
  const checks: [boolean, string, string | null][] = [
    [
      candidate.configurationDigest !== configurationDigest(configuration),
      'verdict_other_candidate',
      candidate.configurationDigest
    ],
    [cohortKey(basis.cohort) !== cohortKey(cohort), 'verdict_other_cohort', null],
    [outcome !== 'eligible', `verdict_${outcome}`, null],
    [nature !== 'measured', 'evidence_simulated', null],
    [
      basis.partition === 'development' || basis.partition === 'live',
      'partition_not_independent',
      basis.partition
    ]
  ]
  return checks.flatMap(([isProblem, code, subject]) =>
    isProblem ? [decisionReason(code, subject, [verdict.id])] : []
  )
}

/** Applied before any comparison, so nothing here can displace an approved route. */
export function eligibilityProblems(input: {
  route: ApprovedRoute
  cohort: TaskCohort
  metrics: readonly EvaluationMetric[]
  minimumUnits: number
  minimumFollowUpMs: number
  environment: RouteEnvironment
}): DecisionReason[] {
  const { route, metrics, minimumUnits, minimumFollowUpMs } = input
  const { verdict, followUpMs } = route
  const key = cohortKey(input.cohort)
  const problems = [
    ...availabilityProblems(route, input.environment),
    ...(key === null || cohortKey(route.cohort) !== key ? [decisionReason('cohort_mismatch')] : []),
    ...(followUpMs === null || followUpMs < minimumFollowUpMs
      ? [
          decisionReason(
            followUpMs === null ? 'follow_up_unknown' : 'follow_up_short',
            followUpMs === null ? null : String(followUpMs)
          )
        ]
      : [])
  ]
  if (verdict === null) {
    return [...problems, decisionReason('no_paired_evidence', String(route.observedRuns))]
  }
  const incomplete = metrics.filter(({ id }) => {
    const measurement = Object.hasOwn(verdict.candidate.measurements, id)
      ? verdict.candidate.measurements[id]
      : undefined
    const range = measurement?.uncertainty
    return !range || measurement.value === null || range.low === null || range.high === null
  })
  return [
    ...problems,
    ...verdictProblems(route, verdict),
    ...(verdict.coverage.units < minimumUnits
      ? [decisionReason('too_few_units', String(verdict.coverage.units), [verdict.id])]
      : []),
    ...incomplete.map(({ id }) => decisionReason('metric_incomplete', id, [verdict.id]))
  ]
}
