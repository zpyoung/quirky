import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'
import { AGENT_SESSION_INTERACTION_MODE_OPTION_ID } from '../../shared/agent-session-interaction-mode'
import { CODEX_STRUCTURED_HANDLE_NAMESPACE } from '../../shared/agent-session-provider-handle-encoding'
import { isCodexTurnOptionKey } from './codex-structured-turn-start'
import { managedAgentCli } from '../managed-agent-cli/managed-agent-cli-registry'

export const CODEX_STRUCTURED_AGENT: DirectoryAccountAgentDefinition = {
  agent: 'codex',
  handleTransport: CODEX_STRUCTURED_HANDLE_NAMESPACE.transport,
  accountHomeVariable: 'CODEX_HOME',
  managedRuntime: () => managedAgentCli('codex').available(),
  capabilities: {
    // A thread with legacy, unpaginated history narrows this to unsupported once it runs.
    rewind: true,
    compact: true,
    contextUsage: true,
    imagePrompts: true,
    steering: 'inject',
    // Approval and sandbox policy ride on the thread; the app-server enforces them.
    approvalEnforcement: 'provider'
  },
  restingOptions: {
    acceptsKey: (key) =>
      key === AGENT_SESSION_INTERACTION_MODE_OPTION_ID || isCodexTurnOptionKey(key),
    // No built-in list: the client fills the current model from its own unknown-model defaults.
    fallbackModels: () => null,
    // A running child answers only the effort its thread reported, never the model's default.
    effortDefaultsToModel: false
  }
}
