import {
  foldBlockedOperation,
  type BlockedOperation,
  type BlockedOperationAction,
  type BlockedOperationDisposition,
  type BlockedOperationIdentity,
  type BlockedOperationResponder,
  type BlockedOperationScope,
  type BlockedOperationStep
} from '../../shared/fork-heimdall/blocked-operation'
import {
  getCurrentEscalationOccurrence,
  getLatestEscalations,
  getUnresolvedAttempts
} from '../../shared/fork-heimdall/ledger-queries'
import type { EscalationEntry, WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { ownerEscalationParkTarget } from './control-escalation-lifecycle'
import {
  decodeReason,
  OWNER_DEVIATION_ESCALATION_KIND,
  ownerOccurrenceId
} from './owner/deviation-ledger'
import { OWNER_STALL_THRESHOLD_MS } from './owner/stall-detector'

export const HEIMDALL_SOURCE_ENGINE = 'heimdall'
export const HEIMDALL_ENGINE_RESPONDER: BlockedOperationResponder = {
  kind: 'engine',
  id: HEIMDALL_SOURCE_ENGINE
}
export const HEIMDALL_OPERATOR_RESPONDER: BlockedOperationResponder = {
  kind: 'user',
  id: 'operator'
}

export type BlockedOperationEnrollment = Pick<
  WatcherEnrollment,
  | 'watcherId'
  | 'executionHostId'
  | 'repoId'
  | 'owner'
  | 'paused'
  | 'enabled'
  | 'commandRevision'
  | 'terminalAtMs'
>

export function heimdallBlockedOperationScope(
  enrollment: BlockedOperationEnrollment
): BlockedOperationScope {
  return {
    host: enrollment.executionHostId,
    project: enrollment.repoId,
    sourceEngine: HEIMDALL_SOURCE_ENGINE,
    runId: enrollment.watcherId
  }
}

/** When a disarm or terminal entry after this position ended whatever was waiting there. */
function stoppedAtAfter(ledger: WatcherLedger, eventId: string): number | null {
  const from = ledger.entries.findIndex((entry) => entry.eventId === eventId)
  const stop = ledger.entries
    .slice(from + 1)
    .find(
      (entry) =>
        entry.kind === 'terminal' ||
        (entry.kind === 'escalation' && entry.escalationKind === 'control-disarm')
    )
  return stop?.atMs ?? null
}

/** A later park proves a re-arm, so only a disarm nothing has followed is still in force. */
function disarmInForce(enrollment: BlockedOperationEnrollment, ledger: WatcherLedger): boolean {
  if (enrollment.enabled) {
    return false
  }
  const halt = ledger.entries.findLast(
    (entry) =>
      entry.kind === 'escalation' &&
      (entry.escalationKind === 'control-disarm' || entry.escalationKind.startsWith('park-'))
  )
  return halt?.kind === 'escalation' && halt.escalationKind === 'control-disarm'
}

/** Disarm resolves every open row and then writes its marker, with nothing else in between. */
function resolvedByDisarm(ledger: WatcherLedger, eventId: string): boolean {
  const from = ledger.entries.findIndex((entry) => entry.eventId === eventId)
  for (const entry of ledger.entries.slice(from + 1)) {
    if (entry.kind !== 'escalation') {
      return false
    }
    if (entry.escalationKind === 'control-disarm') {
      return true
    }
    if (entry.status !== 'resolved') {
      return false
    }
  }
  return false
}

function dispositionOf(
  ledger: WatcherLedger,
  entry: EscalationEntry
): BlockedOperationDisposition | null {
  if (entry.status === 'acknowledged') {
    return 'resumed'
  }
  if (entry.status === 'resolved') {
    return resolvedByDisarm(ledger, entry.eventId) ? 'cancelled' : 'resolved'
  }
  return null
}

type StepDetail = Omit<
  BlockedOperationStep,
  'atMs' | 'ref' | 'disposition' | 'transferOperationId' | 'answerOperationId' | 'answered'
>

function escalationStep(
  ledger: WatcherLedger,
  entry: EscalationEntry,
  detail: StepDetail
): BlockedOperationStep {
  return {
    ...detail,
    atMs: entry.atMs,
    ref: entry.eventId,
    transferOperationId: null,
    answerOperationId: null,
    answered: false,
    disposition: dispositionOf(ledger, entry)
  }
}

function ownerDeviationSteps(
  enrollment: BlockedOperationEnrollment,
  ledger: WatcherLedger,
  revisions: readonly EscalationEntry[],
  parked: boolean
): BlockedOperationStep[] {
  const owner: BlockedOperationResponder = enrollment.owner
    ? { kind: 'owner', id: enrollment.owner.agent }
    : HEIMDALL_ENGINE_RESPONDER
  const steps: BlockedOperationStep[] = []
  for (const [index, entry] of revisions.entries()) {
    const decoded = decodeReason(entry.reason)
    const previous = steps.at(-1)
    const unsettled = entry.status === 'open' || entry.status === 'escalated'
    const reason = decoded ? `${decoded.summary} (${decoded.note})` : (entry.reason ?? null)
    let detail: StepDetail
    if (!unsettled && previous) {
      detail = { ...previous, reason }
    } else if (entry.status === 'escalated') {
      detail = {
        kind: 'owner-decision',
        reason,
        responder: HEIMDALL_OPERATOR_RESPONDER,
        // only the parked escalation accepts an answer, and only a readable one can record it
        allowedActions: parked ? [decoded ? 'answer' : 'resume'] : [],
        wait: { policy: 'indefinite' },
        fallback: 'none'
      }
    } else {
      const retried = entry.foldCount >= 2
      const wakeAt =
        decoded?.note === 'waiting-for-reply' ? entry.atMs + OWNER_STALL_THRESHOLD_MS : null
      detail = {
        kind: 'owner-decision',
        reason,
        responder: owner,
        allowedActions: enrollment.owner ? ['intervene'] : [],
        wait: {
          policy: 'bounded',
          nextWakeAtMs: wakeAt,
          escalationDeadlineMs: retried ? wakeAt : null
        },
        fallback: !enrollment.owner ? 'none' : retried ? 'escalate-to-user' : 're-wake'
      }
    }
    const answered =
      entry.humanReply !== undefined &&
      entry.status === 'open' &&
      revisions[index - 1]?.status === 'escalated'
    steps.push({
      ...escalationStep(ledger, entry, detail),
      transferOperationId:
        entry.status === 'escalated' ? (decoded?.handoff?.operationId ?? null) : null,
      answered,
      answerOperationId: answered ? (decoded?.answer?.operationId ?? null) : null
    })
  }
  return steps
}

const PARK_ACTIONS: Record<string, BlockedOperationAction[]> = {
  'park-worker-question': ['reply-to-worker'],
  'park-budget': ['raise-budget']
}

function fold(
  ledger: WatcherLedger,
  identity: BlockedOperationIdentity,
  steps: BlockedOperationStep[],
  terminalAtMs: number | null,
  stoppable = true
): BlockedOperation | null {
  const [first, ...rest] = steps
  if (!first) {
    return null
  }
  const operation = foldBlockedOperation(identity, [first, ...rest])
  const last = rest.at(-1) ?? first
  const atMs = stoppable ? (stoppedAtAfter(ledger, last.ref) ?? terminalAtMs) : null
  if (operation.settled !== null || atMs === null) {
    return operation
  }
  const { responder, generation } = operation
  const disposition = 'cancelled'
  return {
    ...operation,
    allowedActions: [],
    settled: { disposition, atMs },
    history: [
      ...operation.history,
      { atMs, event: 'settled', responder, generation, operationId: null, disposition }
    ]
  }
}

/**
 * The latest occurrence of everything this watcher has blocked on, settled ones included, derived
 * from its ledger alone. `nextWakeAtMs` is the runner's next pulse, which only retries use.
 */
export function heimdallBlockedOperations(
  enrollment: BlockedOperationEnrollment,
  ledger: WatcherLedger,
  options: { nextWakeAtMs?: number | null } = {}
): BlockedOperation[] {
  const scope = heimdallBlockedOperationScope(enrollment)
  const latest = getLatestEscalations(ledger)
  const park = latest.find(
    (entry) => entry.status === 'open' && entry.escalationKind === 'park-owner-escalation'
  )
  const parkedOn = park ? ownerEscalationParkTarget(enrollment.watcherId, park.escalationId) : null
  const operations: (BlockedOperation | null)[] = []
  for (const entry of latest) {
    const revisions = getCurrentEscalationOccurrence(ledger, entry.escalationId)
    const identity = {
      ...scope,
      subjectId: entry.escalationId,
      occurrenceId: `${entry.escalationId}#${revisions[0]?.eventId ?? entry.eventId}`
    }
    if (entry.escalationKind === OWNER_DEVIATION_ESCALATION_KIND) {
      identity.occurrenceId = `${entry.escalationId}#${ownerOccurrenceId(ledger, entry)}`
      operations.push(
        fold(
          ledger,
          identity,
          ownerDeviationSteps(enrollment, ledger, revisions, parkedOn === entry.escalationId),
          enrollment.terminalAtMs
        )
      )
    } else if (entry.escalationKind === 'awaiting-approval' && entry.approvalScope) {
      const steps = revisions.map((revision) =>
        escalationStep(ledger, revision, {
          kind: 'user-approval',
          reason: revision.reason ?? `${entry.approvalScope?.actionKind} is waiting for approval`,
          responder: HEIMDALL_OPERATOR_RESPONDER,
          allowedActions: ['approve'],
          wait: { policy: 'indefinite' },
          fallback: 'none'
        })
      )
      operations.push(fold(ledger, identity, steps, enrollment.terminalAtMs))
    } else if (
      entry.escalationKind.startsWith('park-') &&
      entry.escalationKind !== 'park-owner-escalation'
    ) {
      const steps = revisions.map((revision) =>
        escalationStep(ledger, revision, {
          kind: 'owner-decision',
          reason: revision.reason ?? entry.escalationKind,
          responder: HEIMDALL_OPERATOR_RESPONDER,
          allowedActions: PARK_ACTIONS[entry.escalationKind] ?? ['resume'],
          wait: { policy: 'indefinite' },
          fallback: 'none'
        })
      )
      operations.push(fold(ledger, identity, steps, enrollment.terminalAtMs))
    }
  }
  for (const attempt of getUnresolvedAttempts(ledger)) {
    const step: BlockedOperationStep = {
      kind: 'automatic-retry',
      reason: attempt.reason ?? `${attempt.action.kind} outcome is not yet known`,
      responder: HEIMDALL_ENGINE_RESPONDER,
      allowedActions: [],
      wait: {
        policy: 'bounded',
        nextWakeAtMs: options.nextWakeAtMs ?? null,
        escalationDeadlineMs: null
      },
      fallback: 'none',
      atMs: attempt.atMs,
      ref: attempt.eventId,
      transferOperationId: null,
      answerOperationId: null,
      answered: false,
      disposition: null
    }
    const identity = {
      ...scope,
      subjectId: attempt.attemptId,
      occurrenceId: attempt.attemptId
    }
    // an attempt still unresolved after a re-arm is waited on again
    const stoppable = enrollment.terminalAtMs !== null || disarmInForce(enrollment, ledger)
    operations.push(fold(ledger, identity, [step], enrollment.terminalAtMs, stoppable))
  }
  if (enrollment.paused && enrollment.terminalAtMs === null) {
    const subjectId = `pause:${enrollment.watcherId}`
    const occurrenceId = `${subjectId}#${enrollment.commandRevision}`
    operations.push(
      foldBlockedOperation(
        { ...scope, subjectId, occurrenceId },
        [
          {
            kind: 'intentional-pause',
            reason: 'paused',
            responder: HEIMDALL_OPERATOR_RESPONDER,
            allowedActions: ['resume'],
            wait: { policy: 'indefinite' },
            fallback: 'none',
            atMs: 0,
            ref: subjectId,
            transferOperationId: null,
            answerOperationId: null,
            answered: false,
            disposition: null
          }
        ],
        // the ledger records no pause time, so its wait age is unknown
        null
      )
    )
  }
  return operations.filter((operation): operation is BlockedOperation => operation !== null)
}

/**
 * What the tick trace reports: waiting operations and ones settled since `sinceMs`, including a
 * wait a disarm cancelled even when the same subject has blocked again since.
 */
export function heimdallTracedOperations(
  enrollment: BlockedOperationEnrollment,
  ledger: WatcherLedger,
  sinceMs: number
): BlockedOperation[] {
  const operations = heimdallBlockedOperations(enrollment, ledger).filter(
    (operation) => operation.settled === null || operation.settled.atMs >= sinceMs
  )
  const disarm = ledger.entries.findLastIndex(
    (entry) => entry.kind === 'escalation' && entry.escalationKind === 'control-disarm'
  )
  if (disarm === -1) {
    return operations
  }
  const listed = new Set(operations.map((operation) => operation.occurrenceId))
  const cancelled = heimdallBlockedOperations(enrollment, {
    ...ledger,
    entries: ledger.entries.slice(0, disarm + 1)
  }).filter(
    (operation) =>
      operation.settled?.disposition === 'cancelled' &&
      operation.settled.atMs >= sinceMs &&
      !listed.has(operation.occurrenceId)
  )
  return [...cancelled, ...operations]
}
