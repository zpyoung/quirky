import { z } from 'zod'

export const panelSessionTokenSchema = z.string().min(32).max(128)
export const mobilePluginActions = ['service.fetch', 'commands.invoke'] as const

export const PANEL_ACTION_REQUEST_TYPE = 'quirky-panel-action'
export const PANEL_ACTION_RESULT_TYPE = 'quirky-panel-action-result'
export const PANEL_PING_TYPE = 'quirky-panel-ping'
export const PANEL_PONG_TYPE = 'quirky-panel-pong'
export const PANEL_PUSH_TYPE = 'quirky-panel-push'
export const PANEL_OPEN_LINK_TYPE = 'quirky-panel-open-link'
export const PANEL_CLOSE_TYPE = 'quirky-panel-close'
export const PLUGIN_PANEL_FRAME_NAME_PREFIX = 'quirky-plugin-panel:'

/** Publish topic the host sends a panel frame when its tab is shown again after being hidden,
 *  so the panel can catch up on what changed. Older hosts never send it. */
export const PANEL_SHOWN_TOPIC = 'quirky.shown'

/** Sent when the tab is hidden, so the panel can stop work that only matters while it is seen. */
export const PANEL_HIDDEN_TOPIC = 'quirky.hidden'

/** Per-plugin bridge budgets, enforced host-side. */
export const PANEL_MESSAGE_MAX_BYTES = 64 * 1024
export const PANEL_MESSAGE_RATE_LIMIT = { maxMessages: 30, perMs: 10_000 }
export const PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES = 1048576
export const PANEL_OWN_PLUGIN_RATE_LIMIT = { maxMessages: 120, perMs: 10_000 }
export const PANEL_CONTROL_MESSAGE_MAX_BYTES = 1024
export const PANEL_WATCHDOG_PONG_TIMEOUT_MS = 5_000

/** Match panelPongSchema without allocating a rejected Zod parse for every data message. */
export function readPanelPongId(data: unknown): number | null {
  if (
    typeof data !== 'object' ||
    !data ||
    !('type' in data) ||
    data.type !== PANEL_PONG_TYPE ||
    !('pingId' in data) ||
    typeof data.pingId !== 'number'
  ) {
    return null
  }
  return Number.isSafeInteger(data.pingId) && data.pingId >= 0 ? data.pingId : null
}

export const panelRequestEnvelope = z.object({
  type: z.literal(PANEL_ACTION_REQUEST_TYPE),
  /** Plugin-chosen correlation id echoed back on the result message. */
  requestId: z.string().min(1).max(128),
  action: z.string().min(1),
  params: z.unknown().optional()
})
