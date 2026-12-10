import type { AppState } from '@/store/types'
import {
  collectAgentPaneConversations,
  resolvePaneAgentConversation
} from '@/lib/ai-vault-tab-title-requests'
import { parseExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import { parsePaneKey, makePaneKey } from '../../../../shared/stable-pane-id'
import {
  HOST_TERMINAL_SURFACE_SEPARATOR,
  toHostSessionTabId
} from '../../../../shared/terminal-surface-id'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/runtime-terminal-stream'
import {
  adoptsCliConversations,
  type CliConversationRowAgent
} from '../../../../shared/structured-agent-cli-conversation-adoption'
import { resolvePaneResumeInNewChatOffer } from './tab-session-history-switch'

export type CliChatResumeSource = {
  tabId: string
  workspaceId: string
  paneKey: string
  agent: CliConversationRowAgent
  providerSessionId: string
  executionHostId: ExecutionHostId
  ptyId?: string
  hostPaneKey?: string
  hostUpdateRequired?: true
}

export function resolveCliChatResumeSource(
  state: AppState,
  args: { tab: { id: string; worktreeId: string }; paneKey?: string }
): CliChatResumeSource | null {
  const conversation = args.paneKey
    ? resolvePaneAgentConversation(
        state,
        { worktreeId: args.tab.worktreeId, paneKey: args.paneKey },
        adoptsCliConversations
      )
    : collectAgentPaneConversations(state, adoptsCliConversations, {
        runningAgentsOnly: true
      }).find((candidate) => candidate.tabId === args.tab.id)
  const offer = conversation ? resolvePaneResumeInNewChatOffer(state, conversation) : null
  if (
    !conversation ||
    conversation.tabId !== args.tab.id ||
    conversation.worktreeId !== args.tab.worktreeId ||
    !offer
  ) {
    return null
  }
  const host = parseExecutionHostId(conversation.executionHostId)
  const pane = parsePaneKey(conversation.paneKey)
  const ptyId = pane
    ? state.terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
    : undefined
  const ptyEnvironment = ptyId ? getRemoteRuntimePtyEnvironmentId(ptyId) : null
  if (ptyEnvironment !== (host?.kind === 'runtime' ? host.environmentId : null)) {
    return null
  }
  let hostPaneKey: string | undefined
  if (host?.kind === 'runtime') {
    if (!pane || pane.tabId !== conversation.tabId) {
      return null
    }
    const [tabId, surfaceLeafId] = toHostSessionTabId(pane.tabId).split(
      HOST_TERMINAL_SURFACE_SEPARATOR
    )
    if (!tabId || tabId.includes(':') || (surfaceLeafId && surfaceLeafId !== pane.leafId)) {
      return null
    }
    hostPaneKey = makePaneKey(tabId, pane.leafId)
  }
  return {
    tabId: conversation.tabId,
    workspaceId: conversation.worktreeId,
    paneKey: conversation.paneKey,
    agent: conversation.agent,
    providerSessionId: conversation.providerSession.id,
    executionHostId: conversation.executionHostId,
    ...(ptyId ? { ptyId } : {}),
    ...(hostPaneKey ? { hostPaneKey } : {}),
    ...(offer === 'host-update-required' ? { hostUpdateRequired: true } : {})
  }
}
