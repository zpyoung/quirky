import { z } from 'zod'
import { projectScope } from './project-catalog'

export const PLUGIN_SEARCH_QUERY_MAX = 200
const PLUGIN_SEARCH_PAGE_MAX = 50

/** Plugins can accept more fields. The host only reads the ones that limit what is searched. */
export const pluginSearchRequestSchema = z.object({
  query: z.string().trim().min(1).max(PLUGIN_SEARCH_QUERY_MAX),
  /** Absent means every project the caller can use. */
  projectKeys: z.array(projectScope).max(256).optional(),
  limit: z.number().int().min(1).max(PLUGIN_SEARCH_PAGE_MAX).optional(),
  cursor: z.string().min(1).max(500).optional()
})

const useSchema = z.object({
  route: z.string().min(1).max(256),
  /** What uses it, such as `collection`. Later plugins add their own kinds. */
  kind: z.string().min(1).max(64),
  name: z.string().min(1).max(1024),
  /** A person put it there, or an agent was only seen using it. */
  basis: z.enum(['curated', 'observed'])
})

const itemSchema = z.object({
  /** Sent back to the panel, which checks access again before it shows anything. */
  route: z.string().min(1).max(256),
  projectKey: projectScope,
  project: z.string().max(1024),
  title: z.string().min(1).max(4096),
  matches: z
    .array(
      z.object({
        field: z.enum(['name', 'address', 'text', 'note', 'use']),
        excerpt: z.string().max(1024),
        use: z.string().max(1024).nullable()
      })
    )
    .max(10),
  uses: z.array(useSchema).max(10),
  useCount: z.number().int().nonnegative()
})
export type PluginSearchItem = z.infer<typeof itemSchema>

export const pluginSearchReplySchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    value: z.object({
      items: z.array(itemSchema).max(PLUGIN_SEARCH_PAGE_MAX),
      total: z.number().int().nonnegative(),
      nextCursor: z.string().max(500).nullable()
    })
  }),
  z.object({ ok: z.literal(false), code: z.string().max(64) })
])
