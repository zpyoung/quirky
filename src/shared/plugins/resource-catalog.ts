import { z } from 'zod'
import type { PluginCapabilityKind } from './plugin-capabilities'
import {
  liveResourceTarget,
  liveResourceUnavailableReasons,
  resourceCursor,
  resourceFieldPaths
} from './live-resources'
import { projectScope } from './project-catalog'
import { workflowKey } from './workflow-key'

/** UTF-8 bytes of one answer. A token is at least one byte, so this also bounds its tokens. */
export const RESOURCE_CATALOG_BYTES = {
  min: 2048,
  list: { default: 4096, max: 16_384 },
  read: { default: 8192, max: 32_768 },
  describe: 8192
} as const
const answerBytes = (limit: { default: number; max: number }) =>
  z.number().int().min(RESOURCE_CATALOG_BYTES.min).max(limit.max).default(limit.default)

/** What the calling plugin lets this task use. It narrows the catalog and never adds to it. */
const eligibleResources = z
  .array(
    z.strictObject({
      resource: liveResourceTarget,
      fields: resourceFieldPaths.optional(),
      /** Only this revision may be read. */
      at: resourceCursor.optional(),
      /** The task policy for this resource. Human-only never reaches the catalog at all. */
      policy: z.enum(['required', 'on-demand', 'reference', 'evidence', 'human-only']).optional()
    })
  )
  .max(200)
  .optional()
export type EligibleResources = z.infer<typeof eligibleResources>

const scope = { projectKey: projectScope, eligible: eligibleResources }
const handle = z.string().min(1).max(64)

export const resourceCatalogListParams = z.strictObject({
  ...scope,
  query: z.string().max(200).default(''),
  cursor: z.string().min(1).max(64).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  maxBytes: answerBytes(RESOURCE_CATALOG_BYTES.list)
})
export type ResourceCatalogListParams = z.infer<typeof resourceCatalogListParams>

export const resourceCatalogDescribeParams = z.strictObject({ ...scope, handle })

export const resourceCatalogReadParams = z.strictObject({
  ...scope,
  handle,
  key: workflowKey.optional(),
  fields: resourceFieldPaths.optional(),
  /** The `next` of an earlier answer. */
  from: workflowKey.optional(),
  maxBytes: answerBytes(RESOURCE_CATALOG_BYTES.read)
})
export type ResourceCatalogReadParams = z.infer<typeof resourceCatalogReadParams>

const catalogRefusal = z.strictObject({
  status: z.literal('unavailable'),
  reason: z.enum([
    ...liveResourceUnavailableReasons,
    'stale_handle',
    'stale_cursor',
    'invalid_key',
    'unknown_field',
    'unknown_record',
    'revision_changed',
    'rate_limited',
    'policy_denied'
  ]),
  retryAfterMs: z.number().int().positive().optional()
})
export type ResourceCatalogRefusal = z.infer<typeof catalogRefusal>

const resourceEntry = {
  handle,
  provider: z.string(),
  type: workflowKey,
  schema: z.number().int().positive(),
  /** Set when the handle names one resource, so a read needs no key. */
  key: workflowKey.optional()
}
const catalogEntry = z.strictObject({
  ...resourceEntry,
  description: z.string(),
  freshness: z.enum(['current', 'frozen'])
})
export type ResourceCatalogEntry = z.infer<typeof catalogEntry>

export const resourceCatalogListResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('listed'),
    entries: z.array(catalogEntry),
    total: z.number().int().nonnegative(),
    next: z.string().nullable()
  }),
  catalogRefusal
])
export type ResourceCatalogListResult = z.infer<typeof resourceCatalogListResult>

const keyParameter = z.strictObject({
  type: z.literal('string'),
  description: z.string(),
  enum: z.array(workflowKey).optional(),
  pattern: z.string().optional()
})
export const resourceCatalogDescribeResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('described'),
    ...catalogEntry.shape,
    parameters: z.strictObject({
      type: z.literal('object'),
      properties: z.strictObject({ key: keyParameter.optional() }),
      required: z.array(z.literal('key')),
      additionalProperties: z.literal(false)
    }),
    fields: z.array(z.string()),
    moreFields: z.number().int().nonnegative(),
    /** How long one answer may be relied on. */
    validForMs: z.number().int().positive(),
    /** The only revision that a frozen entry gives. */
    revision: resourceCursor.nullable()
  }),
  catalogRefusal
])
export type ResourceCatalogDescribeResult = z.infer<typeof resourceCatalogDescribeResult>

export const resourceCatalogReadResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('read'),
    ...resourceEntry,
    key: workflowKey,
    revision: resourceCursor,
    state: z.enum(['current', 'stale']),
    freshness: z.strictObject({ observedAt: z.number(), staleAt: z.number().nullable() }),
    coverage: z.strictObject({
      state: z.enum(['complete', 'partial']),
      missing: z.array(z.string())
    }),
    /** Missing paths that didn't fit. */
    moreMissing: z.number().int().nonnegative(),
    health: z.strictObject({
      state: z.enum(['healthy', 'degraded', 'unreachable']),
      reason: z.string().nullable()
    }),
    expiresAt: z.number(),
    records: z.array(z.strictObject({ id: workflowKey, value: z.record(z.string(), z.unknown()) })),
    /** A record that didn't fit in an answer of its own. */
    oversized: z.strictObject({ id: workflowKey, bytes: z.number() }).nullable(),
    next: workflowKey.nullable(),
    /** Records from `next` on. */
    remaining: z.number().int().nonnegative()
  }),
  catalogRefusal
])
export type ResourceCatalogReadResult = z.infer<typeof resourceCatalogReadResult>

const capability: PluginCapabilityKind = 'liveResources:read'
/** None of these changes anything, and each runs for the caller of a running command. */
export const resourceCatalogMethods = [
  {
    name: 'resourceCatalog.list',
    capability,
    params: resourceCatalogListParams,
    result: resourceCatalogListResult
  },
  {
    name: 'resourceCatalog.describe',
    capability,
    params: resourceCatalogDescribeParams,
    result: resourceCatalogDescribeResult
  },
  {
    name: 'resourceCatalog.read',
    capability,
    params: resourceCatalogReadParams,
    result: resourceCatalogReadResult
  }
]
