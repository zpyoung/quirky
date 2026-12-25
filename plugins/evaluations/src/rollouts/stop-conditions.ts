import { decisionReason, type Actor, type DecisionReason } from '../evidence/evidence-records'
import { grantProblems, parentProblems, type Approval, type ApprovalPhase } from './approval-checks'
import { liveEffects, mandatoryProblems, type CohortEvidence } from './cohort-evidence'
import { usageProblems, type DeploymentUsage } from './deployment-budget'
import {
  latestStart,
  type Deployment,
  type DeploymentPhase,
  type SelectionState
} from './deployment-record'

/** What the outcomes alone can stop. Missing and drifted outcomes only matter during the trial. */
export function evidenceStopReasons(
  deployment: Deployment,
  phase: DeploymentPhase,
  evidence: CohortEvidence
): DecisionReason[] {
  if (phase !== 'limited' && phase !== 'promoting' && phase !== 'promoted') {
    return []
  }
  const { candidate, baseline } = evidence
  const effects = liveEffects(deployment, evidence)
  const worse = deployment.metrics.filter(
    ({ id, category }) => category === 'quality' && effects[id]?.effect.relation === 'worse'
  )
  const missing = [...candidate.missingRunIds, ...baseline.missingRunIds]
  const drifted = [...candidate.driftedRunIds, ...baseline.driftedRunIds]
  const isTrial = phase !== 'promoted'
  return [
    ...candidate.failures.map(({ constraintId, runId, evidenceIds }) =>
      decisionReason('critical_regression', constraintId, [runId, ...evidenceIds])
    ),
    ...worse.map(({ id }) =>
      decisionReason('quality_worse', id, [...candidate.evidenceIds, ...baseline.evidenceIds])
    ),
    ...mandatoryProblems(deployment, evidence, effects).filter(
      ({ code }) => code === 'limit_failed'
    ),
    ...(isTrial && missing.length >= deployment.stopRules.missingEvidenceRuns
      ? [decisionReason('required_evidence_missing', String(missing.length), missing)]
      : []),
    ...(isTrial && drifted.length > 0 ? [decisionReason('provider_drift', null, drifted)] : [])
  ]
}

/** What the owner's own state can stop, before or between outcomes. */
function ownerStopReasons(input: {
  deployment: Deployment
  phase: DeploymentPhase
  usage: DeploymentUsage | null
  selection: SelectionState
}): DecisionReason[] {
  const { deployment, phase, usage, selection } = input
  return [
    ...usageProblems(deployment, usage, phase === 'limited'),
    ...parentProblems(deployment, selection)
  ]
}

/** The approvals that a phase rests on. Once promoted, a candidate is an ordinary pipeline. */
const APPROVED_AS: Partial<Record<DeploymentPhase, ApprovalPhase>> = {
  shadow: 'shadow',
  'starting-limited': 'limited',
  limited: 'limited',
  promoting: 'promotion'
}

/** A baseline failure is counted in the evidence but never blamed on the candidate. */
export function stopReasons(input: {
  deployment: Deployment
  phase: DeploymentPhase
  approvals: readonly Approval[]
  evaluators: readonly Actor[]
  evidenceAt: number | null
  evidence: CohortEvidence
  usage: DeploymentUsage | null
  /** Digest in use now. Null is unknown: it excludes new runs but shows no drift. */
  providers: string | null
  selection: SelectionState
  now: number
}): DecisionReason[] {
  const { deployment, phase, evidence, evidenceAt, providers, now } = input
  const approvedAs = APPROVED_AS[phase]
  return [
    ...evidenceStopReasons(deployment, phase, evidence),
    // also after a promotion, because its evidence came from the other provider state
    ...(providers !== null && providers !== deployment.stopRules.providers
      ? [decisionReason('provider_drift', providers)]
      : []),
    ...(phase === 'shadow' || phase === 'limited' ? ownerStopReasons(input) : []),
    ...(approvedAs && now >= deployment.exposure.endsAt
      ? [decisionReason('exposure_ended')]
      : phase === 'starting-limited' && now >= latestStart(deployment)
        ? [decisionReason('exposure_too_short')]
        : []),
    // an expired approval ends the trial for both arms, because closing only one would bias the other
    ...(approvedAs ? grantProblems({ ...input, phase: approvedAs, notBefore: evidenceAt }) : []),
    ...(phase === 'limited' && input.selection.trialDeploymentId !== deployment.id
      ? [decisionReason('trial_replaced', input.selection.trialDeploymentId)]
      : [])
  ]
}
