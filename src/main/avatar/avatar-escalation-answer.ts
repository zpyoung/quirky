import { z } from 'zod'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import { HEIMDALL_CHANNELS } from '../../shared/fork-heimdall/api'
import type { BlockedOperationOutcome } from '../../shared/fork-heimdall/blocked-operation'
import {
  answerableBlockedOperation,
  blockedOperationAnswerCommand
} from '../../shared/fork-heimdall/blocked-operation-answer'
import { HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import {
  BlockedOperationOutcomeReaderSchema,
  BlockedOperationsResultReaderSchema
} from '../../shared/fork-heimdall/remote-reader-schemas'

const STATUS = z.looseObject({ capabilities: z.array(z.string()).optional() })

export type GuardedEscalationAnswer =
  /** The host predates the contract; send its `answer-escalation` command instead. */
  | { status: 'unsupported' }
  | { status: 'not-waiting'; detail: string }
  | { status: 'sent'; outcome: BlockedOperationOutcome }

/**
 * Answers an owner escalation pinned to the occurrence read here. `shownAtMs` is when the item you
 * answered was recorded on its host: an occurrence opened after that is one you never saw.
 */
export async function answerWaitingEscalation(
  call: (method: string, params: unknown) => Promise<unknown>,
  input: {
    watcherId: string
    escalationId: string
    body: string
    operationId: string
    shownAtMs: number | null
  }
): Promise<GuardedEscalationAnswer> {
  const status = STATUS.safeParse(await call('status.get', {}))
  if (!status.data?.capabilities?.includes(HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY)) {
    return { status: 'unsupported' }
  }
  const target = localWatcherTarget(input.watcherId)
  const { operations } = BlockedOperationsResultReaderSchema.parse(
    await call(HEIMDALL_CHANNELS.blockedOperations, target)
  )
  if (operations === null) {
    return { status: 'unsupported' }
  }
  const operation = answerableBlockedOperation(operations, input.escalationId)
  if (!operation) {
    const waiting = operations.some((candidate) => candidate.subjectId === input.escalationId)
    return {
      status: 'not-waiting',
      detail: waiting
        ? 'That escalation cannot be answered; resume the watcher instead.'
        : 'That escalation is no longer waiting.'
    }
  }
  if (
    input.shownAtMs !== null &&
    operation.openedAtMs !== null &&
    operation.openedAtMs > input.shownAtMs
  ) {
    return {
      status: 'not-waiting',
      detail: 'That escalation was replaced by a newer one; answer the new item.'
    }
  }
  const outcome = BlockedOperationOutcomeReaderSchema.parse(
    await call(HEIMDALL_CHANNELS.answerBlockedOperation, {
      target,
      command: blockedOperationAnswerCommand(operation, input.operationId, input.body)
    })
  )
  return { status: 'sent', outcome }
}
