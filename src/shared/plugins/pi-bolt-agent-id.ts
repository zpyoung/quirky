import type { GlobalSettings } from '../global-settings-types'
import { pluginAgentId } from './plugin-agent-id'

/** The agent of Quirky's own Pi-Bolt plugin. */
export const PI_BOLT_AGENT_ID = pluginAgentId('quirky.pi-bolt', 'pi-bolt')

/** What people call it in commands and messages. */
export const PI_BOLT_NAME = 'pi-bolt'

/** The registered id for either spelling; stock Pi and other plugins' agents are not Pi-Bolt. */
export function canonicalPiBoltAgentId(value: unknown): typeof PI_BOLT_AGENT_ID | undefined {
  return value === PI_BOLT_NAME || value === PI_BOLT_AGENT_ID ? PI_BOLT_AGENT_ID : undefined
}

type LaunchPreference = Pick<GlobalSettings, 'defaultAgentOpensChat' | 'newChatEngine'>

export function piBoltIsDefault(settings: LaunchPreference | null | undefined): boolean {
  return (
    settings?.defaultAgentOpensChat === true && settings.newChatEngine?.agent === PI_BOLT_AGENT_ID
  )
}

/** Off with either Pi-Bolt's own Chat engines switch or the chat master switch, never `disabledTuiAgents`. */
export function piBoltSwitchedOff(
  settings: Pick<GlobalSettings, 'chatPluginEnabled' | 'nativeChatProviders'> | null | undefined
): boolean {
  return (
    settings?.chatPluginEnabled === false ||
    settings?.nativeChatProviders?.[PI_BOLT_AGENT_ID] === false
  )
}

export function piBoltDefaultSettings(
  settings: LaunchPreference | null | undefined
): LaunchPreference {
  return {
    defaultAgentOpensChat: true,
    newChatEngine:
      settings?.newChatEngine?.agent === PI_BOLT_AGENT_ID
        ? settings.newChatEngine
        : { agent: PI_BOLT_AGENT_ID }
  }
}
