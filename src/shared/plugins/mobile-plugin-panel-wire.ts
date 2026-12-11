import { z } from 'zod'
import { panelSessionTokenSchema } from './plugin-panel-bridge'
import { isPluginManifestId } from './plugin-id-format'
import { isQualifiedPluginKey, pluginPanelTabKey } from './plugin-tab-key'
import { pluginPanelPushSchema } from './plugin-panel-push'
import type { RuntimePluginPanel } from './runtime-plugin-panels'

export const MOBILE_PLUGIN_PANELS_CAPABILITY = 'plugins.mobile-panels.v1' as const
export const MOBILE_PANEL_HTML_MAX_CHARS = 11 * 1024 * 1024
export const MOBILE_PANEL_CHUNK_CHARS = 64 * 1024
export const MOBILE_PANEL_BRIDGE_MAX_CHARS = 128 * 1024
export const MOBILE_PANEL_CATALOG_LIMIT = 200

const pluginKey = z.string().max(180).refine(isQualifiedPluginKey)
const panelId = z.string().max(64).refine(isPluginManifestId)
export const mobilePluginActions = ['service.fetch', 'commands.invoke'] as const

export const mobilePluginPanelChunkSchema = z.object({
  offset: z.number().int().nonnegative(),
  text: z.string().min(1).max(MOBILE_PANEL_CHUNK_CHARS)
})

export const mobilePanelCatalogSchema = z
  .array(
    z.object({
      pluginKey,
      pluginName: z.string().max(200),
      id: panelId,
      title: z.string().max(200)
    })
  )
  .max(MOBILE_PANEL_CATALOG_LIMIT)
  .transform((entries): RuntimePluginPanel[] =>
    entries.map((entry) => ({
      ...entry,
      tabKey: pluginPanelTabKey(entry.pluginKey, entry.id)
    }))
  )

export const mobilePluginPanelFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ready'),
    length: z.number().int().min(1).max(MOBILE_PANEL_HTML_MAX_CHARS),
    sessionToken: panelSessionTokenSchema
  }),
  z.object({ type: z.literal('closed') }),
  z.object({ type: z.literal('push'), push: pluginPanelPushSchema })
])
