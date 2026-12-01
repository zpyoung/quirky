import type { TuiAgent } from '../../../shared/tui-agent'
import { filterEnabledTuiAgents } from '../../../shared/tui-agent-selection'
import type { AppState } from '@/store/types'
import { orderTabLaunchAgents } from '@/components/tab-bar/tab-agent-launch-options'
import {
  buildAgentLaunchRouteInput,
  workspaceKindForWorktreeId
} from '@/lib/agent-launch-route-input'
import { structuredAgentLaunchSupport } from '@/lib/agent-launch-routing'
import { readDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import { chatProviderAgents } from '@/lib/chat-provider-agents'

/**
 * The engines a new chat in this workspace could start on: installed and enabled on its host, that
 * host able to open them as a chat, and not switched off in Chat engines. Ordered default-first.
 * `detected` overrides the cached inventory, for a caller that just loaded it.
 */
export function listRunnableChatEngines(
  state: AppState,
  worktreeId: string,
  detected?: readonly TuiAgent[] | null
): TuiAgent[] {
  const workspace = { kind: workspaceKindForWorktreeId(worktreeId), worktreeId }
  const { executionHostId } = buildAgentLaunchRouteInput(state, { agent: 'claude', workspace })
  const installed = filterEnabledTuiAgents(
    detected ?? readDetectedAgentsForWorktree(state, worktreeId) ?? [],
    state.settings?.disabledTuiAgents
  )
  const switchedOff = state.settings?.nativeChatProviders
  const runnable = chatProviderAgents(executionHostId, state.runtimeStatusByEnvironmentId).filter(
    (agent) =>
      installed.includes(agent) &&
      switchedOff?.[agent] !== false &&
      structuredAgentLaunchSupport(buildAgentLaunchRouteInput(state, { agent, workspace }))
        .supported
  )
  return orderTabLaunchAgents(state.settings?.defaultTuiAgent, runnable)
}
