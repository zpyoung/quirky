import { z } from 'zod'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  cohortKey,
  configurationDigest,
  configurationRefSchema,
  decisionReason,
  epochMsSchema,
  metricDefinitionSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { verdictProblems, type ApprovedRoute, type RouteResult } from './approved-route'
import { liveOutcomeSchema } from './live-outcome'
import {
  compareGroups,
  groupByTask,
  isSettled,
  runConstraint,
  taskConstraint,
  taskValue,
  type ObservedRun
} from './task-evidence'

/** One live run that used the route. */
export const routeRunSchema = z.strictObject({
  runId: tokenSchema,
  taskId: tokenSchema,
  cohort: taskCohortSchema,
  configuration: configurationRefSchema,
  provider: tokenSchema,
  assignedAt: epochMsSchema,
  outcome: liveOutcomeSchema.nullable()
})

export const driftPolicySchema = z.strictObject({
  metrics: z.array(metricDefinitionSchema).min(1).max(16),
  constraints: z.array(tokenSchema).min(1).max(32),
  confidence: z.number().min(0.8).max(0.999),
  minimumUnits: z.number().int().positive(),
  followUpMs: z.number().int().nonnegative(),
  /** What served each provider's runs when the route was approved. */
  providerDigests: z.record(tokenSchema, sha256Schema)
})

export type RouteRun = z.infer<typeof routeRunSchema>
export type DriftPolicy = z.infer<typeof driftPolicySchema>

export type RouteDrift = {
  status: 'keep' | 'suspend' | 'unknown'
  /** One per provider the route needs. */
  providers: {
    provider: string
    status: RouteDrift['status']
    reasons: DecisionReason[]
  }[]
}

function assessProvider(
  provider: string,
  earlier: readonly RouteRun[],
  recent: readonly RouteRun[],
  policy: DriftPolicy
): RouteDrift['providers'][number] {
  const observe = (runs: readonly RouteRun[]): ObservedRun[] =>
    runs
      .filter((run) => run.provider === provider)
      .map(({ runId, taskId, assignedAt, outcome }) => ({
        runId,
        taskId,
        assignedAt,
        outcome,
        isSettled: isSettled(outcome, assignedAt, policy.followUpMs)
      }))
  const [before, now] = [observe(earlier), observe(recent)]
  const idsOf = (runs: readonly ObservedRun[]): string[] => runs.map(({ runId }) => runId)
  const [beforeTasks, nowTasks] = [groupByTask(before), groupByTask(now)]
  const expected = Object.hasOwn(policy.providerDigests, provider)
    ? policy.providerDigests[provider]
    : undefined
  const drifted = now.filter(
    ({ outcome }) => expected !== undefined && outcome?.providers && outcome.providers !== expected
  )
  const failed = now.flatMap((run) =>
    policy.constraints.flatMap((id) => {
      const { status, evidenceIds } = runConstraint(run, id)
      return status === 'failed'
        ? [decisionReason('critical_regression', id, [run.runId, ...evidenceIds])]
        : []
    })
  )
  const quality = policy.metrics
    .filter(({ category }) => category === 'quality')
    .map((metric) => ({
      id: metric.id,
      effect: compareGroups({
        metric,
        confidence: policy.confidence,
        candidate: nowTasks.map((runs) => taskValue(metric, runs)),
        baseline: beforeTasks.map((runs) => taskValue(metric, runs)),
        evidence: []
      }).effect
    }))
  const harm = [
    ...(drifted.length > 0 ? [decisionReason('provider_drift', provider, idsOf(drifted))] : []),
    ...failed,
    ...quality.flatMap(({ id, effect }) =>
      effect.relation === 'worse' ? [decisionReason('quality_worse', id, idsOf(now))] : []
    )
  ]
  if (harm.length > 0) {
    return { provider, status: 'suspend', reasons: harm }
  }
  const settled = nowTasks.filter((runs) => runs.every((run) => run.isSettled)).length
  const gaps = [
    ...(settled < policy.minimumUnits
      ? [decisionReason('too_few_units', String(settled), idsOf(now))]
      : []),
    ...(expected === undefined || now.some(({ outcome }) => !outcome?.providers)
      ? [decisionReason('provider_unknown', provider)]
      : []),
    ...policy.constraints.flatMap((id) => {
      const unknown = nowTasks.filter((runs) => taskConstraint(runs, id) === 'unknown').flat()
      return unknown.length > 0 ? [decisionReason('constraint_unknown', id, idsOf(unknown))] : []
    }),
    ...quality.flatMap(({ id, effect }) =>
      effect.noWorse ? [] : [decisionReason('quality_not_shown', id, idsOf(now))]
    )
  ]
  return gaps.length > 0
    ? { provider, status: 'unknown', reasons: gaps }
    : { provider, status: 'keep', reasons: [decisionReason('no_drift', provider, idsOf(now))] }
}

/** Compares the route with its own earlier runs in the same cohort, never with another route's. */
export function assessRouteDrift(input: {
  route: ApprovedRoute
  earlier: readonly RouteRun[]
  recent: readonly RouteRun[]
  policy: DriftPolicy
}): RouteDrift {
  const { route, policy } = input
  const digest = configurationDigest(route.configuration)
  const key = cohortKey(route.cohort)
  const ofRoute = (runs: readonly RouteRun[]): RouteRun[] =>
    runs.filter(
      ({ configuration, cohort }) =>
        key !== null && cohortKey(cohort) === key && configurationDigest(configuration) === digest
    )
  const providers = [...new Set(route.providers)].map((provider) =>
    assessProvider(provider, ofRoute(input.earlier), ofRoute(input.recent), policy)
  )
  const has = (status: RouteDrift['status']): boolean =>
    providers.some((entry) => entry.status === status)
  return { status: has('suspend') ? 'suspend' : has('unknown') ? 'unknown' : 'keep', providers }
}

/** The first suspension stays, so a later one can't move the time fresh evidence must beat. */
export function suspendRoute(route: ApprovedRoute, drift: RouteDrift, at: number): ApprovedRoute {
  const causes = drift.providers.filter(({ status }) => status === 'suspend')
  const [cause] = causes
  return !cause || route.status !== 'approved'
    ? route
    : {
        ...route,
        status: 'suspended',
        suspension: {
          at,
          provider: cause.provider,
          reasons: causes.flatMap(({ reasons }) => reasons)
        }
      }
}

/**
 * Needs an experiment that started after the suspension. A withdrawn route never comes back, and
 * neither does one whose provider changed: that ends its deployment, and a new one needs its own
 * evidence and approvals.
 */
export function reinstateRoute(
  route: ApprovedRoute,
  verdict: EvaluationVerdict,
  current: { providers: string | null; now: number }
): RouteResult {
  const { suspension } = route
  if (route.status !== 'suspended' || suspension === null) {
    return { ok: false, reasons: [decisionReason('route_not_suspended', route.status)] }
  }
  if (suspension.reasons.some(({ code }) => code === 'provider_drift')) {
    return {
      ok: false,
      reasons: [decisionReason('new_deployment_needed', suspension.provider)]
    }
  }
  const isRepeated =
    route.verdict !== null &&
    evaluationVerdictDigest(route.verdict) === evaluationVerdictDigest(verdict)
  const reasons = [
    ...verdictProblems(route, verdict),
    ...(current.providers === null || verdict.basis.providers !== current.providers
      ? [decisionReason('provider_drift', verdict.basis.providers, [verdict.id])]
      : []),
    ...(isRepeated || verdict.startedAt <= suspension.at
      ? [decisionReason('evidence_not_fresh', verdict.id, [verdict.id])]
      : []),
    ...(verdict.decidedAt > current.now ? [decisionReason('verdict_time_invalid', verdict.id)] : [])
  ]
  return reasons.length > 0
    ? { ok: false, reasons }
    : { ok: true, route: { ...route, status: 'approved', suspension: null, verdict } }
}
