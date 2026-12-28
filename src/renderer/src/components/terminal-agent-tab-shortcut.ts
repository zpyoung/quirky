import {
  PI_BOLT_TAB_ACTION_ID,
  type KeybindingActionId,
  type KeybindingOverrides
} from '../../../shared/keybindings'
import type { ChatProviderId } from '../../../shared/chat-provider'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { PI_BOLT_AGENT_ID, piBoltIsDefault } from '../../../shared/plugins/pi-bolt-agent-id'
import type { TuiAgent } from '../../../shared/tui-agent'
import { useAppStore } from '../store'
import { readDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import {
  listBoundAgentTabActions,
  resolveDefaultAgentForNewTab,
  resolveDefaultAgentForWorktreeNewTab
} from '@/lib/agent-tab-shortcuts'

export type TerminalAgentTabShortcut = {
  actionId: KeybindingActionId | null
  /** `chat` when Chat is the default agent, so the chord opens a chat instead of an agent. */
  agent: TuiAgent | ChatProviderId | null
  /** The explicit engine for a Pi-Bolt chord (dedicated, or Chat defaulting to Pi-Bolt). */
  chatEngine?: StructuredAgentId
  /** Set when the cached list has no usable agent; settles once the workspace's host answers. */
  pendingAgent?: Promise<TuiAgent | null>
}

export function resolveTerminalAgentTabShortcut({
  activeWorktreeId,
  keybindings,
  matchShortcut
}: {
  activeWorktreeId: string
  keybindings: KeybindingOverrides
  matchShortcut: (actionId: KeybindingActionId) => boolean
}): TerminalAgentTabShortcut {
  const state = useAppStore.getState()
  if (matchShortcut('tab.newAgent')) {
    const agent = resolveDefaultAgentForNewTab({
      defaultTuiAgent: state.settings?.defaultTuiAgent,
      detectedAgentIds: readDetectedAgentsForWorktree(state, activeWorktreeId),
      disabledTuiAgents: state.settings?.disabledTuiAgents,
      defaultAgentOpensChat: state.settings?.defaultAgentOpensChat === true
    })
    // Why: the cached list is empty until the host's probe lands (e.g. a paired server's
    // workspace right after it opens); ask that host instead of reporting no agent.
    return agent
      ? {
          actionId: 'tab.newAgent',
          agent,
          ...(agent === 'chat' && piBoltIsDefault(state.settings)
            ? { chatEngine: PI_BOLT_AGENT_ID }
            : {})
        }
      : {
          actionId: 'tab.newAgent',
          agent: null,
          pendingAgent: resolveDefaultAgentForWorktreeNewTab(useAppStore.getState, activeWorktreeId)
        }
  }
  // Why: Pi-Bolt is a chat engine, never a terminal agent, so its chord resolves to an explicit
  // Pi-Bolt chat here rather than joining the per-agent terminal loop below.
  if (matchShortcut(PI_BOLT_TAB_ACTION_ID)) {
    return { actionId: PI_BOLT_TAB_ACTION_ID, agent: 'chat', chatEngine: PI_BOLT_AGENT_ID }
  }
  for (const bound of listBoundAgentTabActions(keybindings, state.settings?.disabledTuiAgents)) {
    if (matchShortcut(bound.actionId)) {
      return { actionId: bound.actionId, agent: bound.agent }
    }
  }
  return { actionId: null, agent: null }
}
