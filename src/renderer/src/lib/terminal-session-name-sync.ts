import type { AgentType } from '../../../shared/agent-status-types'
import type { AppState } from '@/store/types'
import { collectAgentPaneConversations } from './ai-vault-tab-title-requests'
import {
  forgetTerminalSessionName,
  saveTerminalSessionName,
  terminalSessionNameKey
} from './terminal-session-names'

type SyncDependencies = {
  getState: () => AppState
  subscribe: (listener: (state: AppState, previous: AppState) => void) => () => void
}

function isAnyAgent(agent: AgentType | null | undefined): agent is AgentType {
  return Boolean(agent)
}

/**
 * Remembers each named terminal tab's name for the agent session it runs, as the tab is renamed, so
 * closing the tab right away keeps it. Clearing a tab's name forgets the session's.
 */
export function startTerminalSessionNameSync(dependencies: SyncDependencies): () => void {
  const lastNamed = new Map<string, { key: string; name: string }>()

  const record = (state: AppState): void => {
    const tabsById = new Map(
      Object.values(state.tabsByWorktree)
        .flat()
        .map((tab) => [tab.id, tab] as const)
    )
    for (const conversation of collectAgentPaneConversations(state, isAnyAgent)) {
      const key = terminalSessionNameKey(
        conversation.executionHostId,
        conversation.agent,
        conversation.providerSession.id
      )
      const name = tabsById.get(conversation.tabId)?.customTitle?.trim() ?? ''
      const previous = lastNamed.get(conversation.tabId)
      if (name) {
        saveTerminalSessionName(key, name)
        lastNamed.set(conversation.tabId, { key, name })
      } else if (previous?.key === key) {
        forgetTerminalSessionName(key, previous.name)
        lastNamed.delete(conversation.tabId)
      }
    }
  }

  record(dependencies.getState())
  return dependencies.subscribe((state, previous) => {
    if (
      state.tabsByWorktree !== previous.tabsByWorktree ||
      state.agentStatusByPaneKey !== previous.agentStatusByPaneKey
    ) {
      record(state)
    }
  })
}
