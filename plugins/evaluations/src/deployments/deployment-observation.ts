import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import {
  bindingDigestOf,
  loadMeasuredBinding,
  sealedTrialSessions
} from '../experiments/measured-approval'
import type { EvaluationRecords } from '../records/evaluation-records'

/**
 * A bound provider observation describing durable facts admission rechecks: project,
 * experiment, verdict, exact approved provider pin, measured binding and the sealed trial
 * row of an actual launched session. Presenting one claims nothing about current live
 * identity — no granted host probe attests that, so production callers abstain rather than
 * authorize from claimed fields or guarantee probes. Admission recomputes every fact from
 * durable records inside its transaction and refuses on any mismatch.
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

const unknownAt = (subject: string): DecisionReason =>
  decisionReason('deployment_providers_unknown', subject)

/** Epoch-millisecond validity: finite, integral and non-negative, matching stored times. */
const isValidEpochMs = (value: number): boolean =>
  Number.isFinite(value) && Number.isInteger(value) && value >= 0

/**
 * Rechecks an observation against durable records at decision time. Empty means every fact
 * still stands: valid times, same project, enabled and unexpired binding with recomputed
 * digest, agent, model and plan, the named session still in the binding's sealed-session
 * set read from durable trial rows, and the exact approved provider pin. Null, invalid
 * times, other-project and missing or disabled bindings are unknown; identity, pin or
 * session mismatches are drift. Callers run this inside their admission transaction.
 */
export function observationProblems(
  records: EvaluationRecords,
  projectKey: string,
  observation: CurrentProviderObservation | null,
  providersPin: string | null,
  now: number
): DecisionReason[] {
  if (!isValidEpochMs(now)) {
    return [unknownAt(projectKey)]
  }
  if (observation === null) {
    return [unknownAt(projectKey)]
  }
  if (!isValidEpochMs(observation.observedAt)) {
    return [unknownAt(observation.experimentId)]
  }
  if (observation.projectKey !== projectKey) {
    return [decisionReason('deployment_provider_drift', observation.bindingDigest)]
  }
  if (observation.providersDigest !== providersPin) {
    return [decisionReason('deployment_provider_drift', observation.providersDigest)]
  }
  if (observation.observedAt > now) {
    return [unknownAt(observation.experimentId)]
  }
  const binding = loadMeasuredBinding({ records, projectKey }, observation.experimentId)
  if (binding === null || binding.state !== 'enabled') {
    return [unknownAt(observation.experimentId)]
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
  const sessions = sealedTrialSessions({ records, projectKey }, binding, observation.experimentId)
  if (!sessions.includes(observation.sessionId)) {
    return [decisionReason('deployment_provider_drift', observation.sessionId)]
  }
  return []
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
    return [unknownAt(qualified.verdictId)]
  }
  if (
    observation.verdictId !== qualified.verdictId ||
    observation.verdictDigest !== qualified.verdictDigest
  ) {
    return [decisionReason('deployment_provider_drift', observation.bindingDigest)]
  }
  return observationProblems(records, projectKey, observation, providersPin, now)
}
