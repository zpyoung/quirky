import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  bindingDigestOf,
  loadMeasuredBinding,
  measuredTrialBySession
} from '../experiments/measured-approval'
import { trialGuaranteeProblems, type TrialAccessSupport } from '../experiments/measured-guarantees'
import type { EvaluationRecords } from '../records/evaluation-records'

/**
 * A bound provider observation for one qualifying verdict, for controlled fixture mechanics
 * and a future execution owner that can supply an actual launched session. No production
 * panel path mints one: no granted host probe attests current provider identity
 * (`accessSupport` attests only startability guarantees), so production callers abstain
 * instead of treating a guarantee probe as identity. Copying these fields proves nothing:
 * admission recomputes identity from durable records — approved provider pin, verdict,
 * binding and the sealed trial row of the named session — and refuses on any mismatch.
 */
export type CurrentProviderObservation = {
  projectKey: string
  experimentId: string
  verdictId: string
  verdictDigest: string
  planDigest: string
  /** The exact approved provider pin of the qualifying verdict, never a fresh claim. */
  providersDigest: string
  bindingDigest: string
  agent: string
  model: string | null
  /** The launched session whose sealed trial row was measured under this binding. */
  sessionId: string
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

function sessionProblems(
  records: EvaluationRecords,
  projectKey: string,
  observation: Pick<CurrentProviderObservation, 'experimentId' | 'bindingDigest' | 'sessionId'>
): DecisionReason[] {
  const row = measuredTrialBySession({ records, projectKey }, observation.sessionId)
  if (
    row === null ||
    row.experimentId !== observation.experimentId ||
    row.bindingDigest !== observation.bindingDigest ||
    row.phase !== 'sealed' ||
    row.problem !== null
  ) {
    return [decisionReason('deployment_provider_drift', observation.sessionId)]
  }
  return []
}

/**
 * Rechecks an observation against durable records at decision time. Empty means every fact
 * still stands: same project, enabled and unexpired binding with recomputed digest, agent,
 * model and plan, the named session still sealed under that binding, and the exact approved
 * provider pin. Null, other-project and missing or disabled bindings are unknown; identity,
 * pin or session mismatches are drift. Callers run this inside their admission transaction.
 */
export function observationProblems(
  records: EvaluationRecords,
  projectKey: string,
  observation: CurrentProviderObservation | null,
  providersPin: string | null,
  now: number
): DecisionReason[] {
  if (observation === null) {
    return [decisionReason('deployment_providers_unknown', projectKey)]
  }
  if (observation.projectKey !== projectKey) {
    return [decisionReason('deployment_provider_drift', observation.bindingDigest)]
  }
  if (observation.providersDigest !== providersPin) {
    return [decisionReason('deployment_provider_drift', observation.providersDigest)]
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
  return sessionProblems(records, projectKey, observation)
}

/** The store-side trial gate: qualified-verdict and pin binding plus `observationProblems`. */
export function trialObservationProblems(input: {
  records: EvaluationRecords
  projectKey: string
  qualified: { verdictId: string; verdictDigest: string } | null
  providersPin: string | null
  observation: CurrentProviderObservation | null
  now: number
}): DecisionReason[] {
  const { records, projectKey, qualified, providersPin, observation, now } = input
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
  return observationProblems(records, projectKey, observation, providersPin, now)
}

/**
 * Mints a bound observation for one qualifying verdict and one actual launched session, or
 * refuses with the reason. The verdict must be measured and launched with providers
 * recorded; its experiment's measured binding must be enabled and bound to the verdict's
 * plan; and a host probe read now must still give that agent the approved contracts,
 * guarantees and hard cost cap. The clock is a captured function invoked only after the
 * probe await, so expiry is judged on post-await time, never a pre-await number. The
 * binding and session row are reloaded after the probe: disabled, replaced or expired
 * while awaiting, or a session not sealed under the binding, refuses. The probe starts
 * nothing: minting launches no session and spends nothing.
 */
export async function observeCurrentProviders(input: {
  records: EvaluationRecords
  projectKey: string
  verdict: EvaluationVerdict
  sessionId: string
  probe: ProviderProbe
  contracts: Readonly<Record<string, number>>
  clock: () => number
}): Promise<ProviderObservation> {
  const { records, projectKey, verdict, sessionId, probe, contracts, clock } = input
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
  let now: number
  try {
    now = clock()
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
  const sessionClaim = {
    experimentId: verdict.experimentId,
    bindingDigest: bindingDigestOf(live),
    sessionId
  }
  if (sessionProblems(records, projectKey, sessionClaim).length > 0) {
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
      bindingDigest: bindingDigestOf(live),
      agent: live.agent,
      model: live.model,
      sessionId,
      observedAt: now
    }
  }
}
