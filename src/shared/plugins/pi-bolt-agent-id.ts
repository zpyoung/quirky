import type { GlobalSettings } from '../global-settings-types'
import { pluginAgentId } from './plugin-agent-id'

/** The agent of Quirky's own Pi-Bolt plugin. */
export const PI_BOLT_AGENT_ID = pluginAgentId('quirky.pi-bolt', 'pi-bolt')

type LaunchPreference = Pick<GlobalSettings, 'defaultAgentOpensChat' | 'newChatEngine'>

export function piBoltIsDefault(settings: LaunchPreference | null | undefined): boolean {
  return (
    settings?.defaultAgentOpensChat === true && settings.newChatEngine?.agent === PI_BOLT_AGENT_ID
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
