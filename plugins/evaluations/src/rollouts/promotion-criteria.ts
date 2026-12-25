import type { MeasuredEffect } from '../evidence/evaluation-verdict'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import {
  liveEffects,
  mandatoryProblems,
  type ArmEvidence,
  type CohortEvidence
} from './cohort-evidence'
import type { Deployment } from './deployment-record'

export type PromotionAssessment = {
  /** `blocked` means time can still help. `retain-prior` means it can't, and the prior stays. */
  status: 'promotable' | 'blocked' | 'retain-prior'
  activeRuns: { candidate: string[]; baseline: string[] }
  outstandingFollowUp: string[]
  arms: Record<
    'candidate' | 'baseline',
    Pick<ArmEvidence, 'tasks' | 'settledTasks' | 'constraints' | 'missingRunIds' | 'retries'>
  >
  effects: Record<string, MeasuredEffect>
  reasons: DecisionReason[]
}

const armSummary = ({ tasks, settledTasks, constraints, missingRunIds, retries }: ArmEvidence) => ({
  tasks,
  settledTasks,
  constraints,
  missingRunIds,
  retries
})

/** The candidate must keep quality, constraints and limits. Savings are reported, never decisive. */
export function assessPromotion(input: {
  deployment: Deployment
  trialStartedAt: number
  evidence: CohortEvidence
  reasonsToStop: readonly DecisionReason[]
  now: number
}): PromotionAssessment {
  const { deployment, trialStartedAt, evidence, reasonsToStop, now } = input
  const { candidate, baseline } = evidence
  const compared = liveEffects(deployment, evidence)
  const evidenceIds = [...candidate.evidenceIds, ...baseline.evidenceIds]
  const outstanding = [...candidate.outstandingRunIds, ...baseline.outstandingRunIds]
  const waiting = [
    ...(now < trialStartedAt + deployment.observationWindowMs
      ? [decisionReason('observation_window_open')]
      : []),
    ...(outstanding.length > 0
      ? [decisionReason('follow_up_outstanding', String(outstanding.length), outstanding)]
      : [])
  ]
  const shortfalls = [
    ...(['candidate', 'baseline'] as const).flatMap((arm) =>
      evidence[arm].settledTasks < deployment.minimumUnitsPerArm
        ? [decisionReason('too_few_units', arm, evidence[arm].evidenceIds)]
        : []
    ),
    ...mandatoryProblems(deployment, evidence, compared),
    ...deployment.metrics.flatMap(({ id, category }) =>
      category === 'quality' && !compared[id]?.effect.noWorse
        ? [decisionReason('quality_not_shown', id, evidenceIds)]
        : []
    )
  ]
  const tradeOffs = deployment.metrics.flatMap(({ id, category }) => {
    const relation = compared[id]?.effect.relation ?? 'unknown'
    return category === 'quality' || relation === 'better' || relation === 'equal'
      ? []
      : [decisionReason(`trade_off_${relation}`, id, evidenceIds)]
  })
  const status =
    waiting.length > 0 || reasonsToStop.length > 0
      ? 'blocked'
      : shortfalls.length > 0
        ? 'retain-prior'
        : 'promotable'
  return {
    status,
    activeRuns: { candidate: candidate.activeRunIds, baseline: baseline.activeRunIds },
    outstandingFollowUp: outstanding,
    arms: { candidate: armSummary(candidate), baseline: armSummary(baseline) },
    effects: Object.fromEntries(Object.entries(compared).map(([id, { effect }]) => [id, effect])),
    reasons: [
      ...reasonsToStop,
      ...waiting,
      ...shortfalls,
      ...(status === 'promotable' ? [decisionReason('criteria_met', null, evidenceIds)] : []),
      ...tradeOffs
    ]
  }
}
