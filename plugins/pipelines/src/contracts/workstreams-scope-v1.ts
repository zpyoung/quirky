import { z } from 'zod'

export const WORKSTREAMS_SCOPE_CONTRACT_VERSION = 1 as const

export const scopeToken = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
export const scopeMemberKey = z
  .string()
  .regex(/^[A-Za-z0-9][^\0\r\n]*$/)
  .max(4200)
export const workspaceHandle = z
  .string()
  .regex(/^(worktree|folder):[^\0\r\n]+$/)
  .max(4110)

export const scopeMemberOwnership = z.enum(['home', 'owned', 'attached'])
export const scopeMemberKind = z.enum(['git', 'folder'])

export const scopeMemberSchema = z.strictObject({
  memberKey: scopeMemberKey,
  workspaceId: workspaceHandle,
  hostId: z.string().min(1).max(256),
  repoId: z.string().min(1).max(256).nullable(),
  label: z.string().min(1).max(256),
  kind: scopeMemberKind,
  ownership: scopeMemberOwnership,
  remote: z.boolean()
})

export const scopeCapabilitiesSchema = z.strictObject({
  canExpandMembers: z.boolean(),
  canUseLiaison: z.boolean(),
  canReopen: z.boolean(),
  workerLimit: z.number().int().min(1).max(32),
  supportsRemoteWorkers: z.boolean()
})

export const scopeSnapshotSchema = z.strictObject({
  scopeId: scopeToken,
  owner: z.string().min(1).max(256),
  projectKey: z.string().min(1).max(512),
  active: z.boolean(),
  restricted: z.boolean(),
  listedInWorkstreams: z.boolean(),
  lifecycleEpoch: z.number().int().positive(),
  membershipRevision: z.number().int().nonnegative(),
  orchestratorSessionId: scopeToken.nullable(),
  members: z.array(scopeMemberSchema).max(64),
  capabilities: scopeCapabilitiesSchema
})

export const scopeLeaseSchema = z.strictObject({
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken,
  lifecycleEpoch: z.number().int().positive(),
  membershipRevision: z.number().int().nonnegative(),
  restricted: z.boolean(),
  expiresAt: z.number().int().positive()
})

export const scopeGetParams = z.strictObject({
  scopeId: scopeToken
})

export const scopeGetResult = z.discriminatedUnion('found', [
  z.strictObject({ found: z.literal(true), snapshot: scopeSnapshotSchema }),
  z.strictObject({
    found: z.literal(false),
    reason: z.enum(['not_found', 'scope_denied'])
  })
])

export const scopeEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    eventId: scopeToken,
    cursor: scopeToken,
    scopeId: scopeToken,
    lifecycleEpoch: z.number().int().positive(),
    membershipRevision: z.number().int().nonnegative(),
    at: z.string().min(1).max(64),
    kind: z.literal('scope.closed'),
    reason: z.string().max(256)
  }),
  z.strictObject({
    eventId: scopeToken,
    cursor: scopeToken,
    scopeId: scopeToken,
    lifecycleEpoch: z.number().int().positive(),
    membershipRevision: z.number().int().nonnegative(),
    at: z.string().min(1).max(64),
    kind: z.literal('scope.reopened')
  }),
  z.strictObject({
    eventId: scopeToken,
    cursor: scopeToken,
    scopeId: scopeToken,
    lifecycleEpoch: z.number().int().positive(),
    membershipRevision: z.number().int().nonnegative(),
    at: z.string().min(1).max(64),
    kind: z.literal('scope.member.changed'),
    memberKey: scopeMemberKey
  }),
  z.strictObject({
    eventId: scopeToken,
    cursor: scopeToken,
    scopeId: scopeToken,
    lifecycleEpoch: z.number().int().positive(),
    membershipRevision: z.number().int().nonnegative(),
    at: z.string().min(1).max(64),
    kind: z.literal('scope.member.removed'),
    memberKey: scopeMemberKey,
    workspaceId: workspaceHandle
  }),
  z.strictObject({
    eventId: scopeToken,
    cursor: scopeToken,
    scopeId: scopeToken,
    lifecycleEpoch: z.number().int().positive(),
    membershipRevision: z.number().int().nonnegative(),
    at: z.string().min(1).max(64),
    kind: z.literal('scope.decision.settled'),
    decisionId: scopeToken,
    correlationId: scopeToken,
    optionId: z.string().max(128).nullable(),
    text: z.string().max(4096).nullable(),
    settledBy: z.enum(['owner', 'paired-device', 'liaison', 'system']),
    actor: z.string().max(256).nullable()
  }),
  z.strictObject({
    eventId: scopeToken,
    cursor: scopeToken,
    scopeId: scopeToken,
    lifecycleEpoch: z.number().int().positive(),
    membershipRevision: z.number().int().nonnegative(),
    at: z.string().min(1).max(64),
    kind: z.literal('scope.worker.ended'),
    sessionId: scopeToken,
    memberKey: scopeMemberKey.nullable(),
    outcome: z.enum(['completed', 'failed', 'cancelled', 'crashed', 'timeout']),
    summary: z.string().max(4096).nullable()
  }),
  z.strictObject({
    eventId: scopeToken,
    cursor: scopeToken,
    scopeId: scopeToken,
    lifecycleEpoch: z.number().int().positive(),
    membershipRevision: z.number().int().nonnegative(),
    at: z.string().min(1).max(64),
    kind: z.literal('scope.worker.waiting'),
    sessionId: scopeToken,
    question: z.string().max(2048),
    options: z
      .array(z.strictObject({ id: z.string().max(128), label: z.string().max(256) }))
      .max(12)
  }),
  z.strictObject({
    eventId: scopeToken,
    cursor: scopeToken,
    scopeId: scopeToken,
    lifecycleEpoch: z.number().int().positive(),
    membershipRevision: z.number().int().nonnegative(),
    at: z.string().min(1).max(64),
    kind: z.literal('scope.orchestrator.unresponsive'),
    since: z.string().min(1).max(64)
  })
])

export const scopeChangesParams = z.strictObject({
  scopeId: scopeToken.optional(),
  cursor: scopeToken.optional(),
  limit: z.number().int().min(1).max(100).default(50)
})

export const scopeChangesResult = z.strictObject({
  events: z.array(scopeEventSchema).max(100),
  cursor: scopeToken.nullable()
})

export const scopeAcquireParams = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('attach'),
    operationId: scopeToken,
    scopeId: scopeToken,
    expectedEpoch: z.number().int().positive(),
    expectedMembershipRevision: z.number().int().nonnegative()
  }),
  z.strictObject({
    mode: z.literal('restricted-one-off'),
    operationId: scopeToken,
    workspaceId: workspaceHandle,
    hostId: z.string().min(1).max(256),
    workspaceLabel: z.string().min(1).max(256),
    goal: z.string().min(1).max(2000),
    workerLimit: z.number().int().min(1).max(4).default(1)
  })
])

export const scopeRefusalCode = z.enum([
  'already_leased',
  'workspace_in_other_scope',
  'scope_inactive',
  'epoch_mismatch',
  'membership_mismatch',
  'restricted_scope_violation',
  'worker_limit_reached',
  'peer_unreachable',
  'scope_denied',
  'not_found'
])

export const scopeAcquireResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('acquired'),
    operationId: scopeToken,
    lease: scopeLeaseSchema,
    snapshot: scopeSnapshotSchema
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: scopeToken,
    code: scopeRefusalCode,
    reason: z.string().max(512)
  })
])

/** The host sends this for the consumer, so the consumer only declares it. */
export const scopeRenewParams = z.strictObject({
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken
})

export const scopeRenewResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('renewed'),
    lease: scopeLeaseSchema,
    snapshot: scopeSnapshotSchema
  }),
  z.strictObject({
    status: z.literal('refused'),
    code: scopeRefusalCode,
    reason: z.string().max(512)
  })
])

export const scopeReleaseParams = z.strictObject({
  operationId: scopeToken,
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken,
  outcome: z.enum(['finished', 'stopped', 'failed', 'worktree-removed']),
  prUrl: z.string().max(1024).nullable().optional()
})

export const scopeReleaseResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.enum(['released', 'already_released']),
    operationId: scopeToken,
    workspacePreserved: z.literal(true)
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: scopeToken,
    code: scopeRefusalCode,
    reason: z.string().max(512)
  })
])

export const scopeStartWorkerParams = z.strictObject({
  operationId: scopeToken,
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken,
  expectedEpoch: z.number().int().positive(),
  expectedMembershipRevision: z.number().int().nonnegative(),
  memberKey: scopeMemberKey,
  hostId: z.string().min(1).max(256),
  role: z.enum(['work', 'check', 'fix']),
  agent: z.string().min(1).max(128),
  model: z.string().max(256).nullable().optional(),
  effort: z.string().max(64).nullable().optional(),
  continueSessionId: scopeToken.nullable().optional(),
  skill: z.string().max(256).nullable().optional(),
  prompt: z.string().min(1).max(32768),
  interactive: z.boolean().default(false)
})

export const scopeStartWorkerResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('started'),
    operationId: scopeToken,
    sessionId: scopeToken,
    surface: z.enum(['chat', 'terminal']),
    agent: z.string().min(1).max(128),
    model: z.string().max(256).nullable(),
    startedAt: z.string().min(1).max(64)
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: scopeToken,
    code: scopeRefusalCode,
    reason: z.string().max(512)
  })
])

export const scopeReportParams = z.strictObject({
  operationId: scopeToken,
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken,
  expectedEpoch: z.number().int().positive(),
  kind: z.string().min(1).max(64),
  summary: z.string().min(1).max(2048),
  subject: z.string().max(256).nullable().optional(),
  mirrorToLiaison: z.boolean().default(false),
  payload: z.record(z.string(), z.json()).optional()
})

export const scopeReportResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('recorded'),
    operationId: scopeToken,
    receiptId: scopeToken
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: scopeToken,
    code: scopeRefusalCode,
    reason: z.string().max(512)
  })
])

export const scopeRequestDecisionParams = z.strictObject({
  operationId: scopeToken,
  leaseId: scopeToken,
  token: scopeToken,
  scopeId: scopeToken,
  expectedEpoch: z.number().int().positive(),
  correlationId: scopeToken,
  kind: z.string().min(1).max(64),
  floor: z.enum(['required-stage', 'advisory']),
  title: z.string().min(1).max(256),
  body: z.string().max(8192),
  options: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(128),
        label: z.string().min(1).max(256),
        description: z.string().max(512).optional()
      })
    )
    .max(12),
  targetSessionId: scopeToken.nullable().optional()
})

export const scopeRequestDecisionResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('filed'),
    operationId: scopeToken,
    decisionId: scopeToken
  }),
  z.strictObject({
    status: z.literal('refused'),
    operationId: scopeToken,
    code: scopeRefusalCode,
    reason: z.string().max(512)
  })
])

export type ScopeRefusalCode = z.infer<typeof scopeRefusalCode>
export type ScopeMember = z.infer<typeof scopeMemberSchema>
export type ScopeSnapshot = z.infer<typeof scopeSnapshotSchema>
export type ScopeLease = z.infer<typeof scopeLeaseSchema>
export type ScopeEvent = z.infer<typeof scopeEventSchema>
export type ScopeAcquireRequest = z.infer<typeof scopeAcquireParams>
export type ScopeAcquireResult = z.infer<typeof scopeAcquireResult>
export type ScopeRenewResult = z.infer<typeof scopeRenewResult>
export type ScopeReleaseRequest = z.infer<typeof scopeReleaseParams>
export type ScopeReleaseResult = z.infer<typeof scopeReleaseResult>
export type ScopeStartWorkerRequest = z.infer<typeof scopeStartWorkerParams>
export type ScopeStartWorkerResult = z.infer<typeof scopeStartWorkerResult>
export type ScopeReportRequest = z.infer<typeof scopeReportParams>
export type ScopeReportResult = z.infer<typeof scopeReportResult>
export type ScopeRequestDecisionRequest = z.infer<typeof scopeRequestDecisionParams>
export type ScopeRequestDecisionResult = z.infer<typeof scopeRequestDecisionResult>
export type ScopeChangesResult = z.infer<typeof scopeChangesResult>
export type ScopeGetResult = z.infer<typeof scopeGetResult>
