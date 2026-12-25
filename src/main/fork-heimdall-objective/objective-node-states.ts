import {
  amendedTaskEvidenceKey,
  objectiveTaskAmendments
} from '../../shared/fork-heimdall-objective/amended-task-dispatch'
import { dispatchNeverStarted } from '../../shared/fork-heimdall-objective/decide-dependency-waits'
import {
  objectiveAttemptFailureClass,
  objectiveAttempts,
  objectiveNodeRetryCount,
  OBJECTIVE_INFRA_REDISPATCH_CAP
} from '../../shared/fork-heimdall-objective/decision-context'
import type {
  ObjectiveNodeState,
  ObjectiveRevisionProjection
} from '../../shared/fork-heimdall-objective/detail-types'
import { getLatestAttempts } from '../../shared/fork-heimdall/ledger-queries'
import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import { DependenciesSchema, parseJson, type NodeRow } from './objective-store-data'

/** Without a ledger only what the store itself recorded counts. */
export function objectiveNodeStates(
  nodes: NodeRow[],
  isolatedDispatchIds: ReadonlySet<string>,
  appliedDispatchIds: ReadonlySet<string>,
  revisions: readonly Pick<ObjectiveRevisionProjection, 'id' | 'amendments'>[],
  ledger?: WatcherLedger
): Map<string, ObjectiveNodeState> {
  const states = new Map<string, ObjectiveNodeState>()
  const outcomes = new Map<string, ObjectiveNodeState>()
  const persistedSucceeded = new Set<string>()
  for (const node of nodes) {
    if (node.dispatch_id) {
      const key = `${node.revision_id}\0${node.task_key}`
      persistedSucceeded.add(key)
      outcomes.set(key, 'succeeded')
    }
  }
  if (ledger) {
    const parsedAttempts = objectiveAttempts(ledger)
    const amendmentsOf = new Map(
      revisions.map((revision) => [
        revision.id,
        objectiveTaskAmendments(revision, parsedAttempts, ledger)
      ])
    )
    for (const attempt of getLatestAttempts(ledger)) {
      const action = attempt.action
      if (typeof action.revisionId !== 'string' || typeof action.taskKey !== 'string') {
        continue
      }
      const key = `${action.revisionId}\0${action.taskKey}`
      // The store records a node only after its dispatch has actually applied. Historical retry
      // attempts cannot demote that authoritative success; amendments clear plan_node.dispatch_id,
      // so obsolete applied work is intentionally not protected here.
      if (persistedSucceeded.has(key)) {
        continue
      }
      const amended =
        (amendmentsOf.get(action.revisionId)?.(action.taskKey, attempt.attemptId) ?? null) !== null
      if (amended && attempt.state === 'settled') {
        outcomes.delete(key)
        continue
      }
      if (action.kind === 'dispatch-node') {
        if (attempt.state === 'settled' && attempt.effect === 'not-landed') {
          const failureClass = objectiveAttemptFailureClass(attempt, ledger)
          const parsed = parsedAttempts.find((candidate) => candidate.attempt === attempt)
          const retryCount =
            failureClass === 'infra' ||
            failureClass === 'environment' ||
            (parsed && dispatchNeverStarted(parsed, ledger))
              ? objectiveNodeRetryCount(parsedAttempts, action.revisionId, action.taskKey)
              : OBJECTIVE_INFRA_REDISPATCH_CAP
          if (retryCount >= OBJECTIVE_INFRA_REDISPATCH_CAP) {
            outcomes.set(key, 'failed')
          } else {
            // under the cap: no claim here, so the fallback below re-derives pending/awaiting-approval
            outcomes.delete(key)
          }
        } else if (!outcomes.has(key)) {
          outcomes.set(key, 'dispatched')
        }
      } else if (action.kind === 'ingest-report' && attempt.state === 'settled') {
        if (
          attempt.effect === 'not-landed' &&
          !(typeof action.dispatchId === 'string' && appliedDispatchIds.has(action.dispatchId))
        ) {
          outcomes.set(key, 'failed')
        } else if (
          attempt.effect === 'landed' &&
          typeof action.dispatchId === 'string' &&
          !isolatedDispatchIds.has(action.dispatchId)
        ) {
          outcomes.set(key, 'succeeded')
        }
      }
    }
  }
  for (const node of nodes) {
    const key = `${node.revision_id}\0${node.task_key}`
    const outcome = outcomes.get(key)
    if (node.revision_status === 'rejected' || node.revision_status === 'superseded') {
      states.set(key, 'replanned')
    } else if (outcome !== undefined) {
      states.set(key, outcome)
    } else if (node.dispatch_id) {
      states.set(key, 'succeeded')
    } else if (
      ledger &&
      awaitingApproval(ledger, [
        `${node.revision_id}:${node.task_key}`,
        ...(revisions.find(({ id }) => id === node.revision_id)?.amendments ?? []).map(
          ({ ordinal }) => amendedTaskEvidenceKey(node.revision_id, node.task_key, ordinal)
        )
      ])
    ) {
      states.set(key, 'awaiting-approval')
    } else {
      const deps = parseJson(DependenciesSchema, node.deps_json, 'node dependencies')
      const allSucceeded = deps.every(
        (dependency) => outcomes.get(`${node.revision_id}\0${dependency}`) === 'succeeded'
      )
      states.set(key, deps.length > 0 && !allSucceeded ? 'blocked-by-deps' : 'pending')
    }
  }
  return states
}

function awaitingApproval(ledger: WatcherLedger, evidenceKeys: readonly string[]): boolean {
  let approvedAt = -1
  for (const entry of ledger.entries) {
    if (
      entry.kind === 'approval' &&
      entry.scope.actionKind === 'dispatch-node' &&
      evidenceKeys.includes(entry.scope.evidenceKey) &&
      entry.decision === 'approved'
    ) {
      approvedAt = entry.atMs
    }
  }
  for (let index = ledger.entries.length - 1; index >= 0; index -= 1) {
    const entry = ledger.entries[index]
    if (
      entry.kind === 'escalation' &&
      (entry.status === 'open' || entry.status === 'escalated') &&
      entry.approvalScope?.actionKind === 'dispatch-node' &&
      evidenceKeys.includes(entry.approvalScope.evidenceKey)
    ) {
      return entry.atMs > approvedAt
    }
  }
  return false
}
