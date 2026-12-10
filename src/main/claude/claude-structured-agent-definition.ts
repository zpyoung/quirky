import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'
import { AGENT_SESSION_INTERACTION_MODE_OPTION_ID } from '../../shared/agent-session-interaction-mode'
import { CLAUDE_STRUCTURED_HANDLE_NAMESPACE } from '../../shared/agent-session-provider-handle-encoding'
import { isClaudeStructuredOptionKey } from './claude-structured-options'
import { claudeFallbackModelOptions } from './claude-structured-session-options'
import { managedAgentCli } from '../managed-agent-cli/managed-agent-cli-registry'

export const CLAUDE_STRUCTURED_AGENT: DirectoryAccountAgentDefinition = {
  agent: 'claude',
  handleTransport: CLAUDE_STRUCTURED_HANDLE_NAMESPACE.transport,
  accountHomeVariable: 'CLAUDE_CONFIG_DIR',
  managedRuntime: () => managedAgentCli('claude').available(),
  capabilities: {
    // By forking the kept conversation; see the adapter's forkForRewind.
    rewind: true,
    compact: true,
    // A session at rest still reports the usage its journal recorded.
    contextUsage: true,
    imagePrompts: true,
    steering: 'inject',
    // The permission mode is a launch flag the CLI enforces.
    approvalEnforcement: 'provider',
    planMode: true
  },
  restingOptions: {
    acceptsKey: (key) =>
      key === AGENT_SESSION_INTERACTION_MODE_OPTION_ID || isClaudeStructuredOptionKey(key),
    fallbackModels: claudeFallbackModelOptions,
    effortDefaultsToModel: true
  }
}
