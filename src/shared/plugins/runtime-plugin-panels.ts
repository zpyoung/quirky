import { z } from 'zod'
import { isPluginManifestId } from './plugin-id-format'
import { isQualifiedPluginKey, pluginPanelTabKey } from './plugin-tab-key'
import { panelSessionTokenSchema } from './plugin-panel-session-wire'
import { pluginPanelPushSchema } from './plugin-panel-push'
import { PLUGIN_PANEL_CSP } from './plugin-panel-shell'

export const runtimePluginPanelEntrySchema = z.object({
  /** Hosts from before panels could be sent somewhere leave this out. */
  generation: z.string().optional(),
  html: z.string().max(11 * 1024 * 1024),
  viewScope: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  sessionToken: panelSessionTokenSchema,
  /** Older hosts leave this out, so their panels open no links here. */
  opensLinks: z.literal(true).optional()
})

export const runtimePluginPanelFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('changed') }),
  z.object({ type: z.literal('push'), push: pluginPanelPushSchema })
])

const pluginSummary = z.object({
  pluginKey: z.string().refine(isQualifiedPluginKey),
  name: z.string(),
  status: z.string(),
  panels: z.array(
    z.object({
      id: z.string().refine(isPluginManifestId),
      title: z.string(),
      location: z.string().optional()
    })
  )
})

export type RuntimePluginPanel = {
  pluginKey: string
  pluginName: string
  id: string
  title: string
  tabKey: `plugin:${string}`
}

export function readRuntimeMainPluginPanels(result: unknown): RuntimePluginPanel[] {
  return z
    .array(z.unknown())
    .parse(result)
    .flatMap((entry) => {
      const parsed = pluginSummary.safeParse(entry)
      if (!parsed.success) {
        return []
      }
      const plugin = parsed.data
      if (
        plugin.status !== 'idle' &&
        plugin.status !== 'running' &&
        plugin.status !== 'restarting'
      ) {
        return []
      }
      return plugin.panels.flatMap((panel) =>
        panel.location === 'main'
          ? [
              {
                pluginKey: plugin.pluginKey,
                pluginName: plugin.name,
                id: panel.id,
                title: panel.title,
                tabKey: pluginPanelTabKey(plugin.pluginKey, panel.id)
              }
            ]
          : []
      )
    })
}

/** Intersect the sender's shell with the receiving client's own policy before HTML can run. */
export function containRuntimePluginPanelHtml(html: string): string {
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${PLUGIN_PANEL_CSP}">${html}`
}
