/**
 * These choices decide which engines Chat's picker offers; they never change what an agent row opens.
 * Pi-Bolt only runs as a chat, so its choice also switches off its own row (`piBoltSwitchedOff`).
 * Settings displays unchosen non-built-ins from this computer's native installation inventory.
 */

import {
  isAgentSessionHandleProvider,
  type StructuredAgentId
} from './agent-session-provider-handle'
import type { GlobalSettings } from './global-settings-types'
import { isPluginAgentId } from './plugins/plugin-agent-id'
import { isTuiAgent } from './tui-agent-config'

export type NativeChatProviderChoices = Partial<Record<StructuredAgentId, boolean>>

export type NativeChatProviderSettings = Pick<GlobalSettings, 'nativeChatProviders'>

export function normalizeNativeChatProviderChoices(value: unknown): NativeChatProviderChoices {
  const choices: NativeChatProviderChoices = {}
  if (!value || typeof value !== 'object') {
    return choices
  }
  for (const [agent, on] of Object.entries(value)) {
    if ((isTuiAgent(agent) || isPluginAgentId(agent)) && typeof on === 'boolean') {
      choices[agent] = on
    }
  }
  return choices
}

/** The switch's displayed value, independent of launch feasibility. */
export function isNativeChatProviderDisplayedOn(
  settings: Partial<NativeChatProviderSettings> | null | undefined,
  agent: StructuredAgentId,
  installedHere: readonly string[] | null
): boolean {
  const choices: NativeChatProviderChoices = settings?.nativeChatProviders ?? {}
  // A plugin's agent was approved to be used, and no CLI detection speaks for it.
  return (
    choices[agent] ??
    (isAgentSessionHandleProvider(agent) ||
      isPluginAgentId(agent) ||
      installedHere?.includes(agent) === true)
  )
}

export function buildNativeChatProviderUpdate(
  settings: Partial<NativeChatProviderSettings> | null | undefined,
  agent: StructuredAgentId,
  on: boolean
): Pick<GlobalSettings, 'nativeChatProviders'> {
  return {
    nativeChatProviders: {
      ...normalizeNativeChatProviderChoices(settings?.nativeChatProviders),
      [agent]: on
    }
  }
}
