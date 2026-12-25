import { z } from 'zod'
import { workflowKey } from './plugin-job-contract'
import { projectScope } from './project-catalog'

const handle = z.string().min(1).max(256)
const amount = z.number().int().nonnegative()
const attempt = amount.min(1)
const policy = z.enum(['all-settled', 'fail-fast', 'first-settled'])
const outcome = z.enum(['succeeded', 'failed', 'cancelled', 'unknown'])
const relation = z.strictObject({
  blocksCompletion: z.boolean(),
  cancelWithParent: z.boolean(),
  sharesBudget: z.boolean()
})
const allowance = z.strictObject({
  id: workflowKey,
  parentId: workflowKey.nullable(),
  state: z.literal('open'),
  limits: z.strictObject({ costMicros: amount.optional(), concurrency: amount.optional() }),
  deadlineAt: amount.nullable().optional()
})
const reservation = z.strictObject({
  opId: workflowKey,
  digest: handle,
  allowanceId: workflowKey,
  kind: z.enum([
    'worker',
    'reviewer',
    'referee',
    'evaluator',
    'check',
    'tool',
    'retry',
    'correction',
    'reset',
    'nested-run'
  ]),
  pool: z.literal('work'),
  round: z.null(),
  slots: attempt,
  uses: z.strictObject({}),
  metered: z.boolean(),
  bound: z.strictObject({ costMicros: amount.nullable(), activeMs: z.null() }),
  boundKind: z.strictObject({
    costMicros: z.enum(['enforced', 'estimate', 'none']),
    activeMs: z.literal('none')
  })
})
const acting = { generation: amount }
const onAttempt = { childId: workflowKey, attempt }

/** What a plugin may say. The host adds the time and its own ID, and reports on sessions itself. */
export const sessionChildEvent = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('open'),
    ...acting,
    policy,
    sessionId: handle.nullable().optional(),
    allowance: allowance.nullable().optional()
  }),
  z.strictObject({ type: z.literal('resume'), ...acting }),
  z.strictObject({
    type: z.literal('attach'),
    ...acting,
    child: z.strictObject({
      id: workflowKey,
      parentId: workflowKey,
      projectKey: projectScope.optional(),
      workspaceId: handle.nullable(),
      writes: z.boolean(),
      leaseId: workflowKey.nullable(),
      relation
    }),
    attempt,
    opId: workflowKey,
    reservation: reservation.nullable().optional()
  }),
  z.strictObject({ type: z.literal('dispatch'), ...acting, ...onAttempt }),
  z.strictObject({
    type: z.literal('end'),
    ...onAttempt,
    outcome,
    proof: z.enum(['exited', 'not-sent']).nullable().optional()
  }),
  z.strictObject({
    type: z.literal('usage'),
    ...onAttempt,
    cumulativeMicros: amount.nullable(),
    quality: z.enum(['reported', 'estimated', 'partial', 'unavailable']),
    final: z.boolean()
  }),
  z.strictObject({
    type: z.literal('cancel'),
    ...acting,
    by: workflowKey.nullable().optional(),
    childId: workflowKey.nullable().optional()
  }),
  z.strictObject({ type: z.literal('close'), ...acting })
])

const attemptState = z.enum([
  'reserved',
  'dispatched',
  'working',
  'waiting',
  'idle',
  'unverifiable',
  'done'
])
const blocker = z.strictObject({
  childId: workflowKey,
  attempt,
  reason: z.enum([
    'not-started',
    'running',
    'waiting',
    'idle',
    'unverifiable',
    'outcome-unknown',
    'delegated-work',
    'not-stopped'
  ])
})

export const sessionChildrenView = z.strictObject({
  version: z.literal(1),
  rootId: workflowKey,
  projectKey: projectScope,
  hostId: handle,
  generation: amount,
  policy,
  state: z.enum(['open', 'cancelling', 'closed']),
  completion: z.strictObject({
    status: z.enum(['waiting', 'settling', 'complete']),
    result: z.enum(['succeeded', 'failed', 'cancelled', 'none']).nullable(),
    decidedBy: workflowKey.nullable(),
    blockers: z.array(blocker)
  }),
  children: z.array(
    z.strictObject({
      id: workflowKey,
      parentId: workflowKey,
      projectKey: projectScope,
      hostId: handle,
      workspaceId: handle.nullable(),
      writes: z.boolean(),
      leaseId: workflowKey.nullable(),
      relation,
      role: z.enum(['required', 'background', 'observer']),
      attempt,
      attempts: attempt,
      opId: workflowKey,
      state: attemptState,
      outcome: outcome.nullable(),
      proof: z.enum(['exited', 'not-sent']).nullable(),
      sessionId: handle.nullable(),
      delegated: z.array(z.strictObject({ id: z.string(), kind: z.string(), state: z.string() })),
      observedAt: amount.nullable(),
      endedAt: amount.nullable(),
      cancelRequestedAt: amount.nullable(),
      budgetState: z.enum(['reserved', 'dispatched', 'uncertain', 'settled', 'released']).nullable()
    })
  ),
  heldWorkspaces: z.array(z.strictObject({ workspaceId: handle, childId: workflowKey, attempt })),
  pendingStops: z.array(blocker),
  budget: z
    .strictObject({
      allowanceId: workflowKey,
      deadlineAt: amount.nullable(),
      spentMicros: amount.nullable(),
      heldMicros: amount.nullable(),
      limitMicros: amount.nullable(),
      remainingMicros: amount.nullable(),
      remainingIsUpperBound: z.boolean(),
      concurrency: z.strictObject({ used: amount, limit: amount.nullable() })
    })
    .nullable()
})

const refusal = z.enum([
  'unsupported-version',
  'invalid-event',
  'invalid-allowance',
  'invalid-operation',
  'parent-unknown',
  'parent-mismatch',
  'parent-not-running',
  'stale-generation',
  'child-unknown',
  'child-mismatch',
  'cycle',
  'cross-project',
  'limit-exceeded',
  'delegate-denied',
  'write-denied',
  'spend-denied',
  'cancel-denied',
  'workspace-busy',
  'attempt-open',
  'attempt-order',
  'operation-mismatch',
  'not-reserved',
  'already-dispatched',
  'session-mismatch',
  'session-taken',
  'children-open',
  'allowance-unknown',
  'deadline-passed',
  'concurrency-limit',
  'usage-unmeasured',
  'limit-reached',
  // Only a host can tell these three.
  'lease-denied',
  'worker-cap-reached',
  'proof-denied'
])
export const sessionChildOutcome = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    replayed: z.literal(true).optional(),
    attemptState: attemptState.optional(),
    chargedMicros: amount.optional()
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: refusal,
    dimension: z.literal('costMicros').optional(),
    allowanceId: workflowKey.optional(),
    attemptState: attemptState.optional(),
    blockers: z.array(blocker).optional()
  })
])

export const sessionChildRoot = z.strictObject({ projectKey: projectScope, rootId: workflowKey })
export const sessionChildRecordParams = sessionChildRoot.extend({ event: sessionChildEvent })
export const sessionChildRecordResult = z.strictObject({
  outcome: sessionChildOutcome,
  children: sessionChildrenView.nullable()
})
export const sessionChildrenReadResult = z.strictObject({
  children: sessionChildrenView.nullable()
})

export const sessionChildMethods = [
  {
    name: 'sessions.recordChild',
    mutation: true,
    params: sessionChildRecordParams,
    result: sessionChildRecordResult
  },
  {
    name: 'sessions.readChildren',
    mutation: false,
    params: sessionChildRoot,
    result: sessionChildrenReadResult
  }
]

export type SessionChildEvent = z.infer<typeof sessionChildEvent>
export type SessionChildOutcome = z.infer<typeof sessionChildOutcome>
export type SessionChildRecordParams = z.infer<typeof sessionChildRecordParams>
export type SessionChildRecordResult = z.infer<typeof sessionChildRecordResult>
export type SessionChildrenReadResult = z.infer<typeof sessionChildrenReadResult>
