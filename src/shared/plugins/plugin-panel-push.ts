import { z } from 'zod'
import type { PANEL_PUSH_TYPE } from './plugin-panel-bridge'

export const PLUGIN_SERVICE_STATES = [
  'starting',
  'running',
  'restarting',
  'failed',
  'stopped'
] as const

/** One host-to-panel notification, tagged by the plugin it belongs to. */
export const pluginPanelPushSchema = z.discriminatedUnion('kind', [
  z.object({
    pluginKey: z.string().min(1),
    kind: z.literal('service-event'),
    serviceId: z.string().min(1),
    event: z.string(),
    data: z.string(),
    id: z.string().optional()
  }),
  z.object({
    pluginKey: z.string().min(1),
    kind: z.literal('service-status'),
    serviceId: z.string().min(1),
    state: z.enum(PLUGIN_SERVICE_STATES),
    detail: z.string().optional()
  }),
  z.object({
    pluginKey: z.string().min(1),
    kind: z.literal('publish'),
    topic: z.string().min(1),
    data: z.unknown()
  })
])

export type PluginPanelPush = z.infer<typeof pluginPanelPushSchema>

/** Message the renderer posts into a panel iframe, coalesced per frame. */
export type PluginPanelPushMessage = {
  type: typeof PANEL_PUSH_TYPE
  pushes: PluginPanelPush[]
}
