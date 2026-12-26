import { createHash } from 'node:crypto'
import { z } from 'zod'
import { OWNING_HOST } from './resource-entry'
import { healthReasonSchema, healthStateSchema } from './source-health'

export const MAX_START_RESOURCES = 20
export const MAX_WORKERS = 32

export const startTargetSchema = z.enum(['task', 'investigation', 'loop', 'workstream'])
export type StartTarget = z.infer<typeof startTargetSchema>

const surfaceSchema = z.enum(['chat', 'terminal'])
const permissionSchema = z.enum([
  'plan',
  'ask',
  'accept-edits',
  'auto',
  'full-access',
  'own-settings'
])
export const sessionStartSchema = z.object({
  surface: surfaceSchema,
  permissionMode: permissionSchema
})
export type SessionStart = z.infer<typeof sessionStartSchema>

const frozenHealthSchema = z.strictObject({
  state: healthStateSchema,
  reason: healthReasonSchema.nullable(),
  observedRevision: z.string().min(1).nullable()
})
export type FrozenHealth = z.infer<typeof frozenHealthSchema>

const frozenResourceSchema = z.strictObject({
  id: z.string().min(1),
  revision: z.int().positive(),
  bindingRevision: z.int().positive(),
  title: z.string().min(1),
  includedText: z.string().min(1).nullable(),
  health: frozenHealthSchema,
  /** Absent on drafts planned before policies. Present ones are rechecked at confirm. */
  policy: z.enum(['required', 'on-demand', 'reference', 'evidence', 'human-only']).optional(),
  handle: z.string().min(1).optional(),
  evidence: z
    .strictObject({
      id: z.string().min(1),
      revision: z.string().min(1),
      digest: z.string().min(1)
    })
    .optional()
})
export type FrozenResource = z.infer<typeof frozenResourceSchema>

/** Everything that was reviewed. What a target doesn't use is null. */
export const startPayloadSchema = z.strictObject({
  version: z.literal(1),
  /** The launcher's task identity this draft was planned under, when it supplied one. */
  taskId: z.string().min(1).max(200).nullable().optional(),
  target: startTargetSchema,
  goal: z.string().min(1),
  projectKey: z.string().min(1),
  hostId: z.literal(OWNING_HOST),
  /** How often the project had been taken back from this plugin. More since then is a new approval. */
  withdrawals: z.int().nonnegative(),
  workspace: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }).nullable(),
  agent: z.string().min(1).nullable(),
  surface: surfaceSchema.nullable(),
  permissionMode: permissionSchema.nullable(),
  workerLimit: z.int().min(1).max(MAX_WORKERS).nullable(),
  title: z.string().min(1),
  prompt: z.string().min(1),
  resources: z.array(frozenResourceSchema).min(1).max(MAX_START_RESOURCES)
})
export type StartPayload = z.infer<typeof startPayloadSchema>

/** Fixed codes, so a reason never repeats what another part of the host said. */
export const startReasonSchema = z.enum([
  'expired',
  'changed',
  'withdrawn',
  'workspace_not_found',
  'lease_denied',
  'worker_cap_reached',
  'peer_offline',
  'agent_unavailable',
  'scope_denied',
  'launch_failed',
  'window_unavailable',
  'not_enabled',
  'incompatible',
  'refused'
])
export type StartReason = z.infer<typeof startReasonSchema>

export type DigestedStart = {
  id: string
  projectKey: string
  subject: string
  payload: string
  expiresAt: number
}

export const digestOfStart = ({ id, projectKey, subject, payload, expiresAt }: DigestedStart) =>
  createHash('sha256')
    .update(JSON.stringify([1, id, projectKey, subject, JSON.parse(payload), expiresAt]))
    .digest('hex')

const OPERATION = 'start:'
/** Names the one request that was reviewed, to every part of the app that acts on it. */
export const operationOfStart = (digest: string): string => `${OPERATION}${digest}`
export const digestOfOperation = (operationId: string): string | null =>
  operationId.startsWith(OPERATION) ? operationId.slice(OPERATION.length) : null

/** Cuts between characters, so half of an emoji is never sent. */
export function cutText(text: string, max: number): string {
  const cut = text.slice(0, max)
  return cut.length < text.length && /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}
