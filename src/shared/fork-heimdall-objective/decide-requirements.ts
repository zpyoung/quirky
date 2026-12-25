import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import type { Snapshot } from '../fork-heimdall/snapshot'
import {
  latestObjectiveAttempt,
  objectiveAttemptDisposition,
  objectiveNoAction,
  type ObjectiveAttempt,
  type ObjectiveDecisionOutcome
} from './decision-context'
import type { ObjectiveWorld } from './detail-types'

/**
 * Approved scope comes before decomposition: an open proposal holds planning until someone decides.
 * An advisory run whose host cannot track requirements carries on and only reports that it cannot.
 */
export function decideObjectiveRequirements(
  snapshot: Snapshot<ObjectiveWorld>,
  ledger: WatcherLedger,
  attempts: readonly ObjectiveAttempt[]
): ObjectiveDecisionOutcome | null {
  const state = snapshot.world.requirements
  if (!state) {
    return null
  }
  if (state.status === 'unsupported') {
    return state.mode === 'enforced' ? objectiveNoAction('plan', 'requirements-unsupported') : null
  }
  const pending = state.pending
  if (!pending || (state.mode === 'advisory' && snapshot.world.capabilities?.plan === 'off')) {
    return null
  }
  const approval = latestObjectiveAttempt(
    attempts,
    (action) => action.kind === 'approve-requirements' && action.digest === pending.digest
  )
  if (approval) {
    const disposition = objectiveAttemptDisposition(approval.attempt, ledger)
    if (disposition === 'in-flight' || disposition === 'indeterminate') {
      return objectiveNoAction('plan', 'requirements-approval-in-flight', pending.proposalId)
    }
    if (disposition === 'landed') {
      return objectiveNoAction('plan', 'projection-refresh-pending', pending.proposalId)
    }
  }
  return {
    action: {
      kind: 'approve-requirements',
      capability: 'plan',
      visibility: 'local',
      recovery: 'replay-safe',
      contentIdentity: snapshot.contentIdentity,
      evidenceKey: `requirements:${pending.baseRevision}:${pending.digest}`,
      proposalId: pending.proposalId,
      baseRevision: pending.baseRevision,
      digest: pending.digest,
      summary: pending.summary,
      reducedIds: pending.reducedIds,
      approvalRequired: true
    }
  }
}

/** Required IDs an enforced run still owes on this plan; empty when nothing holds it back. */
export function owedRequirementIds(
  world: Pick<ObjectiveWorld, 'requirements'>,
  kind: 'revision' | 'patch',
  id: string
): readonly string[] {
  const state = world.requirements
  if (state?.mode !== 'enforced') {
    return []
  }
  return (
    state.targets.find((target) => target.kind === kind && target.id === id)?.uncoveredIds ?? []
  )
}
