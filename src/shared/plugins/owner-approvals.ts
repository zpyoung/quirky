import { z } from 'zod'
import { projectScope } from './project-catalog'

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)

export const ownerApprovalOption = z.strictObject({
  id: token,
  label: z.string().min(1).max(160),
  description: z.string().max(400).optional()
})

export const ownerApprovalSubmitParams = z.strictObject({
  operationId: token,
  projectKey: projectScope,
  correlationId: token,
  question: z.string().min(1).max(2000),
  options: z.array(ownerApprovalOption).max(12).optional(),
  floor: z.enum(['scope-change', 'irreversible']).optional(),
  batchWindowMs: z.number().int().min(0).max(600_000).optional(),
  /** A notice that waits on nobody; requires ownerApprovals.updates@1. */
  informational: z.literal(true).optional(),
  /** When the event a notice reports happened, in epoch ms; requires ownerApprovals.occurredAt@1. */
  occurredAt: z.number().int().nonnegative().optional()
})

export const ownerApprovalSubmitResult = z.strictObject({
  status: z.enum(['pending', 'already_submitted']),
  approvalId: token,
  correlationId: token
})

export const ownerApprovalWithdrawParams = z.strictObject({
  projectKey: projectScope,
  correlationId: token
})

export const ownerApprovalWithdrawResult = z.strictObject({
  withdrawn: z.boolean()
})

export const ownerApprovalResolution = z.strictObject({
  cursor: z.string().min(1).max(64),
  approvalId: token,
  correlationId: token,
  projectKey: projectScope,
  state: z.enum(['answered', 'withdrawn', 'expired']),
  optionId: token.nullable(),
  text: z.string().max(4000).nullable(),
  actor: z.string().min(1).max(128).nullable(),
  resolvedAt: z.number().int().nonnegative()
})

export const ownerApprovalChangesParams = z.strictObject({
  projectKey: projectScope,
  cursor: z.string().max(64).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  /** Keep each answer until it is acknowledged; requires ownerApprovals.acknowledge@1. */
  acknowledges: z.literal(true).optional()
})

export const ownerApprovalChangesResult = z.strictObject({
  items: z.array(ownerApprovalResolution),
  cursor: z.string().max(64).nullable()
})

/** What an `acknowledges` request gets, apart so a request without it gets today's result. */
export const ownerApprovalDeliveryChangesResult = z.strictObject({
  items: z.array(ownerApprovalResolution.extend({ deliveryId: token.optional() })),
  cursor: z.string().max(64).nullable(),
  /** The cursor was from before a restart or unreadable, so this page starts from the oldest. */
  reset: z.literal(true).optional()
})

export const ownerApprovalEitherChangesResult = z.union([
  ownerApprovalChangesResult,
  ownerApprovalDeliveryChangesResult
])

export const ownerApprovalAcknowledgeParams = z.strictObject({
  projectKey: projectScope,
  deliveryIds: z.array(token).min(1).max(100)
})

export const ownerApprovalAcknowledgeResult = z.strictObject({
  acknowledged: z.number().int().nonnegative()
})

export type OwnerApprovalOption = z.infer<typeof ownerApprovalOption>
export type OwnerApprovalSubmitParams = z.infer<typeof ownerApprovalSubmitParams>
export type OwnerApprovalSubmitResult = z.infer<typeof ownerApprovalSubmitResult>
export type OwnerApprovalWithdrawParams = z.infer<typeof ownerApprovalWithdrawParams>
export type OwnerApprovalWithdrawResult = z.infer<typeof ownerApprovalWithdrawResult>
export type OwnerApprovalResolution = z.infer<typeof ownerApprovalResolution>
export type OwnerApprovalChangesParams = z.infer<typeof ownerApprovalChangesParams>
export type OwnerApprovalChangesResult = z.infer<typeof ownerApprovalDeliveryChangesResult>
