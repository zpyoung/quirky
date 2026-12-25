import { z } from 'zod'
import { isPluginPanelAction } from './plugin-host-api'
import {
  type PANEL_ACTION_RESULT_TYPE,
  panelSessionTokenSchema,
  panelRequestEnvelope,
  PANEL_PONG_TYPE,
  PANEL_ACTION_REQUEST_TYPE
} from './plugin-panel-session-wire'

/**
 * postMessage protocol between a sandboxed plugin panel iframe and the host
 * renderer, plus the action call shape relayed to main. The frame has an
 * opaque origin (sandbox="allow-scripts"), so neither side can use origins
 * for trust: the host verifies the sending window's identity and re-validates
 * every payload here; main re-checks capabilities before executing.
 *
 * Param/result schemas come from the host API v0 spec table — the panel
 * bridge is a transport, not a second contract.
 */

export {
  PANEL_PONG_TYPE,
  PANEL_ACTION_REQUEST_TYPE,
  PANEL_ACTION_RESULT_TYPE,
  PANEL_PING_TYPE,
  PANEL_PUSH_TYPE,
  PANEL_OPEN_LINK_TYPE,
  PLUGIN_PANEL_FRAME_NAME_PREFIX,
  PANEL_MESSAGE_MAX_BYTES,
  PANEL_MESSAGE_RATE_LIMIT,
  PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES,
  PANEL_OWN_PLUGIN_RATE_LIMIT,
  PANEL_CONTROL_MESSAGE_MAX_BYTES,
  PANEL_WATCHDOG_PONG_TIMEOUT_MS,
  readPanelPongId
} from './plugin-panel-session-wire'

/** Watchdog cadence: a panel that misses a pong deadline is demoted to an
 *  errored badge. Busy-loop detection is valid only while the runtime frame-
 *  process gate confirms the sandbox stays outside the host renderer. */
export const PANEL_WATCHDOG_PING_INTERVAL_MS = 10_000

/** Publish topic the host sends a panel frame when its tab is shown again after being hidden,
 *  so the panel can catch up on what changed. Older hosts never send it. */
export const PANEL_SHOWN_TOPIC = 'quirky.shown'

/** Sent when the tab is hidden, so the panel can stop work that only matters while it is seen. */
export const PANEL_HIDDEN_TOPIC = 'quirky.hidden'

export const panelActionRequestSchema = panelRequestEnvelope.extend({
  action: panelRequestEnvelope.shape.action.refine(
    isPluginPanelAction,
    'not a panel-callable action'
  )
})
export type PluginPanelActionRequest = z.infer<typeof panelActionRequestSchema>

export const panelPongSchema = z.object({
  type: z.literal(PANEL_PONG_TYPE),
  pingId: z.number().int().nonnegative()
})

export type PluginPanelActionErrorCode =
  | 'invalid_request'
  | 'unknown_method'
  | 'capability_denied'
  | 'consent_required'
  | 'panel_forbidden'
  | 'invalid_params'
  | 'rate_limited'
  | 'unavailable'
  | 'action_failed'
  | 'service_unavailable'
  | 'service_timeout'
  | 'payload_too_large'
  | 'url_not_allowed'

/** Result message posted back into the panel iframe. */
export type PluginPanelActionResultMessage = {
  type: typeof PANEL_ACTION_RESULT_TYPE
  requestId: string
  ok: boolean
  value?: unknown
  errorCode?: PluginPanelActionErrorCode
  error?: string
  retryAfterMs?: number
}

/** Outcome of executing a panel action in main (wire shape of
 *  `plugins:panelAction` / `plugins.panelAction`). */
export type PluginPanelActionOutcome =
  | { ok: true; value: unknown }
  | { ok: false; code: PluginPanelActionErrorCode; error: string; retryAfterMs?: number }

/** Call shape relayed by a trusted panel host. The opaque session is issued
 *  while loading one approved panel, so the caller never supplies identity. */
export const panelActionCallSchema = z
  .object({
    sessionToken: panelSessionTokenSchema,
    action: z.string().min(1),
    params: z.unknown().optional()
  })
  .strict()

export type PluginPanelActionCall = z.infer<typeof panelActionCallSchema>

export type PluginPanelEntry = {
  generation?: string
  viewScope?: string
  html: string
  sessionToken: string
}

export type PanelActionRequestParseResult =
  | { ok: true; request: PluginPanelActionRequest }
  | { ok: false; requestId: string | null; error: string }

/** Validates a raw `message` event payload from the panel iframe. On failure
 *  still surfaces a best-effort requestId so the host can answer with an
 *  error instead of silently dropping the request. */
export function parsePanelActionRequest(data: unknown): PanelActionRequestParseResult {
  const parsed = panelActionRequestSchema.safeParse(data)
  if (parsed.success) {
    return { ok: true, request: parsed.data }
  }
  let requestId: string | null = null
  if (typeof data === 'object' && data !== null && 'requestId' in data) {
    const raw = (data as { requestId?: unknown }).requestId
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= 128) {
      requestId = raw
    }
  }
  const issue = parsed.error.issues[0]
  const path = issue?.path.join('.') || '(root)'
  return {
    ok: false,
    requestId,
    error: `${path}: ${issue?.message ?? 'invalid panel action request'}`
  }
}

/** True when `data` even looks like a bridge request (right `type`). Used to
 *  ignore unrelated window messages without replying to them. */
export function looksLikePanelActionRequest(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { type?: unknown }).type === PANEL_ACTION_REQUEST_TYPE
  )
}
