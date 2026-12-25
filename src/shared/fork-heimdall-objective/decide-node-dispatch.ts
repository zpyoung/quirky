import { deriveBudgetState } from '../fork-heimdall/budget'
import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import type { Snapshot } from '../fork-heimdall/snapshot'
import type { AmendedTaskDispatch } from './amended-task-dispatch'
import {
  conflictAwareTaskOrder,
  deriveObjectiveConflictSchedule,
  type ObjectiveConflictSchedule
} from './conflict-scheduling'
import {
  objectiveInFlightTaskKeys,
  objectiveNoAction,
  type ObjectiveAttempt,
  type ObjectiveDecisionOutcome
} from './decision-context'
import type { ObjectiveNodeProjection, ObjectiveWorld } from './detail-types'
import { objectiveSuspendedTasks } from './decide-dependency-waits'
import { objectiveRepairEpisodeOpen } from './objective-repair-state'
import {
  objectiveExclusiveRoleInFlight,
  objectiveParallelSlotState,
  prioritizeReadyObjectiveTaskKeys
} from './parallel-scheduling'

export type ObjectiveNodeDispatchDecision = {
  outcome: ObjectiveDecisionOutcome | null
  /** Null when no slot was filled this time or conflict scheduling is off. */
  conflictSchedule: ObjectiveConflictSchedule | null
}

/** Fills one free slot with the best ready node, or its pending retry. */
export function decideObjectiveNodeDispatch(args: {
  snapshot: Snapshot<ObjectiveWorld>
  ledger: WatcherLedger
  attempts: readonly ObjectiveAttempt[]
  revisionId: string
  nodes: readonly ObjectiveNodeProjection[]
  unavailableTaskKeys: ReadonlySet<string>
  failedTaskKeys: ReadonlySet<string>
  retryByTaskKey: ReadonlyMap<string, ObjectiveDecisionOutcome>
  amendedDispatches: ReadonlyMap<string, AmendedTaskDispatch>
}): ObjectiveNodeDispatchDecision {
  const { snapshot, ledger, attempts, revisionId, nodes, retryByTaskKey } = args
  const slotState = objectiveParallelSlotState(snapshot.world, ledger, revisionId)
  const budgetExhausted = deriveBudgetState(ledger, snapshot.world.budget).exhausted !== null
  // an open repair episode may still rewrite or drop pending nodes; nothing new starts until it closes
  const repairEpisodeOpen = objectiveRepairEpisodeOpen(snapshot.world, ledger, attempts, revisionId)
  if (
    repairEpisodeOpen ||
    budgetExhausted ||
    objectiveExclusiveRoleInFlight(attempts, ledger) ||
    slotState.availableSlots <= 0
  ) {
    return { outcome: null, conflictSchedule: null }
  }

  const byKey = new Map(nodes.map((node) => [node.taskKey, node]))
  const retryableTaskKeys = new Set(retryByTaskKey.keys())
  const schedulingUnavailable = new Set(
    [...args.unavailableTaskKeys].filter((taskKey) => !retryableTaskKeys.has(taskKey))
  )
  const parallel = slotState.effectiveMaxConcurrency > 1
  const readyTaskKeys = prioritizeReadyObjectiveTaskKeys(
    nodes,
    schedulingUnavailable,
    retryableTaskKeys,
    parallel
  )
  const finishedTaskKeys = nodes
    .filter((node) => node.state === 'succeeded' || node.state === 'replanned')
    .map((node) => node.taskKey)
  // a failed or suspended task can have a live retry, resume or last conflict resolver still writing
  const inFlightTaskKeys = objectiveInFlightTaskKeys(ledger, revisionId)
  const conflictSchedule = parallel
    ? deriveObjectiveConflictSchedule({
        scheduling: snapshot.world.conflictScheduling,
        dispatches: snapshot.world.parallel?.dispatches ?? [],
        attempts,
        ledger,
        revisionId,
        stoppedTaskKeys: new Set([
          ...finishedTaskKeys,
          ...[
            ...args.failedTaskKeys,
            ...objectiveSuspendedTasks(snapshot.world, revisionId).keys()
          ].filter((taskKey) => !inFlightTaskKeys.has(taskKey)),
          ...retryableTaskKeys,
          ...args.amendedDispatches.keys()
        ]),
        readyTaskKeys
      })
    : null

  let missingDependencyTaskId: string | null = null
  for (const taskKey of conflictAwareTaskOrder(readyTaskKeys, conflictSchedule)) {
    const retry = retryByTaskKey.get(taskKey)
    if (retry) {
      return { outcome: retry, conflictSchedule }
    }
    const node = byKey.get(taskKey)
    if (!node) {
      continue
    }
    const depsOrchestrationIds: string[] = []
    let dependencyProjectionReady = true
    for (const dependencyKey of node.deps) {
      const dependency = byKey.get(dependencyKey)
      if (!dependency?.orchestrationTaskId) {
        dependencyProjectionReady = false
        missingDependencyTaskId ??= node.taskKey
        break
      }
      depsOrchestrationIds.push(dependency.orchestrationTaskId)
    }
    if (!dependencyProjectionReady) {
      continue
    }
    return {
      outcome: {
        action: {
          kind: 'dispatch-node',
          capability: 'implement',
          visibility: 'local',
          contentIdentity: snapshot.contentIdentity,
          evidenceKey: `${revisionId}:${node.taskKey}`,
          revisionId,
          taskKey: node.taskKey,
          depsOrchestrationIds,
          ...args.amendedDispatches.get(taskKey)
        }
      },
      conflictSchedule
    }
  }
  return {
    outcome:
      missingDependencyTaskId === null
        ? null
        : objectiveNoAction(
            'implementation',
            'dependency-task-id-unavailable',
            missingDependencyTaskId
          ),
    conflictSchedule
  }
}
