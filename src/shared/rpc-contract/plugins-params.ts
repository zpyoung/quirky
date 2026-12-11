import { z } from 'zod'
import { isQualifiedPluginKey } from '../plugins/plugin-manifest'
import { isPluginManifestId } from '../plugins/plugin-id-format'
import { panelSessionTokenSchema } from '../plugins/plugin-panel-bridge'
import { mobilePluginActions } from '../plugins/mobile-plugin-panel-wire'

export const MobilePluginPanelClose = z.strictObject({ handle: z.uuid() })
export const MobilePluginPanelRead = MobilePluginPanelClose.extend({
  offset: z.number().int().nonnegative()
})
export const MobilePluginPanelOpen = MobilePluginPanelClose.extend({
  pluginKey: z.string().max(180).refine(isQualifiedPluginKey),
  panelId: z.string().max(64).refine(isPluginManifestId)
})
export const MobilePluginPanelAction = MobilePluginPanelClose.extend({
  sessionToken: panelSessionTokenSchema,
  action: z.enum(mobilePluginActions),
  params: z.unknown().optional()
})

export const PluginSetEnabledParams = z.object({
  pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
  enabled: z.boolean()
})

export const PluginReadPanelEntryParams = z.object({
  pluginKey: z.string().min(1),
  panelId: z.string().min(1)
})

export const PluginInvokeCommandParams = z.object({
  pluginKey: z.string().min(1),
  commandId: z.string().min(1),
  args: z.unknown().optional()
})

export const PluginsPanelActionParams = z.unknown()

export const PluginPanelPushSubscribeParams = z.object({ pluginKey: z.string().min(1) })

export const PluginRestartServiceParams = z.object({
  pluginKey: z.string().min(1),
  serviceId: z.string().min(1)
})

export const PluginSetSecretParams = z.object({
  pluginKey: z.string().min(1),
  name: z.string().min(1),
  value: z.string()
})
