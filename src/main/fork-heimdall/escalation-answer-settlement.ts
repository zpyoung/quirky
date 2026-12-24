import {
  BlockedOperationCommandSchema,
  judgeBlockedOperationCommand,
  sameBlockedOperationScope,
  type BlockedOperationCommand,
  type BlockedOperationOutcome,
  type BlockedOperationRefusal
} from '../../shared/fork-heimdall/blocked-operation'
import type {
  WatcherCommandResult,
  WatcherOwnerFence
} from '../../shared/fork-heimdall/fleet-types'
import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import {
  heimdallBlockedOperations,
  heimdallBlockedOperationScope
} from './blocked-operation-projection'
import type { WatcherControlEscalationLifecycle } from './control-escalation-lifecycle'
import {
  isMalformedKindPayloadEnrollment,
  type EnrollmentControlCommit,
  type EnrollmentRecord
} from './enrollment-store'
import { decodeReason } from './owner/deviation-ledger'
import type { WatcherRunner } from './runner-state'

export type EscalationAnswerDependencies = {
  readEnrollment(watcherId: string): EnrollmentRecord | null
  owns(record: EnrollmentRecord): boolean
  readLedger(watcherId: string): WatcherLedger
  escalations: Pick<WatcherControlEscalationLifecycle, 'prepareAnswerEscalation'>
  /** Re-enables the watcher and runs `apply` in the owner fence's transaction; a throw rolls back. */
  commit(
    watcherId: string,
    expectedOwner: WatcherOwnerFence,
    apply: () => void
  ): EnrollmentControlCommit
  resumed(commit: EnrollmentControlCommit): void
  now(): number
}

export function resumeAnsweredRunner(runner: WatcherRunner, updated: WatcherEnrollment): void {
  runner.enrollment = updated
  runner.status = {
    ...runner.status,
    enabled: true,
    state: 'watching',
    phase: 'operator-answered',
    reason: null,
    parkReason: null
  }
}

/** The unguarded `answer-escalation` command older clients send; its only fence is the owner's. */
export function answerEscalationCommand(
  dependencies: EscalationAnswerDependencies,
  enrollment: WatcherEnrollment,
  expectedOwner: WatcherOwnerFence,
  escalationId: string,
  body: string
): WatcherCommandResult {
  const preparation = dependencies.escalations.prepareAnswerEscalation(
    enrollment.watcherId,
    escalationId,
    body
  )
  if (preparation.status === 'refused') {
    return { status: 'refused', reason: 'invalid-state', detail: preparation.detail }
  }
  const commit = dependencies.commit(enrollment.watcherId, expectedOwner, preparation.apply)
  if (commit.status === 'refused') {
    return commit
  }
  dependencies.resumed(commit)
  return { status: 'applied', appliedAtMs: dependencies.now() }
}

class SettlementRefused extends Error {
  constructor(readonly reason: BlockedOperationRefusal) {
    super(`Blocked operation command refused: ${reason}`)
  }
}

function refused(reason: BlockedOperationRefusal, detail: string): BlockedOperationOutcome {
  return { status: 'refused', reason, detail }
}

function replayedOutcome(
  ledger: WatcherLedger,
  command: BlockedOperationCommand
): BlockedOperationOutcome | null {
  for (const entry of ledger.entries) {
    const decoded = entry.kind === 'escalation' ? decodeReason(entry.reason) : null
    if (entry.kind !== 'escalation' || decoded?.answer?.operationId !== command.operationId) {
      continue
    }
    return command.occurrenceId === `${entry.escalationId}#${decoded.occurrence}` &&
      entry.humanReply?.body === command.body
      ? { status: 'applied', operationId: command.operationId, appliedAtMs: entry.humanReply.atMs }
      : refused('operation-conflict', 'This operation id already settled a different answer')
  }
  return null
}

/**
 * Settles a guarded answer against the ledger projection. The judgment and the append share one
 * transaction, and a repeated operation id returns what it first did.
 */
export function settleBlockedOperationCommand(
  dependencies: EscalationAnswerDependencies,
  untrustedCommand: BlockedOperationCommand
): BlockedOperationOutcome {
  const parsed = BlockedOperationCommandSchema.safeParse(untrustedCommand)
  if (!parsed.success) {
    return refused('invalid-command', `Invalid blocked operation command: ${parsed.error.message}`)
  }
  const command = parsed.data
  const watcherId = command.scope.runId
  const record = dependencies.readEnrollment(watcherId)
  if (
    !record ||
    !dependencies.owns(record) ||
    !sameBlockedOperationScope(heimdallBlockedOperationScope(record), command.scope)
  ) {
    return refused('wrong-scope', `This host owns no Heimdall watcher ${watcherId} in that scope`)
  }
  const replayed = replayedOutcome(dependencies.readLedger(watcherId), command)
  if (replayed) {
    return replayed
  }
  if (record.terminalAtMs !== null) {
    return refused('already-settled', `Heimdall watcher ${watcherId} is terminal`)
  }
  if (isMalformedKindPayloadEnrollment(record)) {
    return refused('not-permitted', `Heimdall watcher ${watcherId} has malformed owner state`)
  }
  let appliedAtMs = 0
  let commit: EnrollmentControlCommit
  try {
    const expectedOwner: WatcherOwnerFence = {
      executionHostId: record.executionHostId,
      schedulerOwner: record.schedulerOwner,
      workspaceKey: record.workspaceKey,
      revision: record.commandRevision
    }
    commit = dependencies.commit(watcherId, expectedOwner, () => {
      const ledger = dependencies.readLedger(watcherId)
      const current =
        heimdallBlockedOperations(record, ledger).find(
          (operation) => operation.occurrenceId === command.occurrenceId
        ) ?? null
      const verdict = judgeBlockedOperationCommand(current, command)
      if (verdict.status === 'refused') {
        throw new SettlementRefused(verdict.reason)
      }
      // the other actions stay with the engine's own commands and their checks
      if (command.action !== 'answer' || command.body === null) {
        throw new SettlementRefused('not-permitted')
      }
      const preparation = dependencies.escalations.prepareAnswerEscalation(
        watcherId,
        current!.subjectId,
        command.body,
        command.operationId
      )
      if (preparation.status === 'refused') {
        throw new SettlementRefused('not-permitted')
      }
      preparation.apply()
      appliedAtMs = replayedOutcomeTime(dependencies.readLedger(watcherId), command)
    })
  } catch (error) {
    if (error instanceof SettlementRefused) {
      return refused(error.reason, error.message)
    }
    throw error
  }
  if (commit.status === 'refused') {
    return refused('stale-revision', commit.detail)
  }
  dependencies.resumed(commit)
  return { status: 'applied', operationId: command.operationId, appliedAtMs }
}

function replayedOutcomeTime(ledger: WatcherLedger, command: BlockedOperationCommand): number {
  const outcome = replayedOutcome(ledger, command)
  if (outcome?.status !== 'applied') {
    throw new Error(`Heimdall answer ${command.operationId} was not recorded`)
  }
  return outcome.appliedAtMs
}
