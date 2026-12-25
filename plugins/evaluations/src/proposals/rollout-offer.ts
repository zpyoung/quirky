import {
  evaluationVerdictDigest,
  type EvaluationVerdict,
  type MeasuredEffect
} from '../evidence/evaluation-verdict'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { Proposal, RecordedVerdict } from './proposal-record'

/** The end of the interval that is least favourable. Null without one: a bare point proves nothing. */
function supportedImprovement(
  { delta: { uncertainty } }: MeasuredEffect,
  direction: 'maximize' | 'minimize'
): number | null {
  const end = (direction === 'maximize' ? uncertainty?.low : uncertainty?.high) ?? null
  return end === null ? null : direction === 'maximize' ? end : -end
}

function protectedProblem(id: string, verdict: EvaluationVerdict): DecisionReason | null {
  const effect = Object.hasOwn(verdict.effects, id) ? verdict.effects[id] : undefined
  const constraint = verdict.candidate.constraints.find((entry) => entry.id === id)
  if (effect === undefined && constraint === undefined) {
    return decisionReason('protected_outcome_unknown', id, verdict.evidenceIds)
  }
  const isKept =
    (effect === undefined || effect.noWorse) &&
    (constraint === undefined || constraint.status === 'passed')
  return isKept ? null : decisionReason('protected_outcome_not_shown_safe', id, verdict.evidenceIds)
}

/** An objective states its own minimum, and the larger one counts. */
export function minimumUnitsOf({ minimumUnits, change }: Proposal): number {
  return change.kind === 'objective'
    ? Math.max(minimumUnits, change.objective.minimumUnits)
    : minimumUnits
}

/** Holds the result against what the proposal promised. An empty list permits an offer, nothing more. */
export function offerBlockers(proposal: Proposal, verdict: EvaluationVerdict): DecisionReason[] {
  const { hypothesis, change, links, protectedOutcomes } = proposal
  const { evidenceIds, basis, coverage } = verdict
  const blockers: DecisionReason[] = []
  const block = (isBlocked: boolean, code: string, subject: string | null): void => {
    if (isBlocked) {
      blockers.push(decisionReason(code, subject, evidenceIds))
    }
  }
  block(verdict.outcome !== 'eligible', 'verdict_not_eligible', verdict.outcome)
  block(verdict.nature !== 'measured', 'evidence_simulated', verdict.id)
  // A person can enter any cost, time or isolation for an attempt that Quirky didn't start.
  block(verdict.origin === 'recorded', 'evidence_recorded', verdict.id)
  block(
    !['validation', 'holdout'].includes(basis.partition),
    'evidence_not_sealed',
    basis.partition
  )
  const isSearch = change.kind === 'objective'
  const isFinalPlan = links.planDigests.length > 1
  block(isSearch && basis.partition === 'validation', 'holdout_required', basis.partition)
  block(
    isSearch && !isFinalPlan && basis.partition === 'holdout',
    'holdout_used_early',
    basis.partition
  )
  block(coverage.units < minimumUnitsOf(proposal), 'sample_below_minimum', String(coverage.units))
  const { metricId, direction, minimumEffect } = hypothesis
  const effect = Object.hasOwn(verdict.effects, metricId) ? verdict.effects[metricId] : undefined
  const improvement = effect ? supportedImprovement(effect, direction) : null
  block(
    effect?.relation !== 'better' || improvement === null || improvement < minimumEffect,
    'hypothesis_not_supported',
    metricId
  )
  for (const id of change.kind === 'objective' ? change.objective.constraints : []) {
    const isKept = verdict.candidate.constraints.some(
      (entry) => entry.id === id && entry.status === 'passed'
    )
    block(!isKept, 'constraint_not_shown_kept', id)
  }
  return [...blockers, ...protectedOutcomes.flatMap((id) => protectedProblem(id, verdict) ?? [])]
}

export function toRecordedVerdict(proposal: Proposal, verdict: EvaluationVerdict): RecordedVerdict {
  return {
    id: verdict.id,
    digest: evaluationVerdictDigest(verdict),
    planDigest: verdict.planDigest,
    candidateDigest: verdict.candidate.configurationDigest,
    partition: verdict.basis.partition,
    outcome: verdict.outcome,
    evidenceIds: verdict.evidenceIds,
    offerBlockers: offerBlockers(proposal, verdict)
  }
}
