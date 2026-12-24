import {
  BLOCKED_OPERATION_VERSION,
  type BlockedOperation,
  type BlockedOperationCommand
} from './blocked-operation'

/** The operation a written answer to this subject would settle, if it is waiting for one now. */
export function answerableBlockedOperation(
  operations: readonly BlockedOperation[],
  subjectId: string
): BlockedOperation | null {
  return (
    operations.find(
      (operation) =>
        operation.subjectId === subjectId && operation.allowedActions.includes('answer')
    ) ?? null
  )
}

/** An answer pinned to exactly what was read; anything that moved since refuses it. */
export function blockedOperationAnswerCommand(
  operation: BlockedOperation,
  operationId: string,
  body: string
): BlockedOperationCommand {
  const { host, project, sourceEngine, runId } = operation
  return {
    version: BLOCKED_OPERATION_VERSION,
    operationId,
    scope: { host, project, sourceEngine, runId },
    occurrenceId: operation.occurrenceId,
    generation: operation.generation,
    expectedRevision: operation.revision,
    responder: operation.responder,
    action: 'answer',
    body
  }
}
