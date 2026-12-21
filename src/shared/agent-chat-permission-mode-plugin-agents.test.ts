import { describe, expect, it } from 'vitest'
import {
  agentChatPermissionModes,
  closestPermissionModeWithin,
  newChatPermissionMode,
  normalizeAgentNativeChatPermissionModes,
  notePluginAgentPermissionDriver,
  savedChatPermissionMode
} from './agent-chat-permission-mode'

const ACP_AGENT = 'helper-pabcdef0123'
const PI_AGENT = 'pi-bolt-p0123456789'

describe("a plugin agent's permission modes", () => {
  it('are the generic ACP ones until a driver says otherwise', () => {
    expect(agentChatPermissionModes(ACP_AGENT)?.modes).toEqual(['ask', 'full-access'])
    expect(normalizeAgentNativeChatPermissionModes({ [ACP_AGENT]: 'ask' })).toEqual({
      [ACP_AGENT]: 'ask'
    })
    expect(closestPermissionModeWithin('auto', ACP_AGENT)).toBe('ask')
    expect(agentChatPermissionModes('pi')).toBeNull()
  })

  it('are full access alone on pi-rpc, which never reads as Ask', () => {
    notePluginAgentPermissionDriver(PI_AGENT, 'pi-rpc')
    const support = agentChatPermissionModes(PI_AGENT)!

    expect(support.modes).toEqual(['full-access'])
    expect(savedChatPermissionMode(support, 'ask')).toBe('full-access')
    expect(newChatPermissionMode(PI_AGENT, 'ask')).toBe('full-access')
    expect(closestPermissionModeWithin('ask', PI_AGENT)).toBe('full-access')
  })
})
