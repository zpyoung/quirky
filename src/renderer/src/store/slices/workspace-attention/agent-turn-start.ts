import type { AgentStatusEntry } from '../../../../../shared/agent-status-types'
import { isMainAgentWorking } from '../../../../../shared/agent-transitions'
import { sameAgentStatusTerminalOwner } from '../../../../../shared/agent-status-terminal-owner'
import { omitRecordKeys } from '../worktrees/teardown/record-key-omission'
import { paneKeyTabId } from './workspace-live-markers'
import type { AppState } from '../../types'

type TurnFields = Pick<
  AgentStatusEntry,
  | 'state'
  | 'workingMode'
  | 'mainAgent'
  | 'connectionId'
  | 'worktreeId'
  | 'terminalHandle'
  | 'agentType'
  | 'observation'
>

/**
 * True when a pane's main agent begins a new turn, which supersedes the completion or question
 * that pane last raised: the attention it asked for is no longer what the agent is doing.
 */
export function startsNewAgentTurn(previous: TurnFields | undefined, next: TurnFields): boolean {
  if (!isMainAgentWorking(next) || (previous && isMainAgentWorking(previous))) {
    return false
  }
  if (!previous) {
    return true
  }
  const before = previous.observation
  const after = next.observation
  return (
    sameAgentStatusTerminalOwner(previous, next) &&
    previous.terminalHandle === next.terminalHandle &&
    previous.agentType === next.agentType &&
    (!before ||
      !after ||
      (before.authorityId === after.authorityId &&
        before.incarnation === after.incarnation &&
        before.revision < after.revision))
  )
}

type Markers = Pick<
  AppState,
  'unreadTerminalTabs' | 'unreadTerminalPanes' | 'unreadAgentCompletionPanes'
>

export function retireAgentTurnMarkers(state: Markers, paneKey: string): Partial<Markers> {
  if (state.unreadAgentCompletionPanes[paneKey] !== 'agent-completion') {
    return {}
  }
  const keys = new Set([paneKey])
  const unreadAgentCompletionPanes = omitRecordKeys(state.unreadAgentCompletionPanes, keys)
  const unreadTerminalPanes =
    state.unreadTerminalPanes[paneKey] === 'agent-completion'
      ? omitRecordKeys(state.unreadTerminalPanes, keys)
      : state.unreadTerminalPanes
  const tabId = paneKeyTabId(paneKey)
  const unreadTerminalTabs =
    tabId &&
    state.unreadTerminalTabs[tabId] === 'agent-completion' &&
    !Object.keys(unreadAgentCompletionPanes).some((key) => paneKeyTabId(key) === tabId) &&
    !Object.keys(unreadTerminalPanes).some((key) => paneKeyTabId(key) === tabId)
      ? omitRecordKeys(state.unreadTerminalTabs, new Set([tabId]))
      : state.unreadTerminalTabs
  return { unreadAgentCompletionPanes, unreadTerminalPanes, unreadTerminalTabs }
}
