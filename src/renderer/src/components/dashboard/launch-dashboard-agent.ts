import { launchAgentInNewTab } from '@/lib/launch-agent-in-new-tab'
import { openChatTab } from '@/lib/launch-chat-in-new-tab'
import { listRunnableChatEngines } from '@/lib/runnable-chat-engines'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { useAppStore } from '@/store'
import { getExecutionHostIdForWorktree } from '@/lib/worktree-runtime-owner'
import { PI_BOLT_AGENT_ID, piBoltSwitchedOff } from '../../../../shared/plugins/pi-bolt-agent-id'
import type { DashboardSpawnAgentArgs } from '../../../../shared/dashboard-snapshot'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'

/** Starts the requested agent through the same host-aware tab path as Quick Launch. */
export function launchDashboardAgent(args: DashboardSpawnAgentArgs): boolean {
  const { worktreeId, launchOverrides } = args
  const state = useAppStore.getState()
  const executionHostId = args.executionHostId ?? getExecutionHostIdForWorktree(state, worktreeId)
  const worktree = state.getKnownWorktreeById(worktreeId, executionHostId)
  if (!worktree) {
    return false
  }
  if (args.agent === 'chat') {
    // Pi-Bolt is chat-only: approved and runnable on this workspace's host, or nothing opens.
    if (
      args.engine !== PI_BOLT_AGENT_ID ||
      piBoltSwitchedOff(state.settings) ||
      !listRunnableChatEngines(state, worktreeId).includes(PI_BOLT_AGENT_ID)
    ) {
      return false
    }
    state.setActiveWorktree(worktreeId, executionHostId)
    return (
      openChatTab(
        {
          worktreeId,
          engine: PI_BOLT_AGENT_ID,
          selectedExecutionHostId: executionHostId,
          ...(launchOverrides ? { launchOverrides } : {}),
          launchSource: 'unknown'
        },
        { engine: PI_BOLT_AGENT_ID }
      ).kind === 'opened'
    )
  }
  if (!isTuiAgentEnabled(args.agent, state.settings?.disabledTuiAgents)) {
    return false
  }
  state.setActiveWorktree(worktreeId, executionHostId)
  return (
    launchAgentInNewTab({
      requestId: newAgentLaunchRequestId(),
      agent: args.agent,
      worktreeId,
      ...(args.executionHostId ? { selectedExecutionHostId: args.executionHostId } : {}),
      ...(launchOverrides ? { launchOverrides } : {}),
      launchSource: 'unknown'
    }) !== null
  )
}
