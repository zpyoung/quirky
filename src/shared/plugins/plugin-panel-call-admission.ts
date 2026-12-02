import {
  createPanelMessageBudget,
  structuredCloneMessageBytes,
  type PanelMessageBudget
} from './plugin-panel-message-budget'
import {
  PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES,
  PANEL_OWN_PLUGIN_RATE_LIMIT,
  type PluginPanelActionOutcome
} from './plugin-panel-bridge'
import { getPluginPanelActionLane } from './plugin-host-api'

export type PluginPanelCallRefusal = 'oversized' | { code: 'rate_limited'; retryAfterMs: number }

export type PluginPanelCallAdmission = {
  admit(pluginKey: string, message: unknown): PluginPanelCallRefusal | null
  clear(pluginKey?: string): void
}

export function admitPluginPanelCall(
  admission: PluginPanelCallAdmission,
  pluginKey: string,
  message: unknown
): PluginPanelActionOutcome | null {
  const refusal = admission.admit(pluginKey, message)
  if (refusal === 'oversized') {
    return { ok: false, code: 'invalid_request', error: 'panel message exceeds the size limit' }
  }
  if (refusal) {
    return {
      ok: false,
      code: 'rate_limited',
      error: 'too many panel requests',
      retryAfterMs: refusal.retryAfterMs
    }
  }
  return null
}

type PluginPanelCallAdmissionOptions = {
  limits?: { maxBytes?: number; maxMessages?: number; perMs?: number }
  ownPluginLimits?: { maxBytes?: number; maxMessages?: number; perMs?: number }
  now?: () => number
}

type PanelAdmissionBudgets = { host: PanelMessageBudget; ownPlugin: PanelMessageBudget }

function readRawAction(message: unknown): string | null {
  try {
    if (typeof message !== 'object' || message === null || !('action' in message)) {
      return null
    }
    return typeof message.action === 'string' ? message.action : null
  } catch {
    return null
  }
}

/** Two budgets per qualified plugin identity (host and own-plugin lanes),
 *  shared by every panel session using this transport boundary. */
export function createPluginPanelCallAdmission(
  options: PluginPanelCallAdmissionOptions = {}
): PluginPanelCallAdmission {
  const budgets = new Map<string, PanelAdmissionBudgets>()
  const now = options.now ?? (() => Date.now())
  const budgetsFor = (pluginKey: string): PanelAdmissionBudgets => {
    let entry = budgets.get(pluginKey)
    if (!entry) {
      entry = {
        host: createPanelMessageBudget(options.limits),
        ownPlugin: createPanelMessageBudget({
          maxBytes: PANEL_OWN_PLUGIN_MESSAGE_MAX_BYTES,
          ...PANEL_OWN_PLUGIN_RATE_LIMIT,
          ...options.ownPluginLimits
        })
      }
      budgets.set(pluginKey, entry)
    }
    return entry
  }
  return {
    admit(pluginKey, message) {
      const lanes = budgetsFor(pluginKey)
      // lane comes from the raw action because admission runs before schema parsing
      const action = readRawAction(message)
      const budget =
        action !== null && getPluginPanelActionLane(action) === 'own-plugin'
          ? lanes.ownPlugin
          : lanes.host
      const at = now()
      const refusal = budget.admit(at, structuredCloneMessageBytes(message, budget.maxBytes))
      if (refusal === 'rate_limited') {
        return { code: 'rate_limited', retryAfterMs: budget.retryAfterMs?.(at) ?? 0 }
      }
      return refusal
    },
    clear(pluginKey) {
      if (pluginKey === undefined) {
        budgets.clear()
      } else {
        budgets.delete(pluginKey)
      }
    }
  }
}
