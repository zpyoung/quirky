import { mobilePluginAgentDriver } from './mobile-host-agent-directory'

/** Whether a chat on this agent offers the host's MCP servers: Pi's protocol has no MCP, whether
 *  Pi is built in or runs a plugin's agent on the chat's host. */
export function mobileChatAgentHasMcp(agent: string, agentHostId: string | null): boolean {
  const driver = mobilePluginAgentDriver(agent, agentHostId)
  return agent !== 'pi' && driver !== 'pi-rpc' && driver !== 'pi-durable'
}
