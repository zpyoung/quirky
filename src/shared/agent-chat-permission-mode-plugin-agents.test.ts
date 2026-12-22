import { describe, expect, it } from 'vitest'
import {
  agentChatPermissionModes,
  closestPermissionModeWithin,
  newChatPermissionMode,
  newChatPermissionModeForSettings,
  normalizeAgentNativeChatPermissionModes,
  notePluginAgentPermissionDriver,
  savedChatPermissionMode
} from './agent-chat-permission-mode'
import { structuredAgentSessionOptionSnapshot } from './structured-agent-session-option-snapshot'
import { createStructuredAgentSessionOptionState } from './structured-agent-session-options'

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

describe("a plugin agent's modes per host", () => {
  const AGENT = 'mixed-p00000000aa'
  const PAIRED = 'runtime:env-1'
  const SETTINGS = { nativeChatPermissionMode: 'ask' } as const

  it('follow the driver of the host asked, this computer when none is named', () => {
    notePluginAgentPermissionDriver(AGENT, 'pi-rpc', PAIRED)

    expect(agentChatPermissionModes(AGENT)?.modes).toEqual(['ask', 'full-access'])
    expect(agentChatPermissionModes(AGENT, 'runtime:other')?.modes).toEqual(['ask', 'full-access'])
    expect(agentChatPermissionModes(AGENT, PAIRED)?.modes).toEqual(['full-access'])
    expect(newChatPermissionMode(AGENT, 'ask')).toBe('ask')
    expect(newChatPermissionMode(AGENT, 'ask', PAIRED)).toBe('full-access')
    expect(newChatPermissionModeForSettings(AGENT, SETTINGS)).toBe('ask')
    expect(newChatPermissionModeForSettings(AGENT, SETTINGS, PAIRED)).toBe('full-access')
  })

  it('keep a saved choice this computer does not offer, and read it as what it does', () => {
    notePluginAgentPermissionDriver(AGENT, 'pi-rpc')

    expect(normalizeAgentNativeChatPermissionModes({ [AGENT]: 'ask' })).toEqual({ [AGENT]: 'ask' })
    expect(normalizeAgentNativeChatPermissionModes({ [AGENT]: 'bogus' })).toEqual({})
    expect(newChatPermissionMode(AGENT, 'ask')).toBe('full-access')
  })

  it("show in a chat's permission menu as its host offers them", () => {
    notePluginAgentPermissionDriver(AGENT, 'acp')
    notePluginAgentPermissionDriver(AGENT, 'pi-rpc', PAIRED)
    const state = { ...createStructuredAgentSessionOptionState(AGENT), permissionMode: 'ask' }

    expect(structuredAgentSessionOptionSnapshot({ ...state, executionHostId: PAIRED })).toEqual([])
    expect(structuredAgentSessionOptionSnapshot(state)).toMatchObject([
      { kind: { currentValue: 'ask', choices: [{ value: 'ask' }, { value: 'full-access' }] } }
    ])
  })
})
