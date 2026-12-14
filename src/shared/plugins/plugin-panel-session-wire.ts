import { z } from 'zod'

export const panelSessionTokenSchema = z.string().min(32).max(128)
export const mobilePluginActions = ['service.fetch', 'commands.invoke'] as const

export const PANEL_ACTION_REQUEST_TYPE = 'quirky-panel-action'
export const PANEL_ACTION_RESULT_TYPE = 'quirky-panel-action-result'
export const PANEL_PING_TYPE = 'quirky-panel-ping'
export const PANEL_PONG_TYPE = 'quirky-panel-pong'
export const PANEL_PUSH_TYPE = 'quirky-panel-push'
export const PANEL_OPEN_LINK_TYPE = 'quirky-panel-open-link'

export const panelRequestEnvelope = z.object({
  type: z.literal(PANEL_ACTION_REQUEST_TYPE),
  /** Plugin-chosen correlation id echoed back on the result message. */
  requestId: z.string().min(1).max(128),
  action: z.string().min(1),
  params: z.unknown().optional()
})
