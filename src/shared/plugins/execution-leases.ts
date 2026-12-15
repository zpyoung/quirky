import { z } from 'zod'
import { projectScope } from './project-catalog'

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const handle = z.string().min(1).max(256)

export const executionLeaseAcquireParams = z.strictObject({
  operationId: token,
  projectKey: projectScope,
  leaseId: token,
  allowedWorkspaceIds: z.array(handle).min(1).max(64),
  maxConcurrentWorkers: z.number().int().min(0).max(64),
  ttlMs: z.number().int().min(5_000).max(86_400_000),
  allowExpansion: z.boolean()
})

export const executionLeaseUpdateParams = z.strictObject({
  projectKey: projectScope,
  leaseId: token,
  allowedWorkspaceIds: z.array(handle).min(1).max(64),
  maxConcurrentWorkers: z.number().int().min(0).max(64),
  ttlMs: z.number().int().min(5_000).max(86_400_000)
})

export const executionLeaseReleaseParams = z.strictObject({
  projectKey: projectScope,
  leaseId: token
})

export const executionLeaseStatusParams = z.strictObject({
  projectKey: projectScope,
  leaseId: token
})

export const executionLeaseSnapshot = z.strictObject({
  leaseId: token,
  projectKey: projectScope,
  active: z.boolean(),
  allowedWorkspaceIds: z.array(handle),
  maxConcurrentWorkers: z.number().int().min(0),
  activeWorkers: z.number().int().min(0),
  allowExpansion: z.boolean(),
  expiresAt: z.number().int().nonnegative()
})

export const executionLeaseAcquireResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('acquired'), lease: executionLeaseSnapshot }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum(['workspace_claimed', 'scope_denied', 'invalid_limit']),
    reason: z.string().min(1).max(500)
  })
])

export const executionLeaseUpdateResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('updated'), lease: executionLeaseSnapshot }),
  z.strictObject({
    status: z.literal('refused'),
    code: z.enum(['not_found', 'expansion_forbidden', 'workspace_claimed', 'scope_denied']),
    reason: z.string().min(1).max(500)
  })
])

export const executionLeaseReleaseResult = z.strictObject({
  released: z.boolean()
})

export const executionLeaseStatusResult = z.strictObject({
  lease: executionLeaseSnapshot.nullable()
})

export type ExecutionLeaseAcquireParams = z.infer<typeof executionLeaseAcquireParams>
export type ExecutionLeaseAcquireResult = z.infer<typeof executionLeaseAcquireResult>
export type ExecutionLeaseUpdateParams = z.infer<typeof executionLeaseUpdateParams>
export type ExecutionLeaseUpdateResult = z.infer<typeof executionLeaseUpdateResult>
export type ExecutionLeaseReleaseParams = z.infer<typeof executionLeaseReleaseParams>
export type ExecutionLeaseReleaseResult = z.infer<typeof executionLeaseReleaseResult>
export type ExecutionLeaseStatusParams = z.infer<typeof executionLeaseStatusParams>
export type ExecutionLeaseStatusResult = z.infer<typeof executionLeaseStatusResult>
export type ExecutionLeaseSnapshot = z.infer<typeof executionLeaseSnapshot>
