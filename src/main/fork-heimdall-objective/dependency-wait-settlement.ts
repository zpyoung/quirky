import type { LeaseGuard } from '../../shared/fork-heimdall/kind-contract'
import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import {
  OBJECTIVE_SUSPENDED_WORKER_STOP_MS,
  type ObjectiveDependencyWait
} from '../../shared/fork-heimdall-objective/dependency-wait-types'
import type { ObjectiveNodeProjection } from '../../shared/fork-heimdall-objective/detail-types'
import { composeWorktreeId } from '../../shared/worktree/id'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { commitIsAfterBaseline } from './conflicting-dispatch-attribution'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { providerOutputIsPresent } from './dependency-provider-output'
import { inspectObjectiveWorkerSession } from './dispatch-session'
import { objectiveResultDigest } from './execution-context'
import type { ObjectiveStore } from './objective-store'
import {
  dependencyWaitProblem,
  type StoredDependencyWait
} from './objective-store-dependency-waits'
import { resolveObjectiveWorkspaceTarget } from './workspace-target'

type Verdict = Pick<ObjectiveDependencyWait, 'state' | 'reason'>

const WAITING: Verdict = { state: 'waiting', reason: null }
const WORKER_NOT_STOPPED: Verdict = { state: 'blocked', reason: 'worker-not-stopped' }

type SettlementArgs = {
  runtime: QuirkyRuntimeService
  objectiveStore: ObjectiveStore
  enrollment: WatcherEnrollment
  ledger: WatcherLedger
  lease: LeaseGuard
  workerReleaseConfirmed: (dispatchId: string) => boolean
}

async function workerHasStopped(
  { runtime, objectiveStore, enrollment, workerReleaseConfirmed }: SettlementArgs,
  { dispatchId, workerStoppedAtMs, acceptedProblems }: StoredDependencyWait
): Promise<boolean> {
  if (
    workerStoppedAtMs !== null ||
    acceptedProblems.includes('worker-not-stopped') ||
    workerReleaseConfirmed(dispatchId)
  ) {
    return true
  }
  const record = objectiveStore.dispatchForId(enrollment.watcherId, dispatchId)
  const session = await inspectObjectiveWorkerSession(runtime, {
    dispatchId,
    terminalHandle: record?.terminalHandle ?? null,
    workspaceId:
      record?.workspaceId ??
      enrollment.worktreeId ??
      composeWorktreeId(enrollment.repoId, enrollment.workspacePath)
  }).catch(() => null)
  return session?.status === 'gone'
}

/** Why the suspended task itself is over, or null while it can still continue. */
function cancellation(
  objectiveStore: ObjectiveStore,
  wait: StoredDependencyWait,
  revisionApproved: boolean
): ObjectiveDependencyWait['reason'] {
  if (!revisionApproved) {
    return 'plan-replaced'
  }
  const task = objectiveStore.getTask(wait.revisionId, wait.taskKey)
  if (!task) {
    return 'task-removed'
  }
  if (objectiveStore.dispatchForId(wait.watcherId, wait.dispatchId)?.state === 'failed') {
    return 'edits-lost'
  }
  return objectiveResultDigest(task) === wait.planTaskDigest ? null : 'task-amended'
}

async function dependencyVerdict(
  { objectiveStore, ledger }: SettlementArgs,
  wait: StoredDependencyWait,
  nodes: readonly ObjectiveNodeProjection[],
  earlier: readonly ObjectiveDependencyWait[],
  target: ObjectiveWorkspaceTarget
): Promise<Verdict> {
  const problem = dependencyWaitProblem(
    nodes.map(({ taskKey, deps, dispatchId }) => ({
      taskKey,
      deps,
      finished: dispatchId !== null
    })),
    earlier,
    wait
  )
  if (problem) {
    return { state: 'blocked', reason: problem }
  }
  if (
    wait.baseCommit !== null &&
    !wait.acceptedProblems.includes('base-superseded') &&
    (await commitIsAfterBaseline(target, wait.baseCommit, 'HEAD'))
  ) {
    return { state: 'blocked', reason: 'base-superseded' }
  }
  const provider = nodes.find(({ taskKey }) => taskKey === wait.providerTaskKey)
  if (!provider?.dispatchId) {
    return wait.isolated ? WAITING : { state: 'blocked', reason: 'isolation-unavailable' }
  }
  return (await providerOutputIsPresent({ objectiveStore, ledger, target, wait }))
    ? { state: 'woken', reason: null }
    : { state: 'blocked', reason: 'provider-output-missing' }
}

/**
 * Re-reads what every suspended task waits for, from the plan and workspace as they are now. Runs
 * inside the kernel's own tick, so a restart, a repaired plan or a missed event needs no poller.
 */
export async function settleDependencyWaits(args: SettlementArgs): Promise<boolean> {
  const { objectiveStore, enrollment, lease } = args
  const { dependencyWaits } = objectiveStore
  const waits = dependencyWaits.open(enrollment.watcherId)
  if (waits.length === 0) {
    return false
  }
  const { revisions, nodes } = objectiveStore.project(enrollment.watcherId)
  const target = await resolveObjectiveWorkspaceTarget(args.runtime, enrollment).catch(() => null)
  const earlier: ObjectiveDependencyWait[] = []
  let changed = false
  for (const wait of waits) {
    const stopped = await workerHasStopped(args, wait)
    if (stopped && wait.workerStoppedAtMs === null) {
      await lease.assertHeld()
      dependencyWaits.markWorkerStopped(wait.operationId, Date.now())
      changed = true
    }
    const cancelled = cancellation(
      objectiveStore,
      wait,
      revisions.some(({ id, status }) => id === wait.revisionId && status === 'approved')
    )
    let verdict: Verdict = { state: wait.state, reason: wait.reason }
    if (cancelled) {
      // the wait keeps the slot and workspace until its worker can no longer write there
      verdict = stopped ? { state: 'cancelled', reason: cancelled } : WAITING
    } else if (target) {
      // an unreadable workspace proves nothing, so the wait stays as it was
      verdict = await dependencyVerdict(
        args,
        wait,
        nodes.filter(({ revisionId }) => revisionId === wait.revisionId),
        earlier,
        target
      ).catch(() => verdict)
    }
    const accepted =
      verdict.state === 'blocked' &&
      wait.acceptedProblems.some((problem) => problem === verdict.reason)
    if (stopped && accepted) {
      verdict = { state: 'woken', reason: verdict.reason }
    } else if (!stopped && verdict.state === 'woken') {
      verdict = WAITING
    }
    if (
      !stopped &&
      (accepted || verdict.state === 'waiting') &&
      Date.now() - wait.createdAtMs >= OBJECTIVE_SUSPENDED_WORKER_STOP_MS
    ) {
      verdict = WORKER_NOT_STOPPED
    }
    earlier.push({ ...wait, ...verdict })
    if (verdict.state !== wait.state || verdict.reason !== wait.reason) {
      await lease.assertHeld()
      dependencyWaits.settle(wait.operationId, verdict, Date.now())
      changed = true
    }
  }
  return changed
}
