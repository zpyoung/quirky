import { compareCandidates } from '@quirky/plugin-sdk/objective-comparison'
import {
  cohortKey,
  configurationDigest,
  decisionReason,
  toSdkMetric,
  type DecisionReason
} from '../evidence/evidence-records'
import { toMeasurement } from '../evidence/mean-interval'
import type { UnitRange } from '../evidence/unit-range'
import { deploymentDigest, type Deployment } from './deployment-record'
import { currentOutcome, type RecordedOutcome } from './live-outcome'
import type { Assignment } from './run-assignment'
import {
  compareGroups,
  groupByTask,
  isSettled,
  retriesOf,
  runConstraint,
  runValue,
  taskConstraint,
  taskValue,
  type GroupEffect,
  type ObservedRun
} from './task-evidence'

export type ConstraintFailure = { constraintId: string; runId: string; evidenceIds: string[] }

export type ArmEvidence = {
  tasks: number
  settledTasks: number
  /** Assigned, with no final outcome yet. */
  activeRunIds: string[]
  outstandingRunIds: string[]
  /** Overdue, or settled without the evidence every run must give. */
  missingRunIds: string[]
  driftedRunIds: string[]
  failures: ConstraintFailure[]
  constraints: { id: string; passed: number; failed: number; unknown: number }[]
  units: Record<string, UnitRange[]>
  /** How often work was tried again. Quality counts the first run only. */
  retries: { tasks: number; runIds: string[] }
  evidenceIds: string[]
}

export type CohortEvidence = {
  candidate: ArmEvidence
  baseline: ArmEvidence
  late: { outcomeId: string; runId: string; arm: Assignment['arm'] }[]
}

function armEvidence(
  deployment: Deployment,
  arm: 'candidate' | 'baseline',
  assignments: readonly Assignment[],
  outcomesByRun: ReadonlyMap<string, readonly RecordedOutcome[]>,
  now: number
): ArmEvidence {
  const { followUpMs, stopRules, constraints, rollbackTriggers, metrics } = deployment
  const runs: ObservedRun[] = assignments
    .filter((entry) => entry.arm === arm)
    .map(({ runId, taskId, assignedAt }) => {
      const outcome = currentOutcome(outcomesByRun.get(runId) ?? [], runId)
      return {
        runId,
        taskId,
        assignedAt,
        outcome,
        isSettled: isSettled(outcome, assignedAt, followUpMs)
      }
    })
  const isOverdue = ({ assignedAt }: ObservedRun): boolean =>
    now >= assignedAt + followUpMs + stopRules.evidenceGraceMs
  const lacksEvidence = (run: ObservedRun): boolean =>
    !run.outcome?.providers ||
    constraints.some((id) => runConstraint(run, id).status === 'unknown') ||
    metrics.some((metric) => metric.category === 'quality' && runValue(metric, run).low === null)
  const tasks = groupByTask(runs)
  const retried = tasks.map(retriesOf).filter((entries) => entries.length > 0)
  const idsOf = (matches: (run: ObservedRun) => boolean): string[] =>
    runs.filter(matches).map(({ runId }) => runId)
  return {
    tasks: tasks.length,
    settledTasks: tasks.filter((entries) => entries.every((run) => run.isSettled)).length,
    activeRunIds: idsOf(({ outcome }) => outcome?.status !== 'final'),
    outstandingRunIds: idsOf((run) => !run.isSettled && !isOverdue(run)),
    missingRunIds: idsOf((run) => (run.isSettled ? lacksEvidence(run) : isOverdue(run))),
    driftedRunIds: idsOf(
      ({ outcome }) => !!outcome?.providers && outcome.providers !== stopRules.providers
    ),
    failures: runs.flatMap((run) =>
      [...new Set([...constraints, ...rollbackTriggers])].flatMap((constraintId) => {
        const { status, evidenceIds } = runConstraint(run, constraintId)
        return status === 'failed' ? [{ constraintId, runId: run.runId, evidenceIds }] : []
      })
    ),
    constraints: constraints.map((id) => {
      const statuses = tasks.map((entries) => taskConstraint(entries, id))
      const count = (status: string): number => statuses.filter((entry) => entry === status).length
      return { id, passed: count('passed'), failed: count('failed'), unknown: count('unknown') }
    }),
    units: Object.fromEntries(
      metrics.map((metric) => [metric.id, tasks.map((entries) => taskValue(metric, entries))])
    ),
    retries: { tasks: retried.length, runIds: retried.flat().map(({ runId }) => runId) },
    evidenceIds: [
      ...new Set(runs.flatMap(({ outcome }) => outcome?.evidence.map(({ id }) => id) ?? []))
    ]
  }
}

/** One unit is one task. Whatever is missing stays in the counts as unknown. */
export function cohortEvidence(input: {
  deployment: Deployment
  assignments: readonly Assignment[]
  outcomes: readonly RecordedOutcome[]
  now: number
}): CohortEvidence {
  const { deployment, assignments, outcomes, now } = input
  const outcomesByRun = Map.groupBy(outcomes, ({ outcome }) => outcome.runId)
  const armOf = new Map(assignments.map(({ runId, arm }) => [runId, arm]))
  return {
    candidate: armEvidence(deployment, 'candidate', assignments, outcomesByRun, now),
    baseline: armEvidence(deployment, 'baseline', assignments, outcomesByRun, now),
    late: outcomes.flatMap(({ outcome: { outcomeId, runId }, isLate }) => {
      const arm = armOf.get(runId)
      return arm && isLate ? [{ outcomeId, runId, arm }] : []
    })
  }
}

export function liveEffects(
  deployment: Deployment,
  { candidate, baseline }: CohortEvidence
): Record<string, GroupEffect> {
  const evidence = [{ id: deployment.id, digest: deploymentDigest(deployment) }]
  return Object.fromEntries(
    deployment.metrics.map((metric) => [
      metric.id,
      compareGroups({
        metric,
        confidence: deployment.confidence,
        candidate: candidate.units[metric.id] ?? [],
        baseline: baseline.units[metric.id] ?? [],
        evidence
      })
    ])
  )
}

/** Mandatory constraints and limits of the candidate arm, as the SDK judges them. */
export function mandatoryProblems(
  deployment: Deployment,
  evidence: CohortEvidence,
  effects: Record<string, GroupEffect>
): DecisionReason[] {
  const basis = { cohort: cohortKey(deployment.cohort) ?? 'unknown' }
  const link = [{ id: deployment.id, digest: deploymentDigest(deployment) }]
  const report = compareCandidates(
    {
      version: 1,
      id: deployment.id,
      revision: '1',
      basis,
      constraints: deployment.constraints,
      metrics: deployment.metrics.map(toSdkMetric),
      uncertainty: 'supported-only'
    },
    [
      {
        version: 1,
        id: configurationDigest(deployment.candidate.configuration),
        parentId: deployment.parent.digest,
        withdrawn: null,
        basis,
        constraints: evidence.candidate.constraints.map(({ id, passed, failed, unknown }) => ({
          id,
          status: failed > 0 ? 'failed' : unknown > 0 || passed === 0 ? 'unknown' : 'passed',
          reason: null
        })),
        metrics: Object.fromEntries(
          deployment.metrics.flatMap(({ id, unit }) => {
            const effect = effects[id]
            return effect ? [[id, toMeasurement(effect.candidate, unit, link)]] : []
          })
        )
      }
    ]
  )
  return report.rows.flatMap(({ reasons }) =>
    reasons
      .filter((reason) => reason.code !== 'metric_unknown')
      .map(({ code, subject }) => decisionReason(code, subject, evidence.candidate.evidenceIds))
  )
}
