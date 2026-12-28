import {
  PANEL_CLOSE_TYPE,
  panelRequestEnvelope
} from '../../../../shared/plugins/plugin-panel-session-wire'
import {
  PANEL_ACTION_RESULT_TYPE,
  PANEL_CONTROL_MESSAGE_MAX_BYTES,
  PANEL_OPEN_LINK_TYPE,
  PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES,
  PANEL_OWN_PLUGIN_RATE_LIMIT,
  PANEL_PUSH_TYPE,
  looksLikePanelActionRequest,
  parsePanelActionRequest,
  readPanelPongId,
  type PluginPanelActionOutcome,
  type PluginPanelActionResultMessage
} from '../../../../shared/plugins/plugin-panel-bridge'
import { getPluginPanelActionLane } from '../../../../shared/plugins/plugin-host-api'
import type {
  PluginPanelPush,
  PluginPanelPushMessage
} from '../../../../shared/plugins/plugin-panel-push'
import {
  createPanelControlMessageBudget,
  createPanelMessageBudget,
  structuredCloneMessageBytes,
  type PanelMessageBudget
} from '../../../../shared/plugins/plugin-panel-message-budget'
import { z } from 'zod'
import { translate } from '@/i18n/i18n'

/**
 * Host side of the plugin panel postMessage bridge. Framework-free so
 * message validation, budgets, and relay behavior are directly
 * unit-testable; PluginPanel wires the returned listener to `window` while
 * the panel iframe is mounted.
 *
 * Main issues an opaque session while loading the mounted panel. The guest
 * never sees or supplies plugin identity, and main binds the session again.
 */

export type PanelActionCall = {
  sessionToken: string
  action: string
  params?: unknown
}

export type PanelCaptures = {
  /** Where records go, or null when nothing can review them now. */
  destination: () => { title: string } | null
  /** Rejects unless the user has just acted. */
  offer: (offer: unknown) => Promise<void>
}

/** Opens one session in this window, from the panel, on the user's click. Answers whether it opened. */
export type PanelAgentSessions = {
  open: (target: unknown) => Promise<boolean>
}

export type PanelBridgeHostOptions = {
  sessionToken: string
  /** The mounted panel iframe's contentWindow, or null when unmounted. */
  getPanelWindow: () => Window | null
  callPanelAction: (call: PanelActionCall) => Promise<PluginPanelActionOutcome>
  /** False once the requesting panel document/session has been replaced. */
  isActive?: () => boolean
  onPong?: (pingId: number) => void
  /** Set only by a surface the panel is allowed to dismiss, such as its own dialog. */
  onClose?: () => void
  /** Set only where this window can review one of the panel's own records. */
  captures?: PanelCaptures
  /** Set only where this window can open one of the panel's plugin's granted-project sessions. */
  agentSessions?: PanelAgentSessions
  /** Host-lane budget. Injectable for tests; defaults to the shared per-plugin budget. */
  budget?: PanelMessageBudget
  /** Own-plugin-lane budget: larger and faster, for calls into the plugin's own commands and services. */
  ownPluginBudget?: PanelMessageBudget
  /** Opens a link the panel asked for; defaults to the preload bridge. */
  openLink?: (sessionToken: string, href: string) => Promise<unknown>
  /** Reserved liveness budget; defaults to the shared control-frame budget. */
  controlBudget?: PanelMessageBudget
  now?: () => number
}

/** Relays a bridge call through the preload API, degrading to a bridge-level
 *  error when the preload predates the plugins.panelAction surface. */
export function callPanelActionViaPreload(
  call: PanelActionCall
): Promise<PluginPanelActionOutcome> {
  const panelAction = window.api?.plugins?.panelAction
  if (!panelAction) {
    return Promise.resolve({
      ok: false,
      code: 'unavailable',
      error: translate(
        'auto.components.rightSidebar.pluginPanelBridgeHost.actionsUnavailable',
        'Plugin actions are not available in this client.'
      )
    })
  }
  return panelAction(call)
}

/** Relays a panel link request through the preload API; a preload without it drops the link. */
function openLinkViaPreload(sessionToken: string, href: string): Promise<unknown> {
  const openLink = window.api?.plugins?.openLink
  return openLink ? openLink(sessionToken, href) : Promise.resolve(null)
}

const panelOpenLinkSchema = z.object({
  type: z.literal(PANEL_OPEN_LINK_TYPE),
  href: z.string().min(1).max(4096)
})

const OPENABLE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'file:'])

function readPanelOpenLinkHref(data: unknown): string | null {
  const parsed = panelOpenLinkSchema.safeParse(data)
  if (!parsed.success) {
    return null
  }
  try {
    return OPENABLE_LINK_PROTOCOLS.has(new URL(parsed.data.href).protocol) ? parsed.data.href : null
  } catch {
    return null
  }
}

function readRawPanelAction(data: unknown): string | null {
  return typeof data === 'object' &&
    data !== null &&
    'action' in data &&
    typeof data.action === 'string'
    ? data.action
    : null
}

export type PanelPushSenderOptions = {
  getPanelWindow: () => Window | null
  isActive?: () => boolean
  /** Injectable for tests; defaults to requestAnimationFrame. */
  scheduleFrame?: (callback: () => void) => number
  cancelFrame?: (handle: number) => void
}

export type PanelPushSender = {
  push: (push: PluginPanelPush) => void
  dispose: () => void
}

/**
 * Batches host-to-panel pushes into one message per animation frame, so a chatty service cannot
 * flood the frame's event loop. Delivery targets whichever frame is mounted when the batch
 * flushes; a push queued for a frame that has since been replaced is never replayed into the new one.
 */
export function createPanelPushSender(options: PanelPushSenderOptions): PanelPushSender {
  const scheduleFrame = options.scheduleFrame ?? ((callback) => requestAnimationFrame(callback))
  const cancelFrame = options.cancelFrame ?? ((handle) => cancelAnimationFrame(handle))
  let queued: PluginPanelPush[] = []
  let frameHandle: number | null = null
  let queuedWindow: Window | null = null
  const flush = (): void => {
    frameHandle = null
    const pushes = queued
    const targetWindow = queuedWindow
    queued = []
    queuedWindow = null
    if (
      pushes.length === 0 ||
      options.isActive?.() === false ||
      !targetWindow ||
      options.getPanelWindow() !== targetWindow
    ) {
      return
    }
    const message: PluginPanelPushMessage = { type: PANEL_PUSH_TYPE, pushes }
    // Why: targetOrigin must be '*' for the same opaque-origin reason as respond().
    targetWindow.postMessage(message, '*')
  }
  return {
    push(push) {
      const panelWindow = options.getPanelWindow()
      if (!panelWindow || options.isActive?.() === false) {
        return
      }
      if (queuedWindow && queuedWindow !== panelWindow) {
        queued = []
      }
      queuedWindow = panelWindow
      queued.push(push)
      frameHandle ??= scheduleFrame(flush)
    },
    dispose() {
      if (frameHandle !== null) {
        cancelFrame(frameHandle)
        frameHandle = null
      }
      queued = []
      queuedWindow = null
    }
  }
}

export function createPanelBridgeMessageHandler(
  options: PanelBridgeHostOptions
): (event: MessageEvent) => void {
  const budget = options.budget ?? createPanelMessageBudget()
  const ownPluginBudget =
    options.ownPluginBudget ??
    createPanelMessageBudget({
      maxBytes: PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES,
      ...PANEL_OWN_PLUGIN_RATE_LIMIT
    })
  const openLink = options.openLink ?? openLinkViaPreload
  const controlBudget = options.controlBudget ?? createPanelControlMessageBudget()
  const now = options.now ?? (() => Date.now())
  return (event: MessageEvent): void => {
    const panelWindow = options.getPanelWindow()
    // Why: the sandboxed srcdoc frame has an opaque origin ("null"), so the
    // sending window's identity — not event.origin — is the only trustworthy
    // check that this message came from our panel and not another frame.
    if (!panelWindow || event.source !== panelWindow) {
      return
    }
    const requestingWindow = panelWindow
    const respond = (message: PluginPanelActionResultMessage): void => {
      if (options.isActive?.() === false || options.getPanelWindow() !== requestingWindow) {
        return
      }
      // Why: targetOrigin must be '*' — an opaque origin never matches a
      // concrete origin, so anything stricter would silently drop the reply.
      requestingWindow.postMessage(message, '*')
    }
    // A valid pong is the one frame the host must never lose: it takes a
    // reserved lane so a panel saturating its data budget can still prove it
    // is alive. Only schema-valid pongs qualify, so near-miss pong-shaped junk
    // cannot drain the lane the real reply needs — it falls through to the
    // data budget below like any other malformed frame.
    const pongId = readPanelPongId(event.data)
    if (pongId !== null) {
      const timestamp = now()
      // One walk, capped at the smaller lane bound, serves both budgets: a
      // pong above that cap is refused here anyway.
      const pongBytes = structuredCloneMessageBytes(
        event.data,
        controlBudget.maxBytes ?? PANEL_CONTROL_MESSAGE_MAX_BYTES
      )
      // Charged to both: the data budget still meters this traffic, while a
      // refusal there cannot by itself silence liveness.
      budget.admit(timestamp, pongBytes)
      if (!controlBudget.admit(timestamp, pongBytes)) {
        options.onPong?.(pongId)
      }
      return
    }
    // Budgets run before parsing: a flood of malformed junk must not buy
    // free schema-validation CPU either.
    const rawAction = readRawPanelAction(event.data)
    const laneBudget =
      rawAction !== null && getPluginPanelActionLane(rawAction) === 'own-plugin'
        ? ownPluginBudget
        : budget
    const admittedAt = now()
    const refusal = laneBudget.admit(
      admittedAt,
      structuredCloneMessageBytes(event.data, laneBudget.maxBytes)
    )
    if (refusal) {
      const requestId =
        typeof event.data === 'object' && event.data !== null
          ? (event.data as { requestId?: unknown }).requestId
          : undefined
      if (typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 128) {
        respond({
          type: PANEL_ACTION_RESULT_TYPE,
          requestId,
          ok: false,
          errorCode: refusal === 'oversized' ? 'invalid_request' : 'rate_limited',
          error:
            refusal === 'oversized'
              ? translate(
                  'auto.components.rightSidebar.pluginPanelBridgeHost.messageTooLarge',
                  'Message exceeds the size limit.'
                )
              : translate(
                  'auto.components.rightSidebar.pluginPanelBridgeHost.tooManyRequests',
                  'Too many requests.'
                ),
          ...(refusal === 'oversized' || laneBudget.retryAfterMs === undefined
            ? {}
            : { retryAfterMs: laneBudget.retryAfterMs(admittedAt) })
        })
      }
      return
    }
    if (
      typeof event.data === 'object' &&
      event.data !== null &&
      'type' in event.data &&
      event.data.type === PANEL_CLOSE_TYPE
    ) {
      if (options.isActive?.() !== false) {
        options.onClose?.()
      }
      return
    }
    const linkHref = readPanelOpenLinkHref(event.data)
    if (linkHref !== null) {
      openLink(options.sessionToken, linkHref).catch(() => {})
      return
    }
    const { captures } = options
    if (captures && (rawAction === 'captures.available' || rawAction === 'captures.offer')) {
      const request = panelRequestEnvelope.safeParse(event.data)
      if (request.success) {
        const { requestId, action, params } = request.data
        Promise.resolve(
          action === 'captures.offer' ? captures.offer(params) : captures.destination()
        ).then(
          (value) =>
            respond({ type: PANEL_ACTION_RESULT_TYPE, requestId, ok: true, value: value ?? null }),
          () =>
            respond({
              type: PANEL_ACTION_RESULT_TYPE,
              requestId,
              ok: false,
              errorCode: 'action_failed',
              error: 'capture_refused'
            })
        )
      }
      return
    }
    const { agentSessions } = options
    if (agentSessions && rawAction === 'agentSessions.open') {
      const request = panelRequestEnvelope.safeParse(event.data)
      if (request.success) {
        const { requestId, params } = request.data
        Promise.resolve(agentSessions.open(params)).then(
          (value) =>
            respond({ type: PANEL_ACTION_RESULT_TYPE, requestId, ok: true, value: value === true }),
          () =>
            respond({
              type: PANEL_ACTION_RESULT_TYPE,
              requestId,
              ok: false,
              errorCode: 'action_failed',
              error: 'agent_session_refused'
            })
        )
      }
      return
    }
    if (!looksLikePanelActionRequest(event.data)) {
      return
    }
    const parsed = parsePanelActionRequest(event.data)
    if (!parsed.ok) {
      if (parsed.requestId) {
        respond({
          type: PANEL_ACTION_RESULT_TYPE,
          requestId: parsed.requestId,
          ok: false,
          errorCode: 'invalid_request',
          error: parsed.error
        })
      }
      return
    }
    const { requestId, action, params } = parsed.request
    options
      .callPanelAction({ sessionToken: options.sessionToken, action, params })
      .then((outcome) => {
        respond(
          outcome.ok
            ? { type: PANEL_ACTION_RESULT_TYPE, requestId, ok: true, value: outcome.value }
            : {
                type: PANEL_ACTION_RESULT_TYPE,
                requestId,
                ok: false,
                errorCode: outcome.code,
                error: outcome.error,
                ...(outcome.retryAfterMs === undefined
                  ? {}
                  : { retryAfterMs: outcome.retryAfterMs })
              }
        )
      })
      .catch((error: unknown) => {
        respond({
          type: PANEL_ACTION_RESULT_TYPE,
          requestId,
          ok: false,
          errorCode: 'action_failed',
          error: error instanceof Error ? error.message : String(error)
        })
      })
  }
}
