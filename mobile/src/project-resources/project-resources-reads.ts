import { z } from 'zod'
import type { RpcClient } from '../transport/rpc-client'
import { isMobileMethodUnavailableError } from '../transport/mobile-method-unavailable'
import { RpcIncompatibleReplyError } from '../transport/rpc-incompatible-reply-error'
import { rpcResultOrThrow } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

/** A newer host can send kinds and states this phone doesn't know, so they stay plain strings. */
const summaryFields = {
  id: z.string().min(1),
  title: z.string(),
  source: z.object({
    kind: z.string(),
    itemType: z.string().optional(),
    item: z.string().optional()
  }),
  shelf: z.string().nullable(),
  health: z.object({ state: z.string(), checkedAt: z.number().nullable() }),
  opens: z.enum(['web', 'text', 'desktop']).catch('desktop')
}
const useSchema = z.object({ kind: z.string(), name: z.string() })
const summarySchema = z.object({
  ...summaryFields,
  excerpt: z.string().nullable(),
  uses: z.array(useSchema),
  useCount: z.number()
})
const summariesSchema = z.object({
  project: z.string(),
  note: z
    .object({
      lastOutcome: z.string().nullable(),
      nextStep: z.string().nullable(),
      editedAt: z.number().nullable()
    })
    .nullable(),
  items: z.array(summarySchema),
  total: z.number(),
  nextCursor: z.string().nullable()
})
const detailSchema = z.object({
  ...summaryFields,
  url: z.url({ protocol: /^https?$/ }).nullable(),
  text: z.string().nullable(),
  note: z
    .object({
      description: z.string().nullable(),
      assumption: z.string().nullable(),
      sourceRevision: z.string().nullable()
    })
    .nullable(),
  uses: z.array(useSchema.extend({ purpose: z.string().nullable() })),
  useCount: z.number(),
  nextCursor: z.string().nullable()
})

export type ResourceSummary = z.infer<typeof summarySchema>
export type ResourceSummaries = z.infer<typeof summariesSchema>
export type ResourceDetail = z.infer<typeof detailSchema>

/**
 * `absent` means this host shares no resources of the project with this phone, for whatever reason.
 * `moved` means the page is no longer valid, and `failed` that nobody could tell.
 */
export type ResourcesAnswer<V> =
  | { state: 'read'; value: V }
  | { state: 'absent' | 'gone' | 'moved' | 'failed' }

export type ResourcesHost = { client: RpcClient; workspace: string }

const readProvider = rpcResultOrThrow({
  name: 'project-resources:plugins.readProvider',
  method: 'plugins.readProvider',
  read: rpcResultVariant(
    'project-resources',
    z.discriminatedUnion('available', [
      z.object({ available: z.literal(false) }),
      z.object({
        available: z.literal(true),
        result: z.discriminatedUnion('ok', [
          z.object({ ok: z.literal(true), value: z.unknown() }),
          z.object({ ok: z.literal(false), code: z.string() })
        ])
      })
    ])
  )
})

/** An older host has no such read, or doesn't take a workspace. */
const NOT_SHARED = new Set(['scope_denied', 'invalid_argument'])

async function read<V>(
  { client, workspace }: ResourcesHost,
  name: string,
  input: Record<string, string>,
  schema: z.ZodType<V>
): Promise<ResourcesAnswer<V>> {
  try {
    const response = await readProvider.request(
      client,
      { pluginKey: 'quirky.project-resources', name, version: 1, workspace, input },
      { failWhenDisconnected: true }
    )
    if (!response.ok) {
      const { code, message } = response.error
      const absent = NOT_SHARED.has(code) || isMobileMethodUnavailableError(code, message)
      return { state: absent ? 'absent' : 'failed' }
    }
    const answer = readProvider.interpret(response)
    if (!answer.available) {
      return { state: 'absent' }
    }
    if (!answer.result.ok) {
      const { code } = answer.result
      return {
        state: code === 'not_found' ? 'gone' : code === 'invalid_cursor' ? 'moved' : 'failed'
      }
    }
    const value = schema.safeParse(answer.result.value)
    return value.success ? { state: 'read', value: value.data } : { state: 'absent' }
  } catch (error) {
    return { state: error instanceof RpcIncompatibleReplyError ? 'absent' : 'failed' }
  }
}

const pageAt = (cursor: string | null): Record<string, string> => (cursor ? { cursor } : {})

export const readSummaries = (host: ResourcesHost, query: string, cursor: string | null) =>
  read(host, 'resources.summaries', { query, ...pageAt(cursor) }, summariesSchema)

export const readDetail = (host: ResourcesHost, id: string, cursor: string | null) =>
  read(host, 'resources.detail', { id, ...pageAt(cursor) }, detailSchema)
