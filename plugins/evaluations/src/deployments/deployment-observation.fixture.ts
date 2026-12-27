import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  bindingDigestOf,
  loadMeasuredBinding,
  sealedTrialSessions
} from '../experiments/measured-approval'
import type { EvaluationRecords } from '../records/evaluation-records'
import type { CurrentProviderObservation } from './deployment-observation'

/**
 * Synthetic fixture constructor for tests only. It builds a bound observation from durable
 * fixture records (saved binding and sealed session row) so qualification mechanics can be
 * exercised deterministically. It probes nothing and claims no fresh live identity: the
 * production validation seams never call this, and admission rechecks still decide.
 */
export type FixtureObservation =
  | { ok: true; observation: CurrentProviderObservation }
  | { ok: false; reasons: DecisionReason[] }

export function mintFixtureObservation(input: {
  records: EvaluationRecords
  projectKey: string
  verdict: EvaluationVerdict
  sessionId: string
  observedAt: number
}): FixtureObservation {
  const { records, projectKey, verdict, sessionId, observedAt } = input
  const refused = (reason: DecisionReason): FixtureObservation => ({ ok: false, reasons: [reason] })
  if (verdict.nature !== 'measured') {
    return refused(decisionReason('evidence_simulated', verdict.id))
  }
  if (verdict.origin !== 'launched') {
    return refused(decisionReason('evidence_recorded', verdict.id))
  }
  if (verdict.basis.providers === null) {
    return refused(decisionReason('deployment_providers_unknown', verdict.id))
  }
  const binding = loadMeasuredBinding({ records, projectKey }, verdict.experimentId)
  if (binding === null || binding.state !== 'enabled') {
    return refused(decisionReason('deployment_providers_unknown', verdict.experimentId))
  }
  if (binding.planDigest !== verdict.planDigest) {
    return refused(decisionReason('measured_plan_changed', binding.planDigest))
  }
  if (
    !sealedTrialSessions({ records, projectKey }, binding, verdict.experimentId).includes(sessionId)
  ) {
    return refused(decisionReason('deployment_providers_unknown', sessionId))
  }
  return {
    ok: true,
    observation: {
      projectKey,
      experimentId: verdict.experimentId,
      verdictId: verdict.id,
      verdictDigest: evaluationVerdictDigest(verdict),
      planDigest: verdict.planDigest,
      providersDigest: verdict.basis.providers,
      bindingDigest: bindingDigestOf(binding),
      agent: binding.agent,
      model: binding.model,
      sessionId,
      observedAt
    }
  }
}
