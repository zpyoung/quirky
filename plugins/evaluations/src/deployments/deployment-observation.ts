import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { bindingDigestOf, loadMeasuredBinding } from '../experiments/measured-approval'
import { trialGuaranteeProblems, type TrialAccessSupport } from '../experiments/measured-guarantees'
import type { EvaluationRecords } from '../records/evaluation-records'

/**
 * A current-provider observation, minted only by `observeCurrentProviders` in this process.
 * It is never wire data: no panel or client input can carry one, so echoing the deployment's
 * pinned digest proves nothing. The digest inside is still the qualifying verdict's pin; what
 * is fresh is the re-verification behind it — the measured binding that produced the verdict
 * still stands, unexpired, under the host contracts, guarantees and capability it approved.
 */
export type CurrentProviderObservation = {
  providersDigest: string
  bindingDigest: string
  agent: string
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
 * Mints a current-provider observation for one qualifying verdict, or refuses with the reason.
 * Freshness is re-verified, never restated: the verdict must be measured and launched with its
 * providers recorded; the experiment's measured binding must still be enabled, unexpired and
 * bound to the verdict's plan; and a host probe read now must still give the binding's agent
 * the approved contracts, guarantees and hard cost cap. A verdict whose
 * experiment has no binding on file lacks the trusted host fact, so it stays non-acting. The
 * probe starts nothing: minting an observation launches no session and spends nothing.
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
  const { providers } = verdict.basis
  if (verdict.nature !== 'measured') {
    return refused(decisionReason('evidence_simulated', verdict.id))
  }
  if (verdict.origin !== 'launched') {
    return refused(decisionReason('evidence_recorded', verdict.id))
  }
  if (providers === null) {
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
  // The same freshness checks a dispatch re-verifies (`bindingProblems`), minus its
  // spend/timeout comparison against a trial send: an observation dispatches nothing.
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
  return {
    ok: true,
    observation: {
      providersDigest: providers,
      bindingDigest: bindingDigestOf(binding),
      agent: binding.agent,
      observedAt: now
    }
  }
}
