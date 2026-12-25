import type { LeaseGuard } from '../../shared/fork-heimdall/kind-contract'
import { unattributedConflictSummary } from '../../shared/fork-heimdall-objective/node-failure-context'
import type { ObjectiveAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import { conflictingAppliedDispatches } from './conflicting-dispatch-attribution'
import { objectiveGitCommandForTarget, type ObjectiveWorkspaceTarget } from './content-identity'
import { applyObjectiveNodeCommit, OBJECTIVE_MERGE_TRAIN_MAX_PATHS } from './merge-train-git'
import type { ObjectiveStore } from './objective-store'
import type { StoredDependencyWait } from './objective-store-dependency-waits'

type DispatchNodeAction = Extract<ObjectiveAction, { kind: 'dispatch-node' }>

/** Only the owner can settle this: no applied task made the change that the saved edits run into. */
export class SuspendedEditsConflictError extends Error {
  readonly conflictPaths: string[]

  constructor(paths: readonly string[]) {
    const conflictPaths = paths.slice(0, OBJECTIVE_MERGE_TRAIN_MAX_PATHS)
    super(
      `The suspended task's saved edits conflict with changes on the enrolled branch that no applied node made. Paths: ${conflictPaths.join(', ')}.`
    )
    this.name = 'SuspendedEditsConflictError'
    this.conflictPaths = conflictPaths
  }
}

/** The same edits would conflict again, however the tries since then ended. */
function editsConflictUnattributed(
  objectiveStore: ObjectiveStore,
  wait: StoredDependencyWait
): boolean {
  return objectiveStore
    .listDispatches(wait.watcherId)
    .some(
      (record) =>
        record.revisionId === wait.revisionId &&
        record.taskKey === wait.taskKey &&
        record.createdAtMs >= wait.createdAtMs &&
        record.state === 'failed' &&
        unattributedConflictSummary(record) !== null
    )
}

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
    return latest?.state === 'resumed' &&
      latest.planTaskDigest === args.planTaskDigest &&
      !editsConflictUnattributed(args.objectiveStore, latest)
      ? latest
      : null
  }
  if (latest?.operationId !== ends || latest.planTaskDigest !== args.planTaskDigest) {
    throw new Error('The suspended task changed before it could resume')
  }
  return latest
}

/** Uses up the wake for this attempt. A retry of the resumed attempt has nothing left to claim. */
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
    // nothing but a person's word says that its worker ended
    wait.acceptedProblems.includes('worker-not-stopped') ||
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
 * Puts the saved edits on the current base. Edits that no longer apply stay in the worktree as they
 * were and go through the ordinary conflict route: the worker gets both sides, or the owner is asked.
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
  if (result.allConflictPaths.length === 0) {
    throw new Error('Restoring suspended edits stopped without conflicting paths')
  }
  const conflicting = await conflictingAppliedDispatches({
    target: args.enrolledTarget,
    record: { ...record, baseCommit: wait.baseCommit, commitSha: wait.parkedCommit },
    dispatches: objectiveStore.listDispatches(record.watcherId),
    conflictPaths: result.allConflictPaths
  })
  await lease.assertHeld()
  await runGit(['reset', '--hard', wait.parkedCommit])
  if (conflicting.length === 0) {
    throw new SuspendedEditsConflictError(result.allConflictPaths)
  }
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
