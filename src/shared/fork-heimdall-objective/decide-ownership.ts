import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import type { Snapshot } from '../fork-heimdall/snapshot'
import { OWNERSHIP_APPROVAL_SUMMARY_MAX } from './approve-ownership-action'
import {
  objectiveAttemptDisposition,
  objectiveNoAction,
  type ObjectiveAttempt,
  type ObjectiveDecisionOutcome
} from './decision-context'
import type { ObjectiveWorld } from './detail-types'
import type { ObjectiveAction } from './objective-actions'
import {
  ownershipAssessmentFor,
  ownershipTargetForAction,
  unsettledOwnershipFindings
} from './ownership-decisions'
import type { OwnershipFinding } from './ownership-review-types'

const WRITERS_SHOWN_MAX = 32
const SHORTENED = '\n(Shortened. Read the other findings in the trace.)'

function approvalSummary(findings: readonly OwnershipFinding[]): string {
  const text = findings
    .map(({ taskKeys, detail }) =>
      taskKeys.length > 0 ? `${taskKeys.join(', ')}: ${detail}` : detail
    )
    .join('\n')
  return text.length <= OWNERSHIP_APPROVAL_SUMMARY_MAX
    ? text
    : `${text.slice(0, OWNERSHIP_APPROVAL_SUMMARY_MAX - SHORTENED.length)}${SHORTENED}`
}

/** True when an enforced run still has an unanswered finding about what this action would change. */
export function ownershipHolds(
  world: Pick<ObjectiveWorld, 'ownership'>,
  action: ObjectiveAction,
  contentIdentity: string
): boolean {
  const review = world.ownership
  const target = ownershipTargetForAction(action, contentIdentity)
  if (review?.mode !== 'enforce' || !target) {
    return false
  }
  const assessment = ownershipAssessmentFor(review, target)
  return !assessment || unsettledOwnershipFindings(assessment, review.decisions).length > 0
}

/**
 * The last step of a decision: an enforced run asks about open ownership findings before the action
 * that would act on them. Off and advisory runs get the same decision object back.
 */
export function decideObjectiveOwnership(
  snapshot: Snapshot<ObjectiveWorld>,
  ledger: WatcherLedger,
  attempts: readonly ObjectiveAttempt[],
  decision: ObjectiveDecisionOutcome
): ObjectiveDecisionOutcome {
  const { action } = decision
  const { ownership } = snapshot.world
  if (!action || !ownership || !ownershipHolds(snapshot.world, action, snapshot.contentIdentity)) {
    return decision
  }
  const target = ownershipTargetForAction(action, snapshot.contentIdentity)
  const assessment = target && ownershipAssessmentFor(ownership, target)
  if (!assessment) {
    return objectiveNoAction('ownership', 'ownership-review-pending', target?.id)
  }
  const dispositions = attempts
    .filter(
      ({ action: prior }) =>
        prior.kind === 'approve-ownership' && prior.digest === assessment.digest
    )
    .map(({ attempt }) => objectiveAttemptDisposition(attempt, ledger))
  const disposition = dispositions.at(-1)
  if (disposition === 'in-flight' || disposition === 'indeterminate') {
    return objectiveNoAction('ownership', 'ownership-approval-in-flight', assessment.digest)
  }
  if (disposition === 'landed') {
    return objectiveNoAction('ownership', 'projection-refresh-pending', assessment.digest)
  }
  // The gate never repeats a failed key, so a save that failed needs a new one.
  const failed = dispositions.filter((prior) => prior === 'not-landed').length
  const evidenceKey = `ownership:${assessment.target.kind}:${assessment.digest}${failed > 0 ? `:retry-${failed}` : ''}`
  const open = unsettledOwnershipFindings(assessment, ownership.decisions)
  const named = new Set(open.flatMap(({ mechanism }) => mechanism?.id ?? []))
  return {
    action: {
      kind: 'approve-ownership',
      capability: 'plan',
      visibility: 'local',
      recovery: 'replay-safe',
      contentIdentity: snapshot.contentIdentity,
      evidenceKey,
      target: assessment.target,
      digest: assessment.digest,
      summary: approvalSummary(open),
      writers: assessment.mechanisms
        .filter(({ id }) => named.has(id))
        .flatMap(({ writers }) => writers.map(({ path }) => path))
        .slice(0, WRITERS_SHOWN_MAX),
      approvalRequired: true
    }
  }
}
