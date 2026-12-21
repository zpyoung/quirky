import { isPluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { PLUGIN_AGENTS_RUNTIME_CAPABILITY } from '../../../shared/structured-agent-session-surface-capabilities'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { useHostAgentRoster } from '@/runtime/use-switchable-harnesses'
import { pluginAgentStatus, type PluginAgentStatus } from './plugin-agent-status'

/**
 * Why `agent` can't run on `target`'s host, following the host's roster and health. Null for a
 * built-in agent, one that can run, and a host that runs no plugin agents.
 */
export function useHostPluginAgentStatus(
  target: RuntimeClientTarget,
  agent: string,
  options: { hold: boolean }
): PluginAgentStatus | null {
  const runsPluginAgents = useStructuredAgentSessionHostCapability(
    target,
    PLUGIN_AGENTS_RUNTIME_CAPABILITY
  )
  const { registered, availability } = useHostAgentRoster(target, {
    hold: options.hold && isPluginAgentId(agent)
  })
  return runsPluginAgents
    ? pluginAgentStatus({
        agent,
        listed: registered,
        verdicts: availability?.state === 'received' ? availability.byAgent : null
      })
    : null
}
