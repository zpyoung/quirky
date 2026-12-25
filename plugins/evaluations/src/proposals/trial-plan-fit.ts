import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import {
  configurationDigest,
  decisionReason,
  type DecisionReason,
  type EvidenceBasis
} from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import type { EvaluationRecords } from '../records/evaluation-records'
import { EXPERIMENT, EXPERIMENT_VERDICTS, PLAN_DOCUMENT } from '../experiments/experiment-run'
import {
  reopenFrozenPlan,
  type ExperimentPlan,
  type FrozenPlan
} from '../experiments/experiment-plan'
import { parentDigestOf, type Proposal } from './proposal-record'
import { minimumUnitsOf } from './rollout-offer'

export type ExpectedTrial = {
  /** Configuration digests, in any order. */
  candidates: readonly string[]
  shortlistDigest: string | null
  partition: EvidenceBasis['partition']
}

export function storedPlan(
  records: EvaluationRecords,
  projectKey: string,
  digest: string
): FrozenPlan | null {
  const result = reopenFrozenPlan(records.document(projectKey, PLAN_DOCUMENT, digest), digest)
  return result.ok ? result.frozen : null
}

/** Independent issue families, which is what a sample is counted in. */
export function plannedUnits({ cases }: ExperimentPlan): number {
  return new Set(cases.map(({ familyId }) => familyId)).size
}

/** A recorded plan has no limit of its own, because it can't stop anyone who works outside Quirky. */
export function costLimitOf(plan: ExperimentPlan): number {
  const { limits, cases, repetitions, candidates, origin } = plan
  return origin === 'recorded'
    ? cases.length * repetitions * (1 + candidates.length) * limits.perTrial.costMicros
    : limits.experiment.costMicros
}

/** Whoever has seen a result could propose the plan that won, so a plan has to be new to all. */
export function usedPlanProblems(
  records: EvaluationRecords,
  projectKey: string,
  { digest, plan }: FrozenPlan
): DecisionReason[] {
  const key = { projectKey, kind: EXPERIMENT, stateId: plan.experimentId }
  const isUsed =
    records.document(projectKey, EXPERIMENT_VERDICTS, digest) !== null ||
    records.state(key) !== null
  return isUsed ? [decisionReason('plan_already_run', plan.experimentId)] : []
}

type Check = [isProblem: boolean, code: string, subject: string | null]

/**
 * The comparison and the final check keep the terms that the search was approved with. They run on
 * other cases, so there the dataset has to differ.
 */
function objectiveChecks(objective: SearchObjective, plan: ExperimentPlan): Check[] {
  const { metrics, constraints, targetMetricId } = objective
  const deciding = plan.metrics.filter(({ role }) => role !== 'observed')
  const judged = new Set(deciding.map(({ definition }) => canonicalJson(definition)))
  return [
    ...(['scoring', 'environment'] as const).map((name): Check => [
      canonicalJson(plan.basis[name]) !== canonicalJson(objective[name]),
      `${name}_mismatch`,
      null
    ]),
    ...constraints.map((id): Check => [
      !plan.constraints.includes(id),
      'constraint_not_checked',
      id
    ]),
    ...metrics
      .filter(({ id, limit }) => limit !== null || id === targetMetricId)
      .map((metric): Check => [!judged.has(canonicalJson(metric)), 'metric_mismatch', metric.id])
  ]
}

/** A plan that fails here could only give a verdict that the proposal has to refuse, after paying. */
export function planFitProblems(
  proposal: Proposal,
  plan: ExperimentPlan,
  expected: ExpectedTrial
): DecisionReason[] {
  const { hypothesis, protectedOutcomes, cohort, change } = proposal
  const minimumUnits = minimumUnitsOf(proposal)
  const units = plannedUnits(plan)
  const planned = plan.candidates.map(({ candidate }) =>
    configurationDigest(candidate.configuration)
  )
  const metrics = plan.metrics.flatMap(({ role, definition }) =>
    role === 'observed' ? [] : [definition]
  )
  const goal = metrics.find(({ id }) => id === hypothesis.metricId)
  const measured = new Set([...metrics.map(({ id }) => id), ...plan.constraints])
  const checks: Check[] = [
    [
      configurationDigest(plan.baseline.candidate.configuration) !== parentDigestOf(proposal),
      'parent_mismatch',
      plan.baseline.armId
    ],
    [
      canonicalJson(planned.toSorted()) !== canonicalJson([...expected.candidates].sort()),
      'candidate_mismatch',
      null
    ],
    [canonicalJson(plan.basis.cohort) !== canonicalJson(cohort), 'cohort_mismatch', null],
    [plan.shortlistDigest !== expected.shortlistDigest, 'shortlist_mismatch', null],
    [plan.basis.partition !== expected.partition, 'partition_mismatch', plan.basis.partition],
    [goal?.direction !== hypothesis.direction, 'hypothesis_not_measured', hypothesis.metricId],
    [units < minimumUnits, 'sample_below_minimum', `${units}/${minimumUnits}`],
    ...protectedOutcomes.map((id): Check => [
      !measured.has(id),
      'protected_outcome_not_measured',
      id
    ]),
    ...(change.kind === 'objective' ? objectiveChecks(change.objective, plan) : [])
  ]
  return checks.flatMap(([isProblem, code, subject]) =>
    isProblem ? [decisionReason(code, subject)] : []
  )
}
