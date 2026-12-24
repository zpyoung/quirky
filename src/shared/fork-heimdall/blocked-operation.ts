import { z } from 'zod'
import { OWNER_INTERVENTION_TEXT_MAX_LENGTH } from './owner/intervention'

export const BLOCKED_OPERATION_VERSION = 1

const IdSchema = z.string().trim().min(1)
const TimestampSchema = z.number().int().nonnegative()

export const BlockedOperationKindSchema = z.enum([
  'automatic-retry',
  'owner-decision',
  'user-approval',
  'intentional-pause'
])
export type BlockedOperationKind = z.infer<typeof BlockedOperationKindSchema>

export const BlockedOperationResponderSchema = z
  .object({ kind: z.enum(['engine', 'owner', 'user']), id: IdSchema })
  .strict()
export type BlockedOperationResponder = z.infer<typeof BlockedOperationResponderSchema>

// Only `answer` is settled by the command envelope; the others name the engine's existing command.
export const BlockedOperationActionSchema = z.enum([
  'answer',
  'intervene',
  'approve',
  'resume',
  'reply-to-worker',
  'raise-budget'
])
export type BlockedOperationAction = z.infer<typeof BlockedOperationActionSchema>

export const BlockedOperationScopeSchema = z
  .object({ host: IdSchema, project: IdSchema, sourceEngine: IdSchema, runId: IdSchema })
  .strict()
export type BlockedOperationScope = z.infer<typeof BlockedOperationScopeSchema>

export const BlockedOperationWaitSchema = z.discriminatedUnion('policy', [
  z
    .object({
      policy: z.literal('bounded'),
      nextWakeAtMs: TimestampSchema.nullable(),
      escalationDeadlineMs: TimestampSchema.nullable()
    })
    .strict(),
  z.object({ policy: z.literal('indefinite') }).strict()
])
export type BlockedOperationWait = z.infer<typeof BlockedOperationWaitSchema>

export const BlockedOperationDispositionSchema = z.enum(['resolved', 'resumed', 'cancelled'])
export type BlockedOperationDisposition = z.infer<typeof BlockedOperationDispositionSchema>

export const BlockedOperationHistoryEntrySchema = z
  .object({
    atMs: TimestampSchema,
    event: z.enum(['opened', 'transferred', 'answered', 'settled']),
    responder: BlockedOperationResponderSchema,
    generation: z.number().int().positive(),
    operationId: IdSchema.nullable(),
    disposition: BlockedOperationDispositionSchema.nullable()
  })
  .strict()
export type BlockedOperationHistoryEntry = z.infer<typeof BlockedOperationHistoryEntrySchema>

export const BlockedOperationSchema = BlockedOperationScopeSchema.extend({
  version: z.literal(BLOCKED_OPERATION_VERSION),
  /** The engine's own name for what is blocked; it recurs across occurrences. */
  subjectId: IdSchema,
  occurrenceId: IdSchema,
  generation: z.number().int().positive(),
  revision: z.number().int().positive(),
  kind: BlockedOperationKindSchema,
  reason: z.string().nullable(),
  evidence: z.array(z.object({ type: z.literal('ledger-entry'), ref: IdSchema }).strict()),
  responder: BlockedOperationResponderSchema,
  allowedActions: z.array(BlockedOperationActionSchema),
  openedAtMs: TimestampSchema.nullable(),
  wait: BlockedOperationWaitSchema,
  fallback: z.enum(['re-wake', 'escalate-to-user', 'none']),
  settled: z
    .object({ disposition: BlockedOperationDispositionSchema, atMs: TimestampSchema })
    .strict()
    .nullable(),
  history: z.array(BlockedOperationHistoryEntrySchema)
}).strict()
export type BlockedOperation = z.infer<typeof BlockedOperationSchema>

export const BlockedOperationCommandSchema = z
  .object({
    version: z.literal(BLOCKED_OPERATION_VERSION),
    operationId: IdSchema.max(200),
    scope: BlockedOperationScopeSchema,
    occurrenceId: IdSchema,
    generation: z.number().int().positive(),
    expectedRevision: z.number().int().positive(),
    responder: BlockedOperationResponderSchema,
    action: BlockedOperationActionSchema,
    body: z.string().trim().min(1).max(OWNER_INTERVENTION_TEXT_MAX_LENGTH).nullable()
  })
  .strict()
export type BlockedOperationCommand = z.infer<typeof BlockedOperationCommandSchema>

export const BlockedOperationRefusalSchema = z.enum([
  'wrong-scope',
  'stale-occurrence',
  'stale-generation',
  'stale-revision',
  'displaced-responder',
  'already-settled',
  'not-permitted',
  'operation-conflict',
  'invalid-command',
  // only a forwarding client's transport returns these two
  'owner-unreachable',
  'unsupported-capability'
])
export type BlockedOperationRefusal = z.infer<typeof BlockedOperationRefusalSchema>

export const BlockedOperationOutcomeSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('applied'),
      operationId: IdSchema,
      appliedAtMs: TimestampSchema
    })
    .strict(),
  z
    .object({
      status: z.literal('refused'),
      reason: BlockedOperationRefusalSchema,
      detail: z.string()
    })
    .strict(),
  z.object({ status: z.literal('indeterminate'), detail: z.string() }).strict()
])
export type BlockedOperationOutcome = z.infer<typeof BlockedOperationOutcomeSchema>

export function sameBlockedOperationScope(
  left: BlockedOperationScope,
  right: BlockedOperationScope
): boolean {
  return (
    left.host === right.host &&
    left.project === right.project &&
    left.sourceEngine === right.sourceEngine &&
    left.runId === right.runId
  )
}

/** Judges a command against the current projection; `null` means its occurrence is no longer current. */
export function judgeBlockedOperationCommand(
  current: BlockedOperation | null,
  command: BlockedOperationCommand
): { status: 'accept' } | { status: 'refused'; reason: BlockedOperationRefusal } {
  const refuse = (reason: BlockedOperationRefusal) => ({ status: 'refused' as const, reason })
  if (current === null) {
    return refuse('stale-occurrence')
  }
  if (!sameBlockedOperationScope(current, command.scope)) {
    return refuse('wrong-scope')
  }
  if (current.occurrenceId !== command.occurrenceId) {
    return refuse('stale-occurrence')
  }
  if (current.settled !== null) {
    return refuse('already-settled')
  }
  if (
    current.responder.kind !== command.responder.kind ||
    current.responder.id !== command.responder.id
  ) {
    return refuse('displaced-responder')
  }
  if (current.generation !== command.generation) {
    return refuse('stale-generation')
  }
  if (current.revision !== command.expectedRevision) {
    return refuse('stale-revision')
  }
  return current.allowedActions.includes(command.action)
    ? { status: 'accept' }
    : refuse('not-permitted')
}

/** One durable revision of an occurrence, as its engine recorded it. */
export type BlockedOperationStep = Pick<
  BlockedOperation,
  'kind' | 'reason' | 'responder' | 'allowedActions' | 'wait' | 'fallback'
> & {
  atMs: number
  ref: string
  transferOperationId: string | null
  answerOperationId: string | null
  answered: boolean
  disposition: BlockedOperationDisposition | null
}

export type BlockedOperationIdentity = BlockedOperationScope &
  Pick<BlockedOperation, 'subjectId' | 'occurrenceId'>

export function foldBlockedOperation(
  identity: BlockedOperationIdentity,
  steps: readonly [BlockedOperationStep, ...BlockedOperationStep[]],
  openedAtMs: number | null = steps[0].atMs
): BlockedOperation {
  const history: BlockedOperationHistoryEntry[] = []
  let generation = 1
  let responder = steps[0].responder
  let current = steps[0]
  for (const [index, step] of steps.entries()) {
    const transferred =
      step.disposition === null &&
      (step.responder.kind !== responder.kind || step.responder.id !== responder.id)
    if (transferred) {
      generation += 1
      responder = step.responder
    }
    const record = (
      event: BlockedOperationHistoryEntry['event'],
      operationId: string | null
    ): void => {
      history.push({
        atMs: step.atMs,
        event,
        responder,
        generation,
        operationId,
        disposition: step.disposition
      })
    }
    if (index === 0) {
      record('opened', step.transferOperationId)
    }
    if (step.answered) {
      record('answered', step.answerOperationId)
    }
    if (transferred && !step.answered) {
      record('transferred', step.transferOperationId)
    }
    if (step.disposition !== null) {
      record('settled', null)
    }
    current = step
  }
  return {
    version: BLOCKED_OPERATION_VERSION,
    ...identity,
    generation,
    revision: steps.length,
    kind: current.kind,
    reason: current.reason,
    evidence: [{ type: 'ledger-entry', ref: current.ref }],
    responder,
    allowedActions: current.disposition === null ? current.allowedActions : [],
    openedAtMs,
    wait: current.wait,
    fallback: current.fallback,
    settled:
      current.disposition === null
        ? null
        : { disposition: current.disposition, atMs: current.atMs },
    history
  }
}

/** What a reader without the detail grant may see: identity and state, no text or evidence. */
export function redactBlockedOperation(operation: BlockedOperation): BlockedOperation {
  return {
    ...operation,
    reason: null,
    evidence: [],
    history: operation.history.map((entry) => ({ ...entry, operationId: null }))
  }
}

export type BlockedOperationWaitReport = {
  occurrenceId: string
  kind: BlockedOperationKind
  responder: BlockedOperationResponder['kind']
  waitAgeMs: number | null
  transfers: number
  disposition: BlockedOperationDisposition | 'waiting'
}

export function blockedOperationWaitReport(
  operation: BlockedOperation,
  nowMs: number
): BlockedOperationWaitReport {
  return {
    occurrenceId: operation.occurrenceId,
    kind: operation.kind,
    responder: operation.responder.kind,
    waitAgeMs:
      operation.openedAtMs === null
        ? null
        : Math.max(0, (operation.settled?.atMs ?? nowMs) - operation.openedAtMs),
    transfers: operation.generation - 1,
    disposition: operation.settled?.disposition ?? 'waiting'
  }
}
