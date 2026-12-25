import type { ActionOutcome } from '../../shared/fork-heimdall/effect-certainty'
import type { LeaseGuard } from '../../shared/fork-heimdall/kind-contract'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import type {
  ImplementerReport,
  ObjectivePlanTask
} from '../../shared/fork-heimdall-objective/plan-schema'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { readDependencyRequest } from './dependency-request-report'
import { objectiveResultDigest, type ObjectiveDispatchAttempt } from './execution-context'
import { reportActionNaturalKey } from './local-report-validation'
import { createObjectiveNodeCommit, ObjectiveNodeIngestRejectedError } from './merge-train-git'
import type { ObjectiveStore } from './objective-store'

type IngestNodeReportAction = Extract<ObjectiveAction, { kind: 'ingest-report' }>

/** The landed outcome of a report that suspended its task, or null when it did not. */
export function parkedReportOutcome(
  objectiveStore: ObjectiveStore,
  watcherId: string,
  action: IngestNodeReportAction
): ActionOutcome | null {
  const wait = objectiveStore.dependencyWaits.forDispatch(watcherId, action.dispatchId)
  return wait
    ? {
        effect: 'landed',
        result: {
          kind: 'report-parked',
          naturalKey: reportActionNaturalKey(action),
          digest: wait.reportDigest,
          operationId: wait.operationId
        }
      }
    : null
}

/**
 * Suspends a task whose worker asked for another task's result. An isolated worker's edits are kept
 * as one commit outside the enrolled branch; edits in the enrolled workspace stay where they are.
 */
export async function parkObjectiveTask(args: {
  action: IngestNodeReportAction
  watcherId: string
  origin: ObjectiveDispatchAttempt
  record: ObjectiveDispatchRecord | null
  target: ObjectiveWorkspaceTarget
  task: ObjectivePlanTask
  report: ImplementerReport
  reportDigest: string
  request: unknown
  objectiveStore: ObjectiveStore
  lease: LeaseGuard
}): Promise<ActionOutcome> {
  const { action, origin, record, report } = args
  try {
    const request = readDependencyRequest(args.request)
    const parked = record
      ? await createObjectiveNodeCommit(
          args.target,
          {
            baseCommit: record.baseCommit,
            reportedPaths: report.filesModified,
            taskKey: record.taskKey,
            title: record.task.title
          },
          args.lease
        )
      : null
    await args.lease.assertHeld()
    const wait = args.objectiveStore.dependencyWaits.park({
      watcherId: args.watcherId,
      revisionId: action.revisionId,
      taskKey: action.taskKey,
      dispatchId: action.dispatchId,
      payload: {
        rootEvidenceKey:
          (origin.action.kind === 'dispatch-node' ? origin.action.retryOf : undefined) ??
          origin.action.evidenceKey,
        planTaskDigest: record?.planTaskDigest ?? objectiveResultDigest(args.task),
        baseCommit: record?.baseCommit ?? null,
        parkedCommit: parked?.commitSha ?? null,
        attemptFingerprint: origin.attempt.fingerprint,
        request,
        report,
        reportDigest: args.reportDigest
      },
      createdAtMs: Date.now()
    })
    if (!wait) {
      throw new ObjectiveNodeIngestRejectedError(
        'The dispatch that asked for a dependency is no longer current'
      )
    }
  } catch (error) {
    return {
      effect: 'not-landed',
      failureClass: error instanceof ObjectiveNodeIngestRejectedError ? 'criteria' : 'infra',
      reason: error instanceof Error ? error.message : String(error)
    }
  }
  return (
    parkedReportOutcome(args.objectiveStore, args.watcherId, action) ?? {
      effect: 'not-landed',
      failureClass: 'infra',
      reason: 'dependency-wait-missing'
    }
  )
}
