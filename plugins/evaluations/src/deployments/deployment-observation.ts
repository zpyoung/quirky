import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import { bindingDigestOf, loadMeasuredBinding } from '../experiments/measured-approval'
import { trialGuaranteeProblems, type TrialAccessSupport } from '../experiments/measured-guarantees'
import type { EvaluationRecords } from '../records/evaluation-records'

/**
 * A bound provider observation for one qualifying verdict. Copying its fields proves nothing:
 * admission re-derives identity from durable records and refuses on any mismatch, so a
 * fabricated or stale object fails. Identity is exactly the owner-approved measured binding
 * (agent and model) for the verdict's experiment and plan, re-read from the store, plus a
 * host guarantee probe at mint time. That probe attests startability and isolation for the
 * agent today; it cannot attest model identity, and nothing here claims otherwise. The
 * verdict's historical providers pin is never copied into an observation.
 */
export type CurrentProviderObservation = {
  projectKey: string
  experimentId: string
  verdictId: string
  verdictDigest: string
  planDigest: string
  bindingDigest: string
  agent: string
  model: string | null
  observedAt: number
}

/** The host probe behind an observation: `context.sessions.accessSupport`, read now. */
export type ProviderProbe = (input: {
  projectKey: string
  agent: string
}) => Promise<TrialAccessSupport>
export type ProviderObservation =
  | { ok: true; observation: CurrentProviderObservation }
  | { ok: false; reasons: DecisionReason[] }

type Refusal = { ok: false; reasons: DecisionReason[] }

const refused = (reason: DecisionReason): Refusal => ({ ok: false, reasons: [reason] })

/**
 * Rechecks an observation against durable records at decision time. Empty means the binding
 * it names still stands: same project, enabled, unexpired, and digest, agent, model and plan
 * all recomputed from the stored binding. Null, other-project, future-dated, missing or
 * disabled bindings are unknown; a digest or identity mismatch is drift. Callers run this
 * inside their admission transaction, so a binding disabled or replaced after minting, or
 * replayed after expiry, is refused there rather than honoured from the claimed fields.
 */
export function observationProblems(
  records: EvaluationRecords,
  projectKey: string,
  observation: CurrentProviderObservation | null,
  now: number
): DecisionReason[] {
  if (observation === null) {
    return [decisionReason('deployment_providers_unknown', projectKey)]
  }
  if (observation.projectKey !== projectKey) {
    return [decisionReason('deployment_provider_drift', observation.bindingDigest)]
  }
  if (observation.observedAt > now) {
    return [decisionReason('deployment_providers_unknown', observation.experimentId)]
  }
  const binding = loadMeasuredBinding({ records, projectKey }, observation.experimentId)
  if (binding === null || binding.state !== 'enabled') {
    return [decisionReason('deployment_providers_unknown', observation.experimentId)]
  }
  if (now > binding.expiresAt) {
    return [decisionReason('measured_approval_expired', 'expiresAt')]
  }
  if (
    bindingDigestOf(binding) !== observation.bindingDigest ||
    binding.agent !== observation.agent ||
    binding.model !== observation.model ||
    binding.planDigest !== observation.planDigest
  ) {
    return [decisionReason('deployment_provider_drift', observation.bindingDigest)]
  }
  return []
}

/**
 * Mints a bound observation for one qualifying verdict, or refuses with the reason. The
 * verdict must be measured and launched with providers recorded; its experiment's measured
 * binding must be enabled, unexpired and bound to the verdict's plan; and a host probe read
 * now must still give that agent the approved contracts, guarantees and hard cost cap. The
 * binding is reloaded after the probe: disabled, replaced or expired while awaiting refuses.
 * A verdict whose experiment has no binding on file lacks the trusted fact, so it stays
 * non-acting. The probe starts nothing: minting launches no session and spends nothing.
 */
export async function observeCurrentProviders(input: {
  records: EvaluationRecords
  projectKey: string
  verdict: EvaluationVerdict
  probe: ProviderProbe
  contracts: Readonly<Record<string, number>>
  now: number
}): Promise<ProviderObservation> {
  const { records, projectKey, verdict, probe, contracts, now } = input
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
  let support: TrialAccessSupport
  try {
    support = await probe({ projectKey, agent: binding.agent })
  } catch {
    return refused(decisionReason('deployment_providers_unknown', verdict.experimentId))
  }
  const problems: DecisionReason[] = []
  if (now > binding.expiresAt) {
    problems.push(decisionReason('measured_approval_expired', 'expiresAt'))
  }
  if (binding.planDigest !== verdict.planDigest) {
    problems.push(decisionReason('measured_plan_changed', binding.planDigest))
  }
  problems.push(...trialGuaranteeProblems(contracts, support))
  for (const [name, version] of Object.entries(binding.contracts)) {
    if (contracts[name] !== version) {
      problems.push(decisionReason('measured_contract_changed', name))
    }
  }
  if (support.hardCostCap !== binding.support.hardCostCap) {
    problems.push(decisionReason('measured_capability_changed', 'hardCostCap'))
  }
  if (problems.length > 0) {
    return { ok: false, reasons: problems }
  }
  const live = loadMeasuredBinding({ records, projectKey }, verdict.experimentId)
  if (live === null || live.state !== 'enabled' || now > live.expiresAt) {
    return refused(decisionReason('deployment_providers_unknown', verdict.experimentId))
  }
  if (
    bindingDigestOf(live) !== bindingDigestOf(binding) ||
    live.agent !== binding.agent ||
    live.model !== binding.model ||
    live.planDigest !== verdict.planDigest
  ) {
    return refused(decisionReason('measured_binding_changed', bindingDigestOf(live)))
  }
  return {
    ok: true,
    observation: {
      projectKey,
      experimentId: verdict.experimentId,
      verdictId: verdict.id,
      verdictDigest: evaluationVerdictDigest(verdict),
      planDigest: verdict.planDigest,
      bindingDigest: bindingDigestOf(live),
      agent: live.agent,
      model: live.model,
      observedAt: now
    }
  }
}

/** The store-side trial gate: qualified-verdict binding plus `observationProblems`. */
export function trialObservationProblems(input: {
  records: EvaluationRecords
  projectKey: string
  qualified: { verdictId: string; verdictDigest: string } | null
  observation: CurrentProviderObservation | null
  now: number
}): DecisionReason[] {
  const { records, projectKey, qualified, observation, now } = input
  if (qualified === null) {
    return [decisionReason('deployment_not_qualified', projectKey)]
  }
  if (observation === null) {
    return [decisionReason('deployment_providers_unknown', qualified.verdictId)]
  }
  if (
    observation.verdictId !== qualified.verdictId ||
    observation.verdictDigest !== qualified.verdictDigest
  ) {
    return [decisionReason('deployment_provider_drift', observation.bindingDigest)]
  }
  return observationProblems(records, projectKey, observation, now)
}
