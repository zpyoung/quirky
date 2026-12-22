import { beforeEach, describe, expect, it } from 'vitest'
import {
  agentChatPermissionModes,
  newChatPermissionMode
} from '../../../src/shared/agent-chat-permission-mode'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import {
  drawableMobileAgentIcon,
  forgetMobileHostAgents,
  mobileChatAgentName,
  mobilePluginAgentDriver,
  mobilePluginAgentName,
  mobilePluginAgentRow,
  publishMobileHostAgentRows,
  restoreStoredMobileHostAgents,
  storedMobileHostAgents
} from './mobile-host-agent-directory'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'

const AGENT = pluginAgentId('acme/pi-bolt', 'pi-bolt')
const PNG = 'data:image/png;base64,AAAA'

beforeEach(forgetMobileHostAgents)

describe('the phone agent lookup', () => {
  it('has nothing to say about a built-in agent', () => {
    publishMobileHostAgentRows('host-1', [pluginAgentRow('claude', { displayName: 'Not Claude' })])
    expect(mobilePluginAgentName('claude', 'host-1')).toBeNull()
    expect(mobileChatAgentName('claude', 'host-1')).toBe('Claude')
    expect(storedMobileHostAgents('host-1')).toEqual({})
  })

  it("reads the host's row, then the stored name of an absent agent, then the id's readable part", () => {
    expect(mobilePluginAgentName(AGENT, 'host-1')).toBe('pi-bolt')

    publishMobileHostAgentRows('host-1', [
      pluginAgentRow(AGENT, { displayName: 'Pi-Bolt', icon: PNG })
    ])
    expect(mobilePluginAgentName(AGENT, 'host-1')).toBe('Pi-Bolt')
    expect(mobilePluginAgentRow(AGENT, 'host-1')?.icon).toBe(PNG)

    publishMobileHostAgentRows('host-1', [])
    expect(mobilePluginAgentName(AGENT, 'host-1')).toBe('Pi-Bolt')
    expect(mobilePluginAgentRow(AGENT, 'host-1')).toBeUndefined()
  })

  it('answers from the named host, or from any host where the caller has none', () => {
    publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { displayName: 'Pi-Bolt' })])
    expect(mobilePluginAgentName(AGENT, 'host-2')).toBe('pi-bolt')
    expect(mobilePluginAgentName(AGENT)).toBe('Pi-Bolt')
  })

  it('reads a driver from the named host alone, and from none where the caller has no host', () => {
    publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { driver: 'acp' })])
    expect(mobilePluginAgentDriver(AGENT, 'host-1')).toBe('acp')
    expect(mobilePluginAgentDriver(AGENT, 'host-2')).toBeNull()
    expect(mobilePluginAgentDriver(AGENT, null)).toBeNull()
  })

  it.each([
    ['pi-rpc first', ['pi-rpc', 'acp']],
    ['acp first', ['acp', 'pi-rpc']]
  ] as const)('gives each host its own permissions and new-chat default, %s', (_, order) => {
    const agent = pluginAgentId('acme/two-hosts', order[0])
    for (const driver of order) {
      publishMobileHostAgentRows(`host-${driver}`, [pluginAgentRow(agent, { driver })])
    }
    expect(agentChatPermissionModes(agent, 'host-pi-rpc')?.modes).toEqual(['full-access'])
    expect(agentChatPermissionModes(agent, 'host-acp')?.modes).toEqual(['ask', 'full-access'])
    expect(newChatPermissionMode(agent, 'ask', 'host-pi-rpc')).toBe('full-access')
    expect(newChatPermissionMode(agent, 'ask', 'host-acp')).toBe('ask')
  })

  it('keeps a listed name over a restored one', () => {
    publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { displayName: 'New name' })])
    restoreStoredMobileHostAgents('host-1', {
      [AGENT]: { name: 'Old name' },
      claude: { name: 'Nope' }
    })
    expect(storedMobileHostAgents('host-1')).toEqual({ [AGENT]: { name: 'New name' } })
  })

  it("keeps an absent pi-rpc agent's driver, so its chats still offer no Ask", () => {
    const agent = pluginAgentId('acme/gone', 'gone')
    restoreStoredMobileHostAgents('host-1', { [agent]: { name: 'Gone', driver: 'pi-rpc' } })
    expect(agentChatPermissionModes(agent, 'host-1')?.modes).toEqual(['full-access'])
    expect(storedMobileHostAgents('host-1')).toEqual({
      [agent]: { name: 'Gone', driver: 'pi-rpc' }
    })
  })

  it('draws only a PNG, because React Native cannot show an SVG as an image', () => {
    expect(drawableMobileAgentIcon(PNG)).toBe(PNG)
    expect(drawableMobileAgentIcon('data:image/svg+xml;base64,AAAA')).toBeNull()
    expect(drawableMobileAgentIcon('https://example.com/icon.png')).toBeNull()
    expect(drawableMobileAgentIcon(undefined)).toBeNull()
  })
})
