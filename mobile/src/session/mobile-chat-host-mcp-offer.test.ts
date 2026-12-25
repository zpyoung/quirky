import { beforeEach, describe, expect, it } from 'vitest'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { mobileChatAgentHasMcp } from './mobile-chat-host-mcp-offer'
import { forgetMobileHostAgents, publishMobileHostAgentRows } from './mobile-host-agent-directory'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'

const AGENT = pluginAgentId('acme/pi-bolt', 'pi-bolt')

beforeEach(forgetMobileHostAgents)

describe('which chats offer MCP servers', () => {
  it('leaves built-in agents as they were', () => {
    expect(mobileChatAgentHasMcp('claude', 'host-1')).toBe(true)
    expect(mobileChatAgentHasMcp('codex', null)).toBe(true)
    expect(mobileChatAgentHasMcp('pi', 'host-1')).toBe(false)
  })

  it("follows the driver the chat's own host runs a plugin agent on", () => {
    publishMobileHostAgentRows('host-pi', [pluginAgentRow(AGENT, { driver: 'pi-rpc' })])
    publishMobileHostAgentRows('host-durable', [pluginAgentRow(AGENT, { driver: 'pi-durable' })])
    publishMobileHostAgentRows('host-acp', [pluginAgentRow(AGENT, { driver: 'acp' })])
    expect(mobileChatAgentHasMcp(AGENT, 'host-pi')).toBe(false)
    expect(mobileChatAgentHasMcp(AGENT, 'host-durable')).toBe(false)
    expect(mobileChatAgentHasMcp(AGENT, 'host-acp')).toBe(true)
  })
})
