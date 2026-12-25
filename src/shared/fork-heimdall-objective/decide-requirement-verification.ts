import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import type { Snapshot } from '../fork-heimdall/snapshot'
import {
  latestObjectiveAttempt,
  objectiveAttemptDisposition,
  objectiveNoAction,
  type ObjectiveAttempt,
  type ObjectiveDecisionOutcome
} from './decision-context'
import { decideRequirementRepair } from './decide-requirement-repair'
import { owedRequirementIds } from './decide-requirements'
import type {
  ObjectivePendingReport,
  ObjectiveRevisionProjection,
  ObjectiveWorld
} from './detail-types'
import {
  isRequirementReviewOfCurrentPlan,
  objectiveRequirementReviewEvidenceKey,
  objectiveVerdictIngestionEvidenceKey
} from './review-identity'
import type { ObjectiveAction } from './objective-actions'
import { requirementProofHolds, unprovenRequirementIds } from './requirement-verification'

/** Extra passes over one unchanged workspace before a person has to ask for another. */
export const REQUIREMENT_VERIFICATION_PASS_CAP = 2

/** Why an enforced run may not take this delivery step. Null for any other action or run. */
export function requirementLandingHoldReason(
  world: ObjectiveWorld,
  action: ObjectiveAction
): 'requirements-uncovered' | 'requirements-unverified' | null {
  if (!('rung' in action)) {
    return null
  }
  if (owedRequirementIds(world, 'revision', action.revisionId).length > 0) {
    return 'requirements-uncovered'
  }
  return requirementProofHolds(world.requirements) ? null : 'requirements-unverified'
}

/** Settles the latest extra pass: null once its answer is stored, or once it can no longer give one. */
function decideOpenVerificationPass(
  snapshot: Snapshot<ObjectiveWorld>,
  ledger: WatcherLedger,
  attempts: readonly ObjectiveAttempt[],
  reports: readonly ObjectivePendingReport[],
  revision: ObjectiveRevisionProjection
): ObjectiveDecisionOutcome | null {
  const pass = latestObjectiveAttempt(
    attempts,
    (action) =>
      action.kind === 'dispatch-reviewer' &&
      action.requirementVerification === true &&
      isRequirementReviewOfCurrentPlan(revision, action.evidenceKey)
  )
  if (!pass) {
    return null
  }
  const { dispatchId } = pass.attempt
  if (snapshot.world.plan.verdicts.some((verdict) => verdict.dispatchId === dispatchId)) {
    return null
  }
  const report = reports.find((candidate) => candidate.dispatchId === dispatchId)
  if (!report) {
    const disposition = objectiveAttemptDisposition(pass.attempt, ledger)
    return disposition === 'not-landed'
      ? null
      : objectiveNoAction('review', 'review-in-flight', pass.action.evidenceKey)
  }
  if (
    report.outcome !== 'succeeded' ||
    report.reportPath === null ||
    report.evidenceIssue !== undefined ||
    report.reportValidation !== undefined
  ) {
    return null
  }
  const ingestion = latestObjectiveAttempt(
    attempts,
    (action) => action.kind === 'ingest-verdict' && action.dispatchId === report.dispatchId
  )
  if (ingestion) {
    return objectiveAttemptDisposition(ingestion.attempt, ledger) === 'not-landed'
      ? null
      : objectiveNoAction('review', 'projection-refresh-pending', report.dispatchId)
  }
  return {
    action: {
      kind: 'ingest-verdict',
      capability: 'review',
      visibility: 'local',
      recovery: 'replay-safe',
      contentIdentity: snapshot.contentIdentity,
      evidenceKey: objectiveVerdictIngestionEvidenceKey(
        revision,
        'reviewer',
        report.dispatchId,
        report.dispatchedContentIdentity
      ),
      revisionId: revision.id,
      role: 'reviewer',
      dispatchId: report.dispatchId,
      reportPath: report.reportPath,
      reviewedContentIdentity: report.dispatchedContentIdentity
    }
  }
}

/**
 * Holds an enforced run until every required ID has a current independent pass on the integrated
 * workspace. The ordinary review is asked first, so this only spends another review on what that
 * one left open. Once nothing more can be checked, confirmed gaps go to a bounded repair. A requirement
 * no task covers is left to the planning hold.
 */
export function decideRequirementVerification(
  snapshot: Snapshot<ObjectiveWorld>,
  ledger: WatcherLedger,
  attempts: readonly ObjectiveAttempt[],
  reports: readonly ObjectivePendingReport[],
  revision: ObjectiveRevisionProjection,
  ownerConfigured: boolean
): ObjectiveDecisionOutcome | null {
  const state = snapshot.world.requirements
  if (state?.mode !== 'enforced') {
    return null
  }
  const { verification, approvedRevision } = state
  if (!verification || approvedRevision === null) {
    return objectiveNoAction('review', 'requirements-unverified')
  }
  const open = decideOpenVerificationPass(snapshot, ledger, attempts, reports, revision)
  if (open) {
    return open
  }
  const owedIds = owedRequirementIds(snapshot.world, 'revision', revision.id)
  const unproven = unprovenRequirementIds(verification).filter((id) => !owedIds.includes(id))
  if (unproven.length === 0) {
    return null
  }
  const unchecked = verification.requirements.filter(
    ({ id, verdict }) => unproven.includes(id) && verdict === 'unverified'
  )
  const repair = () =>
    decideRequirementRepair(snapshot, ledger, attempts, reports, revision, ownerConfigured)
  if (unchecked.length === 0) {
    return repair() ?? objectiveNoAction('review', 'requirements-unmet', unproven.join(', '))
  }
  if (snapshot.world.capabilities?.review === 'off') {
    return (
      repair() ??
      objectiveNoAction(
        'review',
        'requirements-unverified',
        unchecked.map(({ id }) => id).join(', ')
      )
    )
  }
  const evidenceKey = (ordinal: number): string =>
    objectiveRequirementReviewEvidenceKey(
      revision,
      approvedRevision,
      snapshot.contentIdentity,
      ordinal
    )
  let ordinal = 1
  while (
    latestObjectiveAttempt(attempts, (action) => action.evidenceKey === evidenceKey(ordinal))
  ) {
    ordinal += 1
  }
  const passesSpent = ordinal > REQUIREMENT_VERIFICATION_PASS_CAP
  const correction = passesSpent ? repair() : null
  if (correction) {
    return correction
  }
  return {
    action: {
      kind: 'dispatch-reviewer',
      capability: 'review',
      visibility: 'local',
      contentIdentity: snapshot.contentIdentity,
      evidenceKey: evidenceKey(ordinal),
      revisionId: revision.id,
      requirementVerification: true,
      ...(passesSpent ? { approvalRequired: true } : {})
    }
  }
}
