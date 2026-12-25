import { approvalScopeForAction } from '../fork-heimdall/gate'
import { getLatestApproval } from '../fork-heimdall/ledger-queries'
import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import type { Snapshot } from '../fork-heimdall/snapshot'
import {
  latestObjectiveAttempt,
  OBJECTIVE_INFRA_REDISPATCH_CAP,
  objectiveApprovalHistory,
  objectiveAttemptDisposition,
  objectiveAttemptFailureClass,
  objectiveNoAction,
  objectiveNodeRetryCount,
  type ObjectiveAttempt,
  type ObjectiveDecisionOutcome
} from './decision-context'
import {
  dependencyWaitIsOpen,
  ObjectiveDependencyProblemSchema,
  type ObjectiveDependencyProblem,
  type ObjectiveDependencyWait
} from './dependency-wait-types'
import type { ObjectiveRevisionProjection, ObjectiveWorld } from './detail-types'
import { objectiveRetryExhaustedDeviation } from './deviation-context'

type DecisionInput = {
  snapshot: Snapshot<ObjectiveWorld>
  ledger: WatcherLedger
  attempts: readonly ObjectiveAttempt[]
  revision: Pick<ObjectiveRevisionProjection, 'id'>
  ownerConfigured: boolean
}
type SchedulingState = {
  unavailableTaskKeys: Set<string>
  activeTaskKeys: Set<string>
  failedTaskKeys: Set<string>
  retryByTaskKey: Map<string, ObjectiveDecisionOutcome>
}

/** The waits that own a task of this revision, by task key. */
export function objectiveSuspendedTasks(
  world: Pick<ObjectiveWorld, 'dependencyWaits' | 'parallel'>,
  revisionId: string
): ReadonlyMap<string, ObjectiveDependencyWait> {
  // a lost worktree fails its dispatch first; the ordinary failure route then owns the task
  const lost = new Set(
    (world.parallel?.dispatches ?? [])
      .filter(({ state }) => state === 'failed')
      .map(({ dispatchId }) => dispatchId)
  )
  return new Map(
    (world.dependencyWaits ?? [])
      .filter(
        (wait) =>
          wait.revisionId === revisionId && dependencyWaitIsOpen(wait) && !lost.has(wait.dispatchId)
      )
      .map((wait) => [wait.taskKey, wait])
  )
}

/** A restart cut the resume off before any worker had it, so the task is still only suspended. */
export function resumeNeverStarted(
  { action, attempt }: ObjectiveAttempt,
  ledger: WatcherLedger
): boolean {
  return (
    action.kind === 'dispatch-node' &&
    action.resumeOf !== undefined &&
    attempt.dispatchId === undefined &&
    objectiveAttemptDisposition(attempt, ledger) === 'not-landed' &&
    objectiveAttemptFailureClass(attempt, ledger) === undefined
  )
}

/** The one dispatch that ends a wait, or null while it is running or after it failed too often. */
function resumeDispatch(
  { snapshot, ledger, attempts }: DecisionInput,
  wait: ObjectiveDependencyWait
): ObjectiveDecisionOutcome | null | 'exhausted' {
  const asked = attempts.find(({ attempt }) => attempt.dispatchId === wait.dispatchId)
  if (asked?.action.kind !== 'dispatch-node') {
    return null
  }
  const tries = attempts.filter(
    ({ action }) => action.kind === 'dispatch-node' && action.resumeOf === wait.operationId
  )
  if (
    tries.some(({ attempt }) => {
      const disposition = objectiveAttemptDisposition(attempt, ledger)
      return disposition === 'in-flight' || disposition === 'indeterminate'
    })
  ) {
    return null
  }
  const { ownerAmendedSpec, ownerAgent } = asked.action
  const failures = tries.filter(({ attempt }) => attempt.reason !== 'objective-train-paused').length
  if (failures > OBJECTIVE_INFRA_REDISPATCH_CAP) {
    return 'exhausted'
  }
  return {
    action: {
      kind: 'dispatch-node',
      capability: 'implement',
      visibility: 'local',
      contentIdentity: snapshot.contentIdentity,
      evidenceKey: failures === 0 ? wait.operationId : `${wait.operationId}:r${failures}`,
      revisionId: wait.revisionId,
      taskKey: wait.taskKey,
      depsOrchestrationIds: asked.action.depsOrchestrationIds,
      retryOf: wait.rootEvidenceKey,
      resumeOf: wait.operationId,
      approvedContentIdentity: asked.action.approvedContentIdentity ?? asked.action.contentIdentity,
      ...(ownerAmendedSpec === undefined ? {} : { ownerAmendedSpec }),
      ...(ownerAgent === undefined ? {} : { ownerAgent })
    }
  }
}

/** An amended task starts over: its old edits stay where they are and are not carried on. */
function restartAmendedTasks(
  { snapshot, attempts, revision }: DecisionInput,
  state: SchedulingState
): void {
  const revisionId = revision.id
  for (const wait of snapshot.world.dependencyWaits ?? []) {
    const latest = latestObjectiveAttempt(
      attempts,
      (action) =>
        action.kind === 'dispatch-node' &&
        action.revisionId === revisionId &&
        action.taskKey === wait.taskKey
    )
    if (
      wait.state !== 'cancelled' ||
      wait.revisionId !== revisionId ||
      latest?.action.kind !== 'dispatch-node' ||
      latest.attempt.dispatchId !== wait.dispatchId
    ) {
      continue
    }
    state.activeTaskKeys.delete(wait.taskKey)
    state.retryByTaskKey.set(wait.taskKey, {
      action: {
        kind: 'dispatch-node',
        capability: 'implement',
        visibility: 'local',
        contentIdentity: snapshot.contentIdentity,
        evidenceKey: `${revisionId}:${wait.taskKey}:r${objectiveNodeRetryCount(attempts, revisionId, wait.taskKey)}`,
        revisionId,
        taskKey: wait.taskKey,
        depsOrchestrationIds: latest.action.depsOrchestrationIds,
        retryOf: wait.rootEvidenceKey
      }
    })
  }
}

/** Gives every suspended task its place in this round of scheduling; returns resumes that gave up. */
export function scheduleSuspendedTasks(
  input: DecisionInput,
  state: SchedulingState
): ObjectiveDecisionOutcome[] {
  const { snapshot, revision, ownerConfigured } = input
  const suspended = objectiveSuspendedTasks(snapshot.world, revision.id)
  const failures: ObjectiveDecisionOutcome[] = []
  restartAmendedTasks(input, state)
  for (const wait of suspended.values()) {
    state.unavailableTaskKeys.add(wait.taskKey)
    state.activeTaskKeys.delete(wait.taskKey)
    state.retryByTaskKey.delete(wait.taskKey)
    const resume = wait.state === 'woken' ? resumeDispatch(input, wait) : null
    if (resume === 'exhausted') {
      state.failedTaskKeys.add(wait.taskKey)
      failures.push(
        ownerConfigured
          ? {
              action: null,
              deviation: objectiveRetryExhaustedDeviation({
                taskKey: wait.taskKey,
                retryCount: OBJECTIVE_INFRA_REDISPATCH_CAP,
                lastFailureClass: 'infra'
              })
            }
          : objectiveNoAction('implementation', 'node-retry-exhausted', wait.taskKey)
      )
    } else if (resume) {
      state.retryByTaskKey.set(wait.taskKey, resume)
    } else if (wait.state === 'woken') {
      state.activeTaskKeys.add(wait.taskKey)
    }
  }
  const inPlace = [...suspended.values()].find(({ isolated }) => !isolated)
  if (inPlace) {
    // its edits sit in the enrolled workspace, so no other writer may start there
    for (const { taskKey } of snapshot.world.plan.nodes) {
      if (taskKey !== inPlace.taskKey) {
        state.unavailableTaskKeys.add(taskKey)
        state.retryByTaskKey.delete(taskKey)
      }
    }
  }
  return failures
}

/** What a suspended task needs once nothing else can be dispatched: a decision, or more time. */
export function decideSuspendedTask(input: DecisionInput): ObjectiveDecisionOutcome | null {
  const suspended = [...objectiveSuspendedTasks(input.snapshot.world, input.revision.id).values()]
  const decisions = suspended.flatMap((wait) => {
    const problem = ObjectiveDependencyProblemSchema.safeParse(wait.reason)
    return wait.state === 'blocked' && problem.success
      ? [blockedTaskDecision(input, wait, problem.data)]
      : []
  })
  // a refused question stays open, but must not hide the next one
  const unanswered = decisions.find(
    ({ action }) =>
      action !== null &&
      getLatestApproval(input.ledger, approvalScopeForAction(action))?.decision !== 'rejected'
  )
  return (
    unanswered ??
    decisions[0] ??
    (suspended[0]
      ? objectiveNoAction(
          'implementation',
          'task-waiting-for-dependency',
          `${suspended[0].taskKey} waits for ${suspended[0].providerTaskKey}`
        )
      : null)
  )
}

function blockedTaskDecision(
  { snapshot, ledger, attempts, revision }: DecisionInput,
  blocked: ObjectiveDependencyWait,
  problem: ObjectiveDependencyProblem
): ObjectiveDecisionOutcome {
  const { disposition, retrySuffix } = objectiveApprovalHistory(
    attempts,
    ledger,
    (prior) =>
      prior.kind === 'resume-suspended-task' &&
      prior.operationId === blocked.operationId &&
      prior.problem === problem
  )
  if (disposition === 'in-flight' || disposition === 'indeterminate') {
    return objectiveNoAction('implementation', 'dependency-decision-in-flight', blocked.taskKey)
  }
  if (disposition === 'landed') {
    return objectiveNoAction(
      'implementation',
      blocked.workerStoppedAtMs === null
        ? 'task-waiting-for-dependency'
        : 'projection-refresh-pending',
      blocked.taskKey
    )
  }
  return {
    action: {
      kind: 'resume-suspended-task',
      capability: 'implement',
      visibility: 'local',
      recovery: 'replay-safe',
      contentIdentity: snapshot.contentIdentity,
      evidenceKey: `${blocked.operationId}:${problem}${retrySuffix}`,
      revisionId: revision.id,
      taskKey: blocked.taskKey,
      operationId: blocked.operationId,
      providerTaskKey: blocked.providerTaskKey,
      problem,
      requiredPaths: blocked.requiredPaths,
      requestReason: blocked.requestReason,
      approvalRequired: true
    }
  }
}
