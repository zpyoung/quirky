import { z } from 'zod'
import { scopeMemberKey, scopeToken } from './workstreams-scope-v1'

export const WORKSTREAMS_SCOPE_WORKER_OBSERVATION_CONTRACT_VERSION = 1 as const

/**
 * Lease-bound observation and interrupt of one scope worker, for the lease holder alone.
 * Every request names the lease, the scope, the member and the session, so a consumer can
 * never reach a worker of another member, scope or project through these calls. The
 * Pipelines copy in `scope-worker-observation-v1.ts` is the same contract
 * apart from its import of the shared token shapes.
 */
export const scopeWorkerObservationRefusalCode = z.enum([
  'scope_denied',
  'not_found',
  'scope_inactive',
  'epoch_mismatch',
  'unsupported',
  'unconfirmed'
])

const observedState = z.enum(['working', 'attention', 'idle', 'ended'])

/** One tool call the host can prove, in the host's own minimal shape; omitted when none. */
export const observedToolCall = z.strictObject({
  callId: z.string().min(1).max(256),
  tool: z.string().min(1).max(128),
  state: z.enum(['running', 'completed', 'failed']),
  exitCode: z.number().int().nullable(),
  /** Failed only: a short host-computed hash of the normalized failure. */
  signature: z.string().min(1).max(256).optional()
})

export const scopeObserveWorkerParams = z.strictObject({
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken,
  expectedEpoch: z.number().int().positive(),
  memberKey: scopeMemberKey,
  sessionId: scopeToken
})

export const scopeObserveWorkerResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('observed'),
    sessionId: scopeToken,
    memberKey: scopeMemberKey,
    hostId: z.string().min(1).max(256),
    state: observedState,
    /** False only when the host proves the session has ended; never for a sleeping terminal. */
    alive: z.boolean(),
    /** Set when a terminal reads as ended only because it is asleep and would resume on open. */
    asleep: z.literal(true).optional(),
    /** Epoch milliseconds of the newest proved activity, when the host has one. */
    lastActivityAt: z.number().int().nonnegative().nullable(),
    waitingReason: z.string().max(2048).nullable(),
    pendingPrompt: z
      .strictObject({
        question: z.string().min(1).max(2048),
        options: z
          .array(z.strictObject({ id: z.string().max(128), label: z.string().max(256) }))
          .max(12)
      })
      .nullable(),
    /** Null when the host cannot tell whether a turn ever completed. */
    hasCompletedTurn: z.boolean().nullable(),
    turnId: z.string().max(256).nullable(),
    toolCalls: z.array(observedToolCall).max(100).optional(),
    observedAt: z.number().int().nonnegative()
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    sessionId: scopeToken,
    reason: z.string().min(1).max(512)
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: scopeWorkerObservationRefusalCode,
    reason: z.string().min(1).max(512)
  })
])

export const scopeInterruptWorkerParams = z.strictObject({
  operationId: scopeToken,
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken,
  expectedEpoch: z.number().int().positive(),
  memberKey: scopeMemberKey,
  sessionId: scopeToken,
  mode: z.enum(['cancel-turn', 'stop-session']),
  turnId: z.string().max(256).nullable().optional()
})

export const scopeInterruptWorkerResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('interrupted'),
    operationId: scopeToken,
    sessionId: scopeToken,
    effect: z.enum(['turn-cancelled', 'session-stopped'])
  }),
  z.strictObject({
    status: z.literal('already-ended'),
    operationId: scopeToken,
    sessionId: scopeToken
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: scopeToken,
    code: scopeWorkerObservationRefusalCode,
    reason: z.string().min(1).max(512)
  })
])

export const scopeAnswerWorkerParams = z.strictObject({
  operationId: scopeToken,
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken,
  expectedEpoch: z.number().int().positive(),
  memberKey: scopeMemberKey,
  sessionId: scopeToken,
  prompt: z.string().min(1).max(8192)
})

export const scopeAnswerWorkerResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('sent'),
    operationId: scopeToken,
    sessionId: scopeToken
  }),
  z.strictObject({
    status: z.literal('already-sent'),
    operationId: scopeToken,
    sessionId: scopeToken
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: scopeToken,
    code: scopeWorkerObservationRefusalCode,
    reason: z.string().min(1).max(512)
  })
])

export type ScopeWorkerObservationRefusalCode = z.infer<typeof scopeWorkerObservationRefusalCode>
export type ScopeObserveWorkerRequest = z.infer<typeof scopeObserveWorkerParams>
export type ScopeObserveWorkerResult = z.infer<typeof scopeObserveWorkerResult>
export type ScopeInterruptWorkerRequest = z.infer<typeof scopeInterruptWorkerParams>
export type ScopeInterruptWorkerResult = z.infer<typeof scopeInterruptWorkerResult>
export type ObservedToolCall = z.infer<typeof observedToolCall>
export type ScopeAnswerWorkerRequest = z.infer<typeof scopeAnswerWorkerParams>
export type ScopeAnswerWorkerResult = z.infer<typeof scopeAnswerWorkerResult>
