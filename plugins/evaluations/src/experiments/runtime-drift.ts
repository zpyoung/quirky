import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { FrozenPlan } from './experiment-plan'
import type { TrialEvidence, TrialResult } from './trial-result'

type RuntimeDrift = { trials: string[]; reasons: DecisionReason[]; isMaterial: boolean }

/** An unrecorded runtime counts as drift, because nobody can say it matched. */
export function trialDrift({ plan }: FrozenPlan, result: TrialResult): DecisionReason[] {
  const evidenceIds = result.evidence.map(({ id }) => id)
  return (['environment', 'providers'] as const).flatMap((key) => {
    const actual = result.runtime[key]
    return actual === plan.basis[key]
      ? []
      : [
          decisionReason(
            actual === null ? `${key}_unrecorded` : `${key}_drifted`,
            result.operationId,
            evidenceIds
          )
        ]
  })
}

/** Pass the evidence of the arms being compared. Drift elsewhere doesn't touch their pairs. */
export function runtimeDrift(frozen: FrozenPlan, evidence: readonly TrialEvidence[]): RuntimeDrift {
  const drifted = evidence.flatMap(({ trial, result }) => {
    const reasons = result === null ? [] : trialDrift(frozen, result)
    return reasons.length === 0 ? [] : [{ trial, reasons }]
  })
  const blocks = new Set(evidence.map(({ trial }) => trial.blockId)).size
  const affected = new Set(drifted.map(({ trial }) => trial.blockId)).size
  return {
    trials: drifted.map(({ trial }) => trial.operationId),
    reasons: drifted.flatMap(({ reasons }) => reasons),
    isMaterial: affected > blocks * frozen.plan.minimumEvidence.maximumOmittedShare
  }
}
