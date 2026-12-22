import { AGENT_SESSION_INTERACTION_MODE_OPTION_ID } from '../../shared/agent-session-interaction-mode'
import type { StructuredAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'
import type { AcpLaunchSpec } from './acp-launch-specs'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import { isTuiAgent } from '../../shared/tui-agent-config'

export function acpAgentName({
  agent,
  displayName
}: Pick<AcpLaunchSpec, 'agent' | 'displayName'>): string {
  return displayName ?? (isTuiAgent(agent) ? TUI_AGENT_DISPLAY_NAMES[agent] : agent)
}

/** Every ACP agent's handles live in one protocol's id space; the agent part keeps them apart. */
export const ACP_HANDLE_TRANSPORT = 'acp'

/** Session options an ACP agent takes: its model, and the model's reasoning effort. */
const ACP_OPTION_KEYS: ReadonlySet<string> = new Set(['model', 'effort'])

export function isAcpStructuredOptionKey(key: string): boolean {
  return ACP_OPTION_KEYS.has(key)
}

/** What the host knows about an ACP agent before any of its sessions runs. */
export function acpStructuredAgentDefinition(spec: AcpLaunchSpec): StructuredAgentDefinition {
  const { managedRuntime } = spec
  return {
    agent: spec.agent,
    handleTransport: ACP_HANDLE_TRANSPORT,
    ...spec.account.pin,
    capabilities: {
      // ACP has no stable rewind or goal method; a command arrives through `/` instead.
      rewind: false,
      compact: spec.compaction === true,
      contextUsage: true,
      // An agent that does not also advertise images at its start has a message with one refused.
      imagePrompts: spec.imagePrompts === true,
      steering: 'queue',
      // Quirky answers every permission request the agent sends; the agent decides when it asks.
      approvalEnforcement: 'quirky'
    },
    ...(managedRuntime && { managedRuntime: () => managedRuntime.pin() !== null }),
    restingOptions: {
      acceptsKey: (key) =>
        isAcpStructuredOptionKey(key) ||
        (key === 'fastMode' && spec.dialect.fastConfigId !== undefined) ||
        (key === AGENT_SESSION_INTERACTION_MODE_OPTION_ID &&
          spec.dialect.interactionModes !== undefined),
      // The agent lists its models over the protocol once it runs; Quirky keeps no list of its own.
      fallbackModels: () => null,
      effortDefaultsToModel: false
    }
  }
}
