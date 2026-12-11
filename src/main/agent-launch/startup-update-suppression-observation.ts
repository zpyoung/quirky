import { AGENT_CLI_UPDATE_AGENTS, type AgentCliUpdateAgent } from '../../shared/agent-cli-update'
import {
  startupUpdateSuppressionNeedsObservedVersion,
  type StartupUpdateSuppressionRequest
} from '../../shared/agent-startup-update-suppression'
import type { TuiAgent } from '../../shared/tui-agent'
import type { AgentCliLaunchSettings } from '../agent-cli-update/agent-cli-update-service'

function isUpdateCheckedAgent(agent: TuiAgent): agent is AgentCliUpdateAgent {
  return AGENT_CLI_UPDATE_AGENTS.some((candidate) => candidate === agent)
}

/**
 * Reads what an unattended fresh launch of `agent` needs known before its update prompt may be
 * suppressed. A launch the host cannot read stays unobserved, and the planner then leaves that
 * provider on its explicit prompt-handling path.
 */
export async function observeStartupUpdateSuppression(
  agent: TuiAgent,
  settings: AgentCliLaunchSettings | undefined,
  isRemote: boolean
): Promise<StartupUpdateSuppressionRequest> {
  if (
    isRemote ||
    !settings ||
    !startupUpdateSuppressionNeedsObservedVersion(agent) ||
    !isUpdateCheckedAgent(agent)
  ) {
    return {}
  }
  const { readLaunchableAgentCliVersion } =
    await import('../agent-cli-update/agent-cli-update-service')
  const observedVersion = await readLaunchableAgentCliVersion(agent, settings)
  return observedVersion ? { observedVersion } : {}
}
