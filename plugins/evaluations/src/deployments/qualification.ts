import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { decisionReason, isSameActor, type DecisionReason } from '../evidence/evidence-records'
import { verdictWithdrawal } from '../experiments/experiment-results'
import type { EvaluationRecords } from '../records/evaluation-records'
import type { DeploymentPlan } from './deployment-plan'

/**
 * Why this verdict cannot qualify the pinned candidate for even a limited live trial. A simulated
 * or recorded result, a development score and a verdict on any other candidate, scoring rule or
 * parent all stay out, however good they look. Search and validation scores alone never qualify
 * a shortlisted candidate: only the untouched holdout does.
 */
export function qualificationBlockers(
  plan: DeploymentPlan,
  verdict: EvaluationVerdict,
  now: number
): DecisionReason[] {
  const { shortlistDigest } = plan
  const blockers: DecisionReason[] = []
  const block = (isBlocked: boolean, code: string, subject: string | null): void => {
    if (isBlocked) {
      blockers.push(decisionReason(code, subject, verdict.evidenceIds))
    }
  }
  block(now > plan.reviewer.expiresAt, 'deployment_approval_expired', plan.reviewer.decisionId)
  block(
    verdict.candidate.configurationDigest !== plan.candidateDigest,
    'deployment_candidate_changed',
    verdict.candidate.configurationDigest
  )
  block(
    verdict.baseline.configurationDigest !== plan.priorDigest,
    'deployment_parent_changed',
    verdict.baseline.configurationDigest
  )
  block(
    verdict.basis.scoring.digest !== plan.scoring.digest,
    'deployment_scoring_changed',
    verdict.basis.scoring.digest
  )
  block(
    shortlistDigest !== null && verdict.shortlistDigest !== shortlistDigest,
    'deployment_shortlist_changed',
    verdict.shortlistDigest
  )
  const isQualifiedPartition =
    shortlistDigest !== null
      ? verdict.basis.partition === 'holdout'
      : verdict.basis.partition === 'validation' || verdict.basis.partition === 'holdout'
  block(!isQualifiedPartition, 'deployment_partition_not_qualified', verdict.basis.partition)
  block(verdict.nature !== 'measured', 'evidence_simulated', verdict.id)
  block(verdict.origin !== 'launched', 'evidence_recorded', verdict.id)
  // Evidence that never recorded its providers cannot pin a deployment: missing is not a match.
  block(verdict.basis.providers === null, 'deployment_providers_unknown', verdict.id)
  block(verdict.outcome !== 'eligible', 'verdict_not_eligible', verdict.outcome)
  block(
    verdict.coverage.units < plan.minimumUnits,
    'sample_below_minimum',
    String(verdict.coverage.units)
  )
  block(
    isSameActor(verdict.evaluator, plan.author) ||
      isSameActor(verdict.evaluator, plan.reviewer.actor),
    'deployment_evaluator_not_independent',
    verdict.evaluator.id
  )
  // Every required constraint needs a positive pass. A missing entry is unknown, not a pass.
  const failedCritical = plan.criticalConstraints.filter(
    (id) =>
      !verdict.candidate.constraints.some((entry) => entry.id === id && entry.status === 'passed')
  )
  for (const id of failedCritical) {
    blockers.push(decisionReason('deployment_critical_constraint', id, verdict.evidenceIds))
  }
  return blockers
}

/** What was withdrawn counts in no comparison of the project, so it can't carry a deployment. */
export function withdrawalBlockers(
  records: EvaluationRecords,
  projectKey: string,
  verdict: EvaluationVerdict
): DecisionReason[] {
  return verdictWithdrawal(records, projectKey, verdict) === null
    ? []
    : [decisionReason('withdrawn', verdict.id, verdict.evidenceIds)]
}
