import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import type { ImplementerReport } from '../../shared/fork-heimdall-objective/plan-schema'
import type { PreparedObjectiveDispatchWorkspace } from './dispatch-worktree'
import type { ObjectiveStore } from './objective-store'
import type { ObjectiveConflictContext } from './role-prompts'

function hasDispatchReport(
  record: ObjectiveDispatchRecord
): record is ObjectiveDispatchRecord & { dispatchId: string; report: ImplementerReport } {
  return record.dispatchId !== null && record.report !== null
}

function dispatchWithReport(
  records: readonly ObjectiveDispatchRecord[],
  dispatchId: string
): ObjectiveDispatchRecord & { dispatchId: string; report: ImplementerReport } {
  const record = records.find((candidate) => candidate.dispatchId === dispatchId)
  if (!record || !hasDispatchReport(record)) {
    throw new Error(`Conflict context for objective Dispatch ${dispatchId} is unavailable`)
  }
  return record
}

function resolvingDispatchWithReport(
  objectiveStore: ObjectiveStore,
  records: readonly ObjectiveDispatchRecord[],
  retry: ObjectiveDispatchRecord
): Pick<ObjectiveConflictContext['resolving'], 'dispatchId' | 'report' | 'task'> {
  const matches = records.filter(
    (candidate) =>
      candidate.attemptFingerprint !== retry.attemptFingerprint &&
      candidate.workspaceId === retry.workspaceId &&
      candidate.taskKey === retry.taskKey &&
      candidate.state === 'resolving-conflict' &&
      candidate.dispatchId !== null &&
      candidate.report !== null
  )
  const record = matches.sort((left, right) => right.createdAtMs - left.createdAtMs)[0]
  if (!record || !hasDispatchReport(record)) {
    // edits carried over a suspension conflicted before any dispatch reported them
    const wait = objectiveStore.dependencyWaits.latest(retry.revisionId, retry.taskKey)
    if (wait?.state === 'resumed') {
      return { dispatchId: wait.dispatchId, task: retry.task, report: wait.report }
    }
    throw new Error(
      `Resolving conflict Dispatch for objective task ${retry.taskKey} is unavailable`
    )
  }
  return record
}

/** What a worker needs to settle both sides of an integration conflict. */
export function dispatchConflictContext(
  objectiveStore: ObjectiveStore,
  prepared: PreparedObjectiveDispatchWorkspace | null
): ObjectiveConflictContext | undefined {
  const record = prepared?.record
  if (!record || record.state !== 'resolving-conflict') {
    return undefined
  }
  if (record.conflictPaths.length === 0 || record.conflictingDispatchIds.length === 0) {
    throw new Error('Conflict resolution dispatch is missing conflicting paths or Dispatches')
  }
  const records = objectiveStore.listDispatches(record.watcherId)
  const resolving = resolvingDispatchWithReport(objectiveStore, records, record)
  return {
    enrolledHead: record.baseCommit,
    paths: record.conflictPaths,
    resolving: {
      dispatchId: resolving.dispatchId,
      task: resolving.task,
      report: resolving.report
    },
    conflicting: record.conflictingDispatchIds.map((dispatchId) => {
      const conflicting = dispatchWithReport(records, dispatchId)
      return {
        dispatchId,
        task: conflicting.task,
        report: conflicting.report
      }
    })
  }
}
