import { z } from 'zod'
import { pluginPanelTabKey, isQualifiedPluginKey } from './plugin-tab-key'
import { projectScope } from './project-catalog'

export const PLUGIN_SEARCH_QUERY_MAX = 200
export const PLUGIN_SEARCH_PROJECTS_MAX = 256
export const PLUGIN_SEARCH_PAGE_MAX = 50

/** Plugins can accept more fields. The host only reads the ones that limit what is searched. */
export const pluginSearchRequestSchema = z.object({
  query: z.string().trim().min(1).max(PLUGIN_SEARCH_QUERY_MAX),
  /** Absent means every project the caller can use. */
  projectKeys: z.array(projectScope).max(PLUGIN_SEARCH_PROJECTS_MAX).optional(),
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

const listedPlugin = z.object({
  pluginKey: z.string().refine(isQualifiedPluginKey),
  name: z.string(),
  status: z.enum(['idle', 'running', 'restarting']),
  generation: z.string().min(1),
  needsReconsent: z.literal(false).optional(),
  slots: z.array(z.unknown()),
  panels: z.array(z.object({ id: z.string(), title: z.string(), location: z.string().optional() }))
})
const listedSlot = z.object({ id: z.string(), panel: z.string() })
const listedSearch = listedSlot.extend({
  search: z.object({ command: z.string() })
})

/** A slot whose plugin answers searches, and the panel that opens what it finds. */
export type PluginSearchSource = {
  pluginKey: string
  pluginName: string
  generation: string
  slotId: string
  command: string
  panelId: string
  panelTitle: string
  tabKey: `plugin:${string}`
}

/** What it takes to send a panel somewhere. */
export type PluginPanelSource = Omit<PluginSearchSource, 'command'>

/** Finds one slot and the panel it opens in any host's `plugins.list`. */
export function readPluginPanelSource(
  plugins: readonly unknown[],
  wanted: { pluginKey: string; panelId: string; slotId: string }
): PluginPanelSource | null {
  const found = plugins
    .map((entry) => listedPlugin.safeParse(entry).data)
    .find((plugin) => plugin?.pluginKey === wanted.pluginKey)
  const slot = found?.slots
    .map((item) => listedSlot.safeParse(item).data)
    .find((one) => one?.id === wanted.slotId && one.panel === wanted.panelId)
  const panel = found?.panels.find(
    ({ id, location }) => id === wanted.panelId && location === 'main'
  )
  return found && slot && panel
    ? {
        ...wanted,
        pluginName: found.name,
        generation: found.generation,
        panelTitle: panel.title,
        tabKey: pluginPanelTabKey(found.pluginKey, panel.id)
      }
    : null
}

/** Reads any host's `plugins.list`. Older hosts list no slot that searches. */
export function readPluginSearchSources(plugins: readonly unknown[]): PluginSearchSource[] {
  return plugins.flatMap((entry) => {
    const plugin = listedPlugin.safeParse(entry).data
    return (plugin?.slots ?? []).flatMap((item) => {
      const slot = listedSearch.safeParse(item).data
      const panel = plugin?.panels.find(
        ({ id, location }) => id === slot?.panel && location === 'main'
      )
      return plugin && slot && panel
        ? [
            {
              pluginKey: plugin.pluginKey,
              pluginName: plugin.name,
              generation: plugin.generation,
              slotId: slot.id,
              command: slot.search.command,
              panelId: panel.id,
              panelTitle: panel.title,
              tabKey: pluginPanelTabKey(plugin.pluginKey, panel.id)
            }
          ]
        : []
    })
  })
}
