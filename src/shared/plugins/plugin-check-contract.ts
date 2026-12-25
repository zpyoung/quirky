import { z } from 'zod'
import { documentSchema, occurrenceKey } from './plugin-job-contract'
import { jobSchema, lease } from './plugin-job'
import { workflowKey } from './workflow-key'
import { projectScope } from './project-catalog'

/** Reserved for the host in a plugin that declares checks@1, so its wake came from the provider. */
export const CHECK_SIGNAL = { name: 'checks.result', version: 1 } as const

const count = z.number().int().nonnegative()
const generation = count.min(1)
const task = z.strictObject({ id: workflowKey, generation })
export const revisionId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
export const checkName = z
  .string()
  .max(512)
  .regex(/^\P{Cc}+$/u)
export const providerNumber = z.string().regex(/^[1-9][0-9]{0,18}$/)

export const checkBudget = z.strictObject({
  expiresAt: count,
  reads: count.min(1).max(1000)
})
export const checkWaitParams = z.strictObject({
  lease,
  checkpoint: z.json(),
  wait: occurrenceKey,
  task,
  workspaceId: z
    .string()
    .max(4096)
    .regex(/^(?:worktree|folder):\P{Cc}+$/u),
  check: checkName,
  revision: revisionId,
  /** Needed only when several runs on the revision have a check with this name. */
  runId: providerNumber.optional(),
  budget: checkBudget
})
export type CheckWaitParams = z.infer<typeof checkWaitParams>

const unsupportedReason = z.enum([
  'folder_without_revision',
  'workspace_unavailable',
  'remote_workspace',
  'uncommitted_changes',
  'revision_mismatch',
  'revision_not_published',
  'provider_unsupported',
  'provider_unavailable',
  'check_not_found',
  'check_ambiguous',
  'run_unidentified'
])
export type CheckUnsupportedReason = z.infer<typeof unsupportedReason>

export const checkWaitResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.enum(['waiting', 'woken']),
    job: jobSchema,
    expected: documentSchema
  }),
  z.strictObject({ state: z.literal('unsupported'), reason: unsupportedReason })
])

export const checkTaskState = z.enum(['active', 'paused', 'over_budget', 'stopped'])
export type CheckTaskState = z.infer<typeof checkTaskState>
export const checkControlParams = z.strictObject({
  projectKey: projectScope,
  task,
  state: checkTaskState
})
export const checkControlResult = z.strictObject({ state: checkTaskState, cancelled: count })

export const checkStatusParams = occurrenceKey
export const checkStatusResult = z
  .strictObject({
    state: z.enum(['following', 'evidence', 'delivered', 'closed']),
    /** Why a wait is held, or why it closed without a wake. */
    reason: workflowKey.nullable(),
    task,
    readsLeft: count,
    expected: documentSchema,
    result: documentSchema.nullable()
  })
  .nullable()
