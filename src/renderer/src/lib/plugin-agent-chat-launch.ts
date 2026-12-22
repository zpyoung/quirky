import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { ExecutionHostId } from '../../../shared/execution-host'
import type { NativeChatComposerFocusIntent } from '@/components/native-chat/use-native-chat-composer-reveal-focus'
import { useAppStore } from '@/store'
import { workspaceKindForWorktreeId } from '@/lib/agent-launch-route-input'
import type { AgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { planAgentSessionLaunch } from '@/lib/agent-session-launch-plan'
import { launchStructuredAgentFromNewTab } from '@/lib/launch-agent-in-new-tab-structured-route'
import type { NativeChatLaunchPromptDelivery } from '@/lib/native-chat-launch-prompt-delivery'

/**
 * Opens a chat for an agent that has no terminal launch: only the structured route is taken, and a
 * host's "no" opens nothing.
 */
export function launchPluginAgentChat(args: {
  agent: StructuredAgentId
  requestId: AgentLaunchRequestId
  worktreeId: string
  focusIntent?: NativeChatComposerFocusIntent
  draft?: true
  selectedExecutionHostId?: ExecutionHostId
  prompt?: string
  groupId?: string
  promptDelivery?: NativeChatLaunchPromptDelivery
  onPromptDelivered?: () => void
  promptKeptByCaller?: true
}): ReturnType<typeof launchStructuredAgentFromNewTab> {
  const { worktreeId, focusIntent, groupId, prompt, ...request } = args
  const plan = planAgentSessionLaunch(useAppStore.getState(), {
    ...request,
    requestedSurface: 'chat',
    workspace: { kind: workspaceKindForWorktreeId(worktreeId), worktreeId },
    prompt: prompt?.trim() ?? ''
  })
  const launch = launchStructuredAgentFromNewTab({
    plan,
    worktreeId,
    ...(focusIntent ? { focusIntent } : {}),
    ...(groupId ? { groupId } : {}),
    openTerminal: () => null
  })
  if (!launch) {
    focusIntent?.cancel()
  }
  return launch
}
