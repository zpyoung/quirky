import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import {
  latestObjectiveAttempt,
  objectiveActiveDispatchTaskKeys,
  objectiveAttemptDisposition,
  type ObjectiveAttempt
} from './decision-context'
import type { ObjectiveRevisionProjection, ObjectiveWorld } from './detail-types'
import { plannerRepairAttestation } from './revision-amendment'

type AmendedRevision = Pick<ObjectiveRevisionProjection, 'id' | 'amendments'>

/** The ordinal of the amendment that replaced a task after this attempt began, or null. */
export type ObjectiveTaskAmendments = (taskKey: string, attemptId: string) => number | null

function amendmentDigest(
  { action }: Pick<ObjectiveAttempt, 'action'>,
  revisionId: string,
  attestations: ReadonlySet<string>
): string | null {
  if (action.kind === 'amend-plan' && action.revisionId === revisionId) {
    return action.patch.digest
  }
  return action.kind === 'apply-plan-patch' &&
    action.revisionId === revisionId &&
    attestations.has(plannerRepairAttestation(action.patchId))
    ? action.digest
    : null
}

/** Compares ledger positions, because the clocks of the ledger and the database are not one clock. */
export function objectiveTaskAmendments(
  revision: AmendedRevision,
  attempts: readonly ObjectiveAttempt[],
  ledger: WatcherLedger
): ObjectiveTaskAmendments {
  const amendments = (revision.amendments ?? []).filter(
    ({ touchedTaskKeys }) => touchedTaskKeys.length > 0
  )
  if (amendments.length === 0) {
    return () => null
  }
  const startedAt = new Map<string, number>()
  ledger.entries.forEach((entry, index) => {
    if (entry.kind === 'attempt' && !startedAt.has(entry.attemptId)) {
      startedAt.set(entry.attemptId, index)
    }
  })
  const attestations = new Set(amendments.map(({ attestation }) => attestation))
  const appliedAt = new Map<string, number>()
  for (const candidate of attempts) {
    const digest = amendmentDigest(candidate, revision.id, attestations)
    const at = startedAt.get(candidate.attempt.attemptId)
    if (
      digest !== null &&
      at !== undefined &&
      // a replay changes nothing, so only the first landing counts
      at < (appliedAt.get(digest) ?? Infinity) &&
      objectiveAttemptDisposition(candidate.attempt, ledger) === 'landed'
    ) {
      appliedAt.set(digest, at)
    }
  }
  return (taskKey, attemptId) => {
    const began = startedAt.get(attemptId)
    const later = amendments.filter(
      ({ digest, touchedTaskKeys }) =>
        touchedTaskKeys.includes(taskKey) &&
        began !== undefined &&
        (appliedAt.get(digest) ?? -1) > began
    )
    return later.length === 0 ? null : Math.max(...later.map(({ ordinal }) => ordinal))
  }
}

export function amendedTaskEvidenceKey(
  revisionId: string,
  taskKey: string,
  ordinal: number
): string {
  return `${revisionId}:${taskKey}:a${ordinal}`
}

/** The task's own part of the action that starts it over; `retryOf` is absent for a new root. */
export type AmendedTaskDispatch = { evidenceKey: string; retryOf?: string }

/**
 * How to start a task over whose last dispatch was told something the plan no longer says. Null
 * when that is not the case; `waiting` while the old worker, or its unapplied work, is still there.
 */
export function amendedTaskDispatch(args: {
  world: Pick<ObjectiveWorld, 'dependencyWaits' | 'parallel'>
  attempts: readonly ObjectiveAttempt[]
  ledger: WatcherLedger
  revisionId: string
  taskKey: string
  amendments: ObjectiveTaskAmendments
}): AmendedTaskDispatch | 'waiting' | null {
  const { world, attempts, ledger, revisionId, taskKey } = args
  const last = latestObjectiveAttempt(
    attempts,
    (action) =>
      action.kind === 'dispatch-node' &&
      action.revisionId === revisionId &&
      action.taskKey === taskKey
  )
  const ordinal = last && args.amendments(taskKey, last.attempt.attemptId)
  if (last?.action.kind !== 'dispatch-node' || ordinal === null) {
    return null
  }
  const disposition = objectiveAttemptDisposition(last.attempt, ledger)
  const { dispatchId } = last.attempt
  const dispatches = world.parallel?.dispatches ?? []
  const wait =
    dispatchId === undefined
      ? undefined
      : world.dependencyWaits?.find((candidate) => candidate.dispatchId === dispatchId)
  if (
    disposition === 'in-flight' ||
    disposition === 'indeterminate' ||
    objectiveActiveDispatchTaskKeys(dispatches, revisionId).has(taskKey) ||
    (wait !== undefined && wait.state !== 'cancelled')
  ) {
    return 'waiting'
  }
  const record = dispatches.find((candidate) => candidate.dispatchId === dispatchId)
  const completed =
    dispatchId !== undefined &&
    wait === undefined &&
    (record === undefined || record.state === 'applied') &&
    attempts.some(
      ({ action, attempt }) =>
        (action.kind === 'ingest-report' || action.kind === 'accept-report') &&
        action.dispatchId === dispatchId &&
        objectiveAttemptDisposition(attempt, ledger) === 'landed'
    )
  return {
    evidenceKey: amendedTaskEvidenceKey(revisionId, taskKey, ordinal),
    // finished edits are the new start; unfinished ones are still this task's to report
    ...(completed ? {} : { retryOf: last.action.retryOf ?? last.action.evidenceKey })
  }
}
