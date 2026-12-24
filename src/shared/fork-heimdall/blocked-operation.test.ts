import { describe, expect, it } from 'vitest'
import { BLOCKED_OPERATION_HANDOFF_FIXTURE } from './blocked-operation-handoff-fixture'
import {
  BlockedOperationSchema,
  foldBlockedOperation,
  judgeBlockedOperationCommand,
  redactBlockedOperation,
  type BlockedOperationCommand,
  type BlockedOperationStep
} from './blocked-operation'

const step: BlockedOperationStep = {
  kind: 'owner-decision',
  reason: 'raw failure text',
  responder: { kind: 'user', id: 'operator' },
  allowedActions: ['answer'],
  wait: { policy: 'indefinite' },
  fallback: 'none',
  atMs: 1,
  ref: 'event-1',
  transferOperationId: 'transfer-1',
  answerOperationId: null,
  answered: false,
  disposition: null
}
const scope = { host: 'local', project: 'repo-1', sourceEngine: 'any-engine', runId: 'run-1' }
// user -> owner -> user, so the first generation's responder is current again
const operation = foldBlockedOperation(
  { ...scope, subjectId: 'subject', occurrenceId: 'subject#1' },
  [step, { ...step, atMs: 2, responder: { kind: 'owner', id: 'claude' } }, { ...step, atMs: 3 }]
)
const command: BlockedOperationCommand = {
  version: 1,
  operationId: 'op-1',
  scope,
  occurrenceId: 'subject#1',
  generation: 3,
  expectedRevision: 3,
  responder: { kind: 'user', id: 'operator' },
  action: 'answer',
  body: 'yes'
}

describe('judgeBlockedOperationCommand', () => {
  it('accepts only the current generation and revision, even from a returned responder', () => {
    expect(judgeBlockedOperationCommand(operation, command)).toEqual({ status: 'accept' })
    expect(judgeBlockedOperationCommand(operation, { ...command, generation: 1 })).toMatchObject({
      reason: 'stale-generation'
    })
    expect(
      judgeBlockedOperationCommand(operation, { ...command, expectedRevision: 2 })
    ).toMatchObject({ reason: 'stale-revision' })
  })

  it('leaves no text, evidence or operation id to a reader without the grant', () => {
    const redacted = JSON.stringify(redactBlockedOperation(operation))
    for (const detail of ['raw failure text', 'event-1', 'transfer-1']) {
      expect(redacted).not.toContain(detail)
    }
  })
})

describe('the shared handoff fixture', () => {
  it.each(BLOCKED_OPERATION_HANDOFF_FIXTURE.cases)('$name', ({ against, command, refusal }) => {
    expect(judgeBlockedOperationCommand(BlockedOperationSchema.parse(against), command)).toEqual(
      refusal === null ? { status: 'accept' } : { status: 'refused', reason: refusal }
    )
  })
})
