import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'

/** What the host knows about an agent that speaks Pi's RPC protocol, under its own id. */
export function piRpcAgentDefinition(agent: string): DirectoryAccountAgentDefinition {
  return {
    agent,
    handleTransport: 'jsonl-rpc',
    accountHomeVariable: 'PI_CODING_AGENT_DIR',
    capabilities: {
      rewind: false,
      compact: true,
      contextUsage: true,
      imagePrompts: true,
      steering: 'inject',
      approvalEnforcement: 'provider'
    },
    restingOptions: {
      acceptsKey: (key) => key === 'model' || key === 'effort',
      fallbackModels: () => null,
      effortDefaultsToModel: false
    }
  }
}

export const PI_RPC_AGENT = piRpcAgentDefinition('pi')
