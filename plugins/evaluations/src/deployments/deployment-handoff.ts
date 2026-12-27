import {
  configurationDigest,
  decisionReason,
  type Actor,
  type CandidateRef,
  type DecisionReason,
  type RevisionRef
} from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  frontierDigest,
  intendedCandidateDigest,
  type FrontierRecord,
  type IntendedCandidate
} from '../search/frontier-records'
import {
  freezeDeploymentPlan,
  type DeploymentPlanFile,
  type FrozenDeployment
} from './deployment-plan'
import { qualificationBlockers } from './qualification'

export type DeploymentHandoffInput = {
  record: FrontierRecord
  intended: IntendedCandidate
  verdicts: readonly EvaluationVerdict[]
  deploymentId: string
  name: string
  author: Actor
  candidate: CandidateRef
  prior: CandidateRef
  scoring: RevisionRef
  /** Set when the candidate came out of a search with a frozen shortlist. */
  shortlistDigest: string | null
  reviewer: DeploymentPlanFile['reviewer']
  budget: DeploymentPlanFile['budget']
  minimumUnits: number
  observationWindowMs: number
  liveTrialPercent: number
  criticalConstraints: readonly string[]
  now: number
}

export type DeploymentHandoff =
  | { ok: true; frozen: FrozenDeployment; intendedDigest: string }
  | { ok: false; reasons: DecisionReason[] }

const uniqueReasons = (reasons: readonly DecisionReason[]): DecisionReason[] => {
  const seen = new Set<string>()
  return reasons.filter(({ code, subject }) => {
    const key = `${code}:${subject ?? ''}`
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/**
 * Hands a frontier's intended candidate to a deployment plan, frozen on the pinned candidate,
 * prior selection and scoring the frontier was built from. The handoff refuses anything the
 * frontier will not stand behind: a replaced frontier, a changed candidate or parent, a
 * simulated or recorded result, and evidence that cannot qualify the pinned plan. Freezing
 * the plan still changes no live selection: shadow, qualification and live approval follow
 * the deployment's own path, and rollback returns to the prior digest pinned here.
 */
export function handoffToDeployment(input: DeploymentHandoffInput): DeploymentHandoff {
  const { record, intended, verdicts, candidate, prior, scoring, now } = input
  const candidateDigest = configurationDigest(candidate.configuration)
  const priorDigest = configurationDigest(prior.configuration)
  const row = record.rows.find(
    (entry) => entry.configurationDigest === intended.configurationDigest
  )
  const problems: DecisionReason[] = [
    ...(intended.frontierDigest === frontierDigest(record)
      ? []
      : [decisionReason('handoff_frontier_changed', intended.configurationDigest)]),
    ...(intended.configurationDigest === candidateDigest
      ? []
      : [decisionReason('handoff_candidate_changed', candidateDigest)]),
    ...(record.baselineDigest === priorDigest
      ? []
      : [decisionReason('handoff_parent_changed', record.baselineDigest)]),
    ...(record.rules.nature === 'measured'
      ? []
      : [decisionReason('evidence_simulated', record.rules.id)]),
    ...(intended.origin === 'launched'
      ? []
      : [decisionReason('evidence_recorded', intended.configurationDigest)]),
    ...(record.rules.basis.partition === 'validation'
      ? []
      : [decisionReason('partition_cannot_choose', record.rules.basis.partition)]),
    ...(record.rules.basis.scoring.digest === scoring.digest
      ? []
      : [decisionReason('deployment_scoring_changed', record.rules.basis.scoring.digest)]),
    ...(row !== undefined && row.standing === 'frontier'
      ? []
      : [
          decisionReason('handoff_candidate_not_on_frontier', intended.configurationDigest),
          ...(row?.reasons ?? [])
        ])
  ]
  if (problems.length > 0) {
    return { ok: false, reasons: uniqueReasons(problems) }
  }
  const frozen = freezeDeploymentPlan({
    format: 'quirky.deployment-plan',
    version: 1,
    deploymentId: input.deploymentId,
    name: input.name,
    author: input.author,
    candidate,
    prior,
    scoring,
    shortlistDigest: input.shortlistDigest,
    reviewer: input.reviewer,
    budget: input.budget,
    minimumUnits: input.minimumUnits,
    observationWindowMs: input.observationWindowMs,
    liveTrialPercent: input.liveTrialPercent,
    criticalConstraints: [...input.criticalConstraints]
  } satisfies DeploymentPlanFile)
  if (!frozen.ok) {
    return frozen
  }
  const { plan } = frozen.frozen
  // The frontier's own verdicts, plus — for a search candidate — the untouched-holdout verdict
  // on the frozen shortlist. Another cohort's evidence never enters the pool, however it is pinned.
  const pool = verdicts.filter(
    (verdict) =>
      verdict.candidate.configurationDigest === intended.configurationDigest &&
      verdict.basis.cohort.projectKey === intended.cohort.projectKey &&
      verdict.basis.cohort.taskClass === intended.cohort.taskClass &&
      verdict.basis.cohort.risk === intended.cohort.risk &&
      (intended.evidenceIds.includes(verdict.id) ||
        (input.shortlistDigest !== null &&
          verdict.shortlistDigest === input.shortlistDigest &&
          verdict.basis.partition === 'holdout'))
  )
  if (pool.length === 0) {
    return {
      ok: false,
      reasons: [decisionReason('handoff_verdict_missing', intended.configurationDigest)]
    }
  }
  const blockers = pool.flatMap((verdict) => qualificationBlockers(plan, verdict, now))
  const isQualifying = pool.some(
    (verdict) => qualificationBlockers(plan, verdict, now).length === 0
  )
  if (!isQualifying) {
    return { ok: false, reasons: uniqueReasons(blockers) }
  }
  return { ok: true, frozen: frozen.frozen, intendedDigest: intendedCandidateDigest(intended) }
}
