import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { isPluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import type { TuiAgent } from '../../../shared/tui-agent'
import { filterEnabledTuiAgents } from '../../../shared/tui-agent-selection'
import type { AppState } from '@/store/types'
import {
  buildAgentLaunchRouteInput,
  workspaceKindForWorktreeId
} from '@/lib/agent-launch-route-input'
import { structuredAgentLaunchSupport } from '@/lib/agent-launch-routing'
import { readDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import { chatProviderAgents } from '@/lib/chat-provider-agents'
import { orderChatEngines } from '@/lib/plugin-agent-chat-engines'
import { readPluginAgentStatus } from '@/lib/plugin-agent-host-status'

/**
 * The engines a new chat in this workspace could start on: installed and enabled on its host, or a
 * plugin agent that host can run; that host able to open them as a chat; and not switched off in
 * Chat engines. Ordered default-first.
 * `detected` overrides the cached inventory, for a caller that just loaded it.
 */
export function listRunnableChatEngines(
  state: AppState,
  worktreeId: string,
  detected?: readonly TuiAgent[] | null
): StructuredAgentId[] {
  const workspace = { kind: workspaceKindForWorktreeId(worktreeId), worktreeId }
  const { executionHostId } = buildAgentLaunchRouteInput(state, { agent: 'claude', workspace })
  const installed: readonly string[] = filterEnabledTuiAgents(
    detected ?? readDetectedAgentsForWorktree(state, worktreeId) ?? [],
    state.settings?.disabledTuiAgents
  )
  const switchedOff: Partial<Record<string, boolean>> = state.settings?.nativeChatProviders ?? {}
  const runnable = chatProviderAgents(executionHostId, state.runtimeStatusByEnvironmentId).filter(
    (agent) =>
      (isPluginAgentId(agent)
        ? readPluginAgentStatus(state, executionHostId, agent) === null
        : installed.includes(agent)) &&
      switchedOff[agent] !== false &&
      structuredAgentLaunchSupport(buildAgentLaunchRouteInput(state, { agent, workspace }))
        .supported
  )
  return orderChatEngines(state.settings?.defaultTuiAgent, runnable)
}
