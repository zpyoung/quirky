import type { LeaseGuard } from '../../shared/fork-heimdall/kind-contract'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import { conflictingAppliedDispatches } from './conflicting-dispatch-attribution'
import { objectiveGitCommandForTarget, type ObjectiveWorkspaceTarget } from './content-identity'
import { applyObjectiveNodeCommit, OBJECTIVE_MERGE_TRAIN_MAX_PATHS } from './merge-train-git'
import type { ObjectiveStore } from './objective-store'
import type { StoredDependencyWait } from './objective-store-dependency-waits'

type DispatchNodeAction = Extract<ObjectiveAction, { kind: 'dispatch-node' }>

/**
 * The suspended work a dispatch continues, or null for an ordinary one. Throws when the task, or
 * the enrolled workspace, still belongs to a wait that this dispatch does not end.
 */
export function continuedDependencyWait(args: {
  objectiveStore: ObjectiveStore
  watcherId: string
  action: DispatchNodeAction
  planTaskDigest: string
}): StoredDependencyWait | null {
  const { dependencyWaits } = args.objectiveStore
  const { action } = args
  const latest = dependencyWaits.latest(action.revisionId, action.taskKey)
  // the owner's retry may use the wake too, or a resume that kept failing would hold the task forever
  const ends =
    action.resumeOf ??
    (action.retryOf !== undefined && latest?.state === 'woken' ? latest.operationId : undefined)
  const holder = dependencyWaits
    .open(args.watcherId)
    .find(
      (wait) =>
        wait.operationId !== ends &&
        (!wait.isolated ||
          (wait.revisionId === action.revisionId && wait.taskKey === action.taskKey))
    )
  if (holder) {
    throw new Error(`Objective task ${holder.taskKey} is suspended and still owns its edits`)
  }
  if (ends === undefined) {
    return latest?.state === 'resumed' && latest.planTaskDigest === args.planTaskDigest
      ? latest
      : null
  }
  if (latest?.operationId !== ends || latest.planTaskDigest !== args.planTaskDigest) {
    throw new Error('The suspended task changed before it could resume')
  }
  return latest
}

/**
 * A conflict some worker's report ran into. One without a worker comes from restoring suspended
 * edits, and a restart before the launch means they are restored again.
 */
export function reportedDispatchConflict({
  state,
  dispatchId
}: Pick<ObjectiveDispatchRecord, 'state' | 'dispatchId'>): boolean {
  return state === 'resolving-conflict' && dispatchId !== null
}

/**
 * Uses up the wake for this attempt. A retry of the resumed attempt has nothing left to claim, but
 * takes over from one that a restart cut off before its worker started.
 */
export async function claimDependencyWait(args: {
  objectiveStore: ObjectiveStore
  wait: StoredDependencyWait
  action: DispatchNodeAction
  attemptFingerprint: string
  lease: LeaseGuard
}): Promise<void> {
  await args.lease.assertHeld()
  if (
    (args.action.resumeOf !== undefined || args.wait.state === 'woken') &&
    !args.objectiveStore.dependencyWaits.claim(
      args.wait.operationId,
      args.attemptFingerprint,
      Date.now()
    )
  ) {
    throw new Error('The suspended task may no longer resume from this wait')
  }
  const records = args.objectiveStore
    .listDispatches(args.wait.watcherId)
    .filter(
      ({ revisionId, taskKey }) =>
        revisionId === args.wait.revisionId && taskKey === args.wait.taskKey
    )
  const reportedConflict = records.some(reportedDispatchConflict)
  for (const record of records) {
    if (
      record.attemptFingerprint !== args.attemptFingerprint &&
      record.dispatchId === null &&
      (record.state === 'running' || (record.state === 'resolving-conflict' && !reportedConflict))
    ) {
      args.objectiveStore.saveDispatch({ ...record, state: 'failed', setupState: 'retained' })
    }
  }
}

/** True while a worktree holds edits of a suspended task that no later dispatch took over. */
export function holdsSuspendedEdits(
  objectiveStore: ObjectiveStore,
  { watcherId, workspaceId }: Pick<ObjectiveDispatchRecord, 'watcherId' | 'workspaceId'>
): boolean {
  const dispatchIds = objectiveStore.dependencyWaits.suspendedDispatchIds(watcherId)
  return (
    dispatchIds.size > 0 &&
    objectiveStore
      .listDispatches(watcherId)
      .some(
        (record) =>
          record.workspaceId === workspaceId &&
          record.dispatchId !== null &&
          dispatchIds.has(record.dispatchId)
      )
  )
}

/** The suspended worker's own worktree, if nothing was written there since its edits were saved. */
export async function untouchedSuspendedWorkspace(args: {
  objectiveStore: ObjectiveStore
  wait: StoredDependencyWait
  resolveTarget: (record: ObjectiveDispatchRecord) => Promise<ObjectiveWorkspaceTarget>
}): Promise<ObjectiveDispatchRecord | null> {
  const { objectiveStore, wait } = args
  const record = objectiveStore.dispatchForId(wait.watcherId, wait.dispatchId)
  if (
    record?.state !== 'discarded' ||
    objectiveStore
      .listDispatches(wait.watcherId)
      .some(
        (later) =>
          later.workspaceId === record.workspaceId && later.createdAtMs > record.createdAtMs
      )
  ) {
    return null
  }
  try {
    const runGit = objectiveGitCommandForTarget(await args.resolveTarget(record))
    const [head, status] = await Promise.all([
      runGit(['rev-parse', '--verify', 'HEAD']),
      runGit(['status', '--porcelain=v2', '-z', '--untracked-files=all', '--'])
    ])
    return head.stdout.trim() === wait.parkedCommit && status.stdout.length === 0 ? record : null
  } catch {
    return null
  }
}

/**
 * Puts the saved edits on the current base. Edits that no longer apply go through the ordinary
 * conflict route: the worktree keeps them as they were, and the worker gets both sides.
 */
export async function restoreSuspendedEdits(args: {
  objectiveStore: ObjectiveStore
  wait: StoredDependencyWait
  record: ObjectiveDispatchRecord
  target: ObjectiveWorkspaceTarget
  enrolledTarget: ObjectiveWorkspaceTarget
  lease: LeaseGuard
}): Promise<ObjectiveDispatchRecord> {
  const { objectiveStore, wait, record, target, lease } = args
  if (wait.parkedCommit === null || wait.baseCommit === null) {
    return record
  }
  const runGit = objectiveGitCommandForTarget(target)
  await lease.assertHeld()
  await runGit(['reset', '--hard', record.baseCommit])
  const result = await applyObjectiveNodeCommit(target, wait.parkedCommit, lease)
  if (result.kind === 'applied') {
    return record
  }
  if (result.kind === 'paused-dirty') {
    throw new Error('The dispatch worktree changed while suspended edits were restored')
  }
  const conflicting = await conflictingAppliedDispatches({
    target: args.enrolledTarget,
    record: { ...record, baseCommit: wait.baseCommit },
    dispatches: objectiveStore.listDispatches(record.watcherId),
    conflictPaths: result.allConflictPaths
  })
  if (conflicting.length === 0) {
    throw new Error('Suspended edits conflict with a change no applied dispatch made')
  }
  await lease.assertHeld()
  await runGit(['reset', '--hard', wait.parkedCommit])
  const resolving: ObjectiveDispatchRecord = {
    ...record,
    state: 'resolving-conflict',
    conflictPaths: result.allConflictPaths.slice(0, OBJECTIVE_MERGE_TRAIN_MAX_PATHS),
    conflictingTaskKeys: [...new Set(conflicting.map(({ taskKey }) => taskKey))],
    conflictingDispatchIds: conflicting.flatMap(({ dispatchId }) => dispatchId ?? [])
  }
  await lease.assertHeld()
  objectiveStore.saveDispatch(resolving)
  return resolving
}
