import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import type { Snapshot } from '../fork-heimdall/snapshot'
import {
  amendedTaskDispatch,
  objectiveTaskAmendments,
  type AmendedTaskDispatch
} from './amended-task-dispatch'
import { explainHeldTasks, type ObjectiveConflictSchedule } from './conflict-scheduling'
import {
  decideSuspendedTask,
  dispatchNeverStarted,
  scheduleSuspendedTasks
} from './decide-dependency-waits'
import { decideObjectiveNodeDispatch } from './decide-node-dispatch'
import { decidePlannerAction } from './decide-planner'
import { objectiveRetryExhaustedDeviation } from './deviation-context'
import {
  latestObjectiveAttempt,
  objectiveActiveDispatchTaskKeys,
  objectiveAttemptDisposition,
  objectiveAttemptFailureClass,
  objectiveInFlightTaskKeys,
  objectiveIngestReportReemission,
  objectiveNoAction,
  objectiveNodeRetryCount,
  objectiveRetryableFailure,
  OBJECTIVE_INFRA_REDISPATCH_CAP,
  type ObjectiveAttempt,
  type ObjectiveDecisionOutcome
} from './decision-context'
import type {
  ObjectivePendingReport,
  ObjectiveRevisionProjection,
  ObjectiveWorld
} from './detail-types'
import {
  decideObjectiveNodeFailure,
  decideObjectiveReportRejection,
  projectedObjectiveReportRejection,
  rejectedObjectiveReportResult,
  unattributedConflictSummary
} from './node-failure-context'
import type { ObjectiveAction } from './objective-actions'
import { retriedNodeDispatch } from './node-dispatch-retry'
import { objectiveRepairEpisodeOpen } from './objective-repair-state'
import { objectivePausedDispatchRetry, objectiveRemainingChainLengths } from './parallel-scheduling'

export function decideObjectiveNodes(
  snapshot: Snapshot<ObjectiveWorld>,
  ledger: WatcherLedger,
  attempts: readonly ObjectiveAttempt[],
  reports: readonly ObjectivePendingReport[],
  revision: ObjectiveRevisionProjection,
  ownerConfigured = false,
  observeConflicts?: (schedule: ObjectiveConflictSchedule) => void
): ObjectiveDecisionOutcome | null {
  const nodes = snapshot.world.plan.nodes.filter((node) => node.revisionId === revision.id)
  const byKey = new Map(nodes.map((node) => [node.taskKey, node]))
  const planOrder = new Map(nodes.map((node, index) => [node.taskKey, index]))
  const failureOutcomes: ObjectiveDecisionOutcome[] = []
  const inFlightTaskKeys = objectiveInFlightTaskKeys(ledger, revision.id)
  const unavailableTaskKeys = new Set(inFlightTaskKeys)
  const retryByTaskKey = new Map<string, ObjectiveDecisionOutcome>()
  const activeTaskKeys = new Set(inFlightTaskKeys)
  const failedTaskKeys = new Set<string>()
  const projectedDispatches = snapshot.world.parallel?.dispatches ?? []
  for (const taskKey of objectiveActiveDispatchTaskKeys(projectedDispatches, revision.id)) {
    activeTaskKeys.add(taskKey)
  }
  const amendments = objectiveTaskAmendments(revision, attempts, ledger)
  const amendedDispatches = new Map<string, AmendedTaskDispatch>()
  const failureContext = { snapshot, ledger, attempts, reports, revision, ownerConfigured }

  for (const report of reports) {
    const dispatch = attempts.findLast(
      (candidate) =>
        candidate.action.kind === 'dispatch-node' &&
        candidate.action.revisionId === revision.id &&
        candidate.action.taskKey === report.taskKey &&
        candidate.attempt.dispatchId === report.dispatchId
    )
    if (
      report.actionKind !== 'dispatch-node' ||
      report.taskKey === null ||
      dispatch?.action.kind !== 'dispatch-node' ||
      dispatch.attempt.dispatchId !== report.dispatchId
    ) {
      continue
    }
    const node = byKey.get(report.taskKey)
    // a report on what the task said before an amendment decides nothing about it now
    if (!node || amendments(node.taskKey, dispatch.attempt.attemptId) !== null) {
      continue
    }
    unavailableTaskKeys.add(node.taskKey)
    const projectedRejection = projectedObjectiveReportRejection(report)
    if (projectedRejection) {
      failureOutcomes.push(
        decideObjectiveReportRejection({
          ...failureContext,
          node,
          dispatchId: report.dispatchId,
          rejection: projectedRejection
        })
      )
      failedTaskKeys.add(node.taskKey)
      continue
    }
    if (report.evidenceIssue === 'files-modified-malformed') {
      failureOutcomes.push(
        decideObjectiveReportRejection({
          ...failureContext,
          node,
          dispatchId: report.dispatchId,
          rejection: {
            rejectionReason: 'implementer-report-evidence-malformed',
            reportedFiles: [],
            observedFiles: [],
            detail: 'Worker completion filesModified must be an array of workspace-relative paths',
            status: 'rejected'
          }
        })
      )
      failedTaskKeys.add(node.taskKey)
      continue
    }
    if (report.outcome !== 'succeeded' || report.reportPath === null) {
      continue
    }
    const ingestionAction = {
      kind: 'ingest-report' as const,
      capability: 'implement' as const,
      visibility: 'local' as const,
      recovery: 'replay-safe' as const,
      contentIdentity: snapshot.contentIdentity,
      evidenceKey: report.dispatchId,
      revisionId: revision.id,
      dispatchId: report.dispatchId,
      taskKey: node.taskKey,
      orchestrationTaskId: report.orchestrationTaskId,
      reportPath: report.reportPath,
      filesModified: report.filesModified,
      dispatchedContentIdentity: report.dispatchedContentIdentity
    }
    const ingestion = latestObjectiveAttempt(
      attempts,
      (action) => action.kind === 'ingest-report' && action.dispatchId === report.dispatchId
    )
    if (!ingestion) {
      return { action: ingestionAction }
    }
    const ingestionDisposition = objectiveAttemptDisposition(ingestion.attempt, ledger)
    if (ingestionDisposition === 'not-landed') {
      const durableReport = projectedDispatches.find(
        (candidate) =>
          candidate.revisionId === revision.id &&
          candidate.dispatchId === report.dispatchId &&
          candidate.report !== null &&
          candidate.reportDigest !== null
      )
      const retryable =
        (durableReport?.state === 'running' || durableReport?.state === 'resolving-conflict') &&
        objectiveAttemptFailureClass(ingestion.attempt, ledger) !== 'criteria'
      const reemission = retryable
        ? objectiveIngestReportReemission(ingestionAction, attempts, ledger)
        : null
      if (reemission) {
        return { action: reemission }
      }
      if (durableReport?.state === 'resolving-conflict') {
        continue
      }
      if (
        durableReport?.state === 'waiting-to-apply' ||
        durableReport?.state === 'applying' ||
        durableReport?.state === 'applied'
      ) {
        activeTaskKeys.add(node.taskKey)
        continue
      }
      failureOutcomes.push(
        decideObjectiveReportRejection({
          ...failureContext,
          node,
          dispatchId: report.dispatchId,
          rejection: rejectedObjectiveReportResult(ingestion.attempt, ledger)
        })
      )
      failedTaskKeys.add(node.taskKey)
    } else if (ingestionDisposition === 'in-flight' || ingestionDisposition === 'indeterminate') {
      return objectiveNoAction('implementation', 'node-in-flight', node.taskKey)
    } else {
      activeTaskKeys.add(node.taskKey)
    }
  }

  const train = (snapshot.world.parallel?.dispatches ?? [])
    .filter(
      (dispatch) =>
        dispatch.revisionId === revision.id &&
        (dispatch.state === 'waiting-to-apply' ||
          dispatch.state === 'applying' ||
          dispatch.state === 'resolving-conflict')
    )
    .sort(
      (left, right) =>
        (left.completedAtMs ?? Number.MAX_SAFE_INTEGER) -
          (right.completedAtMs ?? Number.MAX_SAFE_INTEGER) ||
        left.createdAtMs - right.createdAtMs ||
        (planOrder.get(left.taskKey) ?? 0) - (planOrder.get(right.taskKey) ?? 0)
    )
  const trainHead = train[0]
  if (trainHead?.state === 'waiting-to-apply' && trainHead.dispatchId !== null) {
    const applyAction = {
      kind: 'apply-node' as const,
      capability: 'implement' as const,
      visibility: 'local' as const,
      recovery: 'replay-safe' as const,
      contentIdentity: snapshot.contentIdentity,
      evidenceKey: `apply:${trainHead.attemptFingerprint}`,
      revisionId: trainHead.revisionId,
      taskKey: trainHead.taskKey,
      dispatchId: trainHead.dispatchId
    }
    const application = latestObjectiveAttempt(
      attempts,
      (action) =>
        action.kind === 'apply-node' &&
        action.evidenceKey === applyAction.evidenceKey &&
        action.revisionId === trainHead.revisionId &&
        action.taskKey === trainHead.taskKey &&
        action.dispatchId === trainHead.dispatchId
    )
    if (!application) {
      return { action: applyAction }
    }
    const disposition = objectiveAttemptDisposition(application.attempt, ledger)
    if (disposition === 'not-landed') {
      return { action: applyAction }
    }
    if (disposition === 'in-flight' || disposition === 'indeterminate') {
      return objectiveNoAction('implementation', 'node-in-flight', trainHead.taskKey)
    }
  }

  let conflictRetry: ObjectiveDecisionOutcome | null = null
  if (trainHead?.state === 'resolving-conflict') {
    const original = attempts.find(
      (candidate) =>
        candidate.attempt.fingerprint === trainHead.attemptFingerprint &&
        candidate.action.kind === 'dispatch-node'
    )
    const node = byKey.get(trainHead.taskKey)
    if (
      original?.action.kind === 'dispatch-node' &&
      node &&
      amendments(node.taskKey, original.attempt.attemptId) === null
    ) {
      const latest = latestObjectiveAttempt(
        attempts,
        (action) =>
          action.kind === 'dispatch-node' &&
          action.revisionId === revision.id &&
          action.taskKey === node.taskKey
      )
      const conflictAlreadyRedispatched =
        latest !== null && latest.attempt.fingerprint !== trainHead.attemptFingerprint
      const retryOrdinal = objectiveNodeRetryCount(attempts, revision.id, node.taskKey)
      if (retryOrdinal >= OBJECTIVE_INFRA_REDISPATCH_CAP) {
        const conflictingDispatchIds = [
          trainHead.dispatchId,
          ...trainHead.conflictingDispatchIds
        ].filter((dispatchId): dispatchId is string => dispatchId !== null)
        failureOutcomes.push(
          ownerConfigured
            ? {
                action: null,
                deviation: objectiveRetryExhaustedDeviation({
                  taskKey: node.taskKey,
                  retryCount: retryOrdinal,
                  lastFailureClass: null,
                  conflictPaths: trainHead.conflictPaths,
                  conflictingDispatchIds: [...new Set(conflictingDispatchIds)]
                })
              }
            : objectiveNoAction('implementation', 'node-retry-exhausted', node.taskKey)
        )
        failedTaskKeys.add(node.taskKey)
      } else if (!inFlightTaskKeys.has(node.taskKey) && !conflictAlreadyRedispatched) {
        conflictRetry = {
          action: retriedNodeDispatch(original.action, snapshot.contentIdentity, retryOrdinal)
        }
      }
    }
  }

  for (const node of nodes) {
    if (node.state === 'succeeded' || node.state === 'replanned') {
      continue
    }
    const amended = amendedTaskDispatch({
      world: snapshot.world,
      attempts,
      ledger,
      revisionId: revision.id,
      taskKey: node.taskKey,
      amendments
    })
    if (amended === 'waiting') {
      unavailableTaskKeys.add(node.taskKey)
      activeTaskKeys.add(node.taskKey)
      continue
    }
    if (amended) {
      amendedDispatches.set(node.taskKey, amended)
      continue
    }
    const dispatch = latestObjectiveAttempt(
      attempts,
      (action) =>
        action.kind === 'dispatch-node' &&
        action.revisionId === revision.id &&
        action.taskKey === node.taskKey
    )
    const durableDispatch = projectedDispatches.findLast(
      (candidate) =>
        candidate.revisionId === revision.id &&
        candidate.taskKey === node.taskKey &&
        (dispatch === null ||
          candidate.attemptFingerprint === dispatch.attempt.fingerprint ||
          (dispatch.attempt.dispatchId !== undefined &&
            candidate.dispatchId === dispatch.attempt.dispatchId))
    )
    if (node.state === 'failed') {
      failureOutcomes.push(decideObjectiveNodeFailure({ ...failureContext, node, dispatch }))
      unavailableTaskKeys.add(node.taskKey)
      failedTaskKeys.add(node.taskKey)
      continue
    }
    if (!dispatch || dispatch.action.kind !== 'dispatch-node') {
      if (durableDispatch?.state === 'failed') {
        failureOutcomes.push(
          decideObjectiveNodeFailure({ ...failureContext, node, dispatch: null })
        )
        unavailableTaskKeys.add(node.taskKey)
        failedTaskKeys.add(node.taskKey)
      }
      continue
    }
    if (failedTaskKeys.has(node.taskKey)) {
      continue
    }
    const disposition = objectiveAttemptDisposition(dispatch.attempt, ledger)
    const unattributedConflict = durableDispatch
      ? unattributedConflictSummary(durableDispatch)
      : null
    if (
      durableDispatch?.state === 'failed' &&
      (disposition !== 'not-landed' || unattributedConflict !== null)
    ) {
      failureOutcomes.push(
        decideObjectiveNodeFailure({
          ...failureContext,
          node,
          dispatch,
          summary: unattributedConflict
        })
      )
      unavailableTaskKeys.add(node.taskKey)
      failedTaskKeys.add(node.taskKey)
      continue
    }
    if (disposition === 'in-flight' || disposition === 'indeterminate') {
      unavailableTaskKeys.add(node.taskKey)
      activeTaskKeys.add(node.taskKey)
      continue
    }
    const dispatchId = node.dispatchId ?? dispatch.attempt.dispatchId
    const report = reports.find((candidate) => candidate.dispatchId === dispatchId)
    if (disposition === 'landed') {
      unavailableTaskKeys.add(node.taskKey)
      if (!report) {
        failureOutcomes.push(
          decideObjectiveNodeFailure({
            ...failureContext,
            node,
            dispatch,
            summary: 'the dispatch settled as landed but the worker never produced a report'
          })
        )
        failedTaskKeys.add(node.taskKey)
      }
      continue
    }
    const retryAs = (action: ObjectiveAction): void => {
      // a conflict still holds the slot that its own redispatch needs
      if (trainHead?.state === 'resolving-conflict' && trainHead.taskKey === node.taskKey) {
        conflictRetry = { action }
      } else {
        retryByTaskKey.set(node.taskKey, { action })
      }
    }
    const pausedDispatch = objectivePausedDispatchRetry(dispatch, snapshot.contentIdentity)
    if (pausedDispatch) {
      retryAs(pausedDispatch)
      continue
    }
    const retryable =
      objectiveRetryableFailure(dispatch.attempt, ledger) ??
      (dispatchNeverStarted(dispatch, ledger) ? 'infra' : null)
    if (retryable === null) {
      unavailableTaskKeys.add(node.taskKey)
      failureOutcomes.push(decideObjectiveNodeFailure({ ...failureContext, node, dispatch }))
      failedTaskKeys.add(node.taskKey)
      continue
    }
    const retryOrdinal = objectiveNodeRetryCount(attempts, revision.id, node.taskKey)
    if (retryOrdinal >= OBJECTIVE_INFRA_REDISPATCH_CAP) {
      unavailableTaskKeys.add(node.taskKey)
      failureOutcomes.push(
        ownerConfigured
          ? {
              action: null,
              deviation: objectiveRetryExhaustedDeviation({
                taskKey: node.taskKey,
                retryCount: retryOrdinal,
                lastFailureClass: retryable
              })
            }
          : objectiveNoAction('implementation', 'node-retry-exhausted', node.taskKey)
      )
      failedTaskKeys.add(node.taskKey)
      continue
    }
    retryAs(retriedNodeDispatch(dispatch.action, snapshot.contentIdentity, retryOrdinal))
  }
  failureOutcomes.push(
    ...scheduleSuspendedTasks(failureContext, {
      unavailableTaskKeys,
      activeTaskKeys,
      failedTaskKeys,
      retryByTaskKey
    })
  )

  if (conflictRetry) {
    return conflictRetry
  }

  const { outcome: dispatchOutcome, conflictSchedule } = decideObjectiveNodeDispatch({
    snapshot,
    ledger,
    attempts,
    revisionId: revision.id,
    nodes,
    unavailableTaskKeys,
    failedTaskKeys,
    retryByTaskKey,
    amendedDispatches
  })
  if (conflictSchedule) {
    observeConflicts?.(conflictSchedule)
  }
  if (dispatchOutcome) {
    return explainHeldTasks(dispatchOutcome, conflictSchedule)
  }

  const incomplete = nodes.filter(
    (node) => node.state !== 'succeeded' && node.state !== 'replanned'
  )
  // a failed node's outcome starts immediately; running siblings with no pending ingest/apply
  // work are frozen, not waited for (earlier returns above already gave them precedence)
  if (failureOutcomes.length > 0) {
    return explainHeldTasks(failureOutcomes[0], conflictSchedule)
  }
  // an owner can settle the failure a repair was for; its report still has to close the repair
  if (
    incomplete.length > 0 &&
    objectiveRepairEpisodeOpen(snapshot.world, ledger, attempts, revision.id)
  ) {
    const { number } = revision
    return decidePlannerAction(snapshot, ledger, attempts, reports, 'replan-after-failure', number)
  }
  const suspendedOutcome = decideSuspendedTask(failureContext)
  if (suspendedOutcome?.action) {
    return suspendedOutcome
  }
  const activeTaskKey =
    incomplete.find((node) => activeTaskKeys.has(node.taskKey) && !failedTaskKeys.has(node.taskKey))
      ?.taskKey ?? null
  if (activeTaskKey !== null) {
    return explainHeldTasks(
      objectiveNoAction('implementation', 'node-in-flight', activeTaskKey),
      conflictSchedule
    )
  }
  if (suspendedOutcome) {
    return explainHeldTasks(suspendedOutcome, conflictSchedule)
  }
  if (incomplete.length > 0) {
    const lengths = objectiveRemainingChainLengths(nodes)
    const blocked = [...incomplete].sort(
      (left, right) =>
        (lengths.get(right.taskKey) ?? 0) - (lengths.get(left.taskKey) ?? 0) ||
        (planOrder.get(left.taskKey) ?? 0) - (planOrder.get(right.taskKey) ?? 0)
    )[0]
    return explainHeldTasks(
      objectiveNoAction('implementation', 'nodes-blocked-by-dependencies', blocked?.taskKey),
      conflictSchedule
    )
  }
  return null
}
