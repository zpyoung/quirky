import { useAppStore } from '../../store'
import { isExplicitAgentStatusFresh, agentTypeToIconAgent } from '@/lib/agent-status'
import { applyAgentPaneActivityFlags } from '@/lib/agent-pane-activity-flags'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import type { TerminalTabActivityStatus } from '../tab-bar/terminal-tab-activity-status'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status-types'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import type { TerminalAgent } from '../../../../shared/terminal-agent'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import { terminalTabActivityToAgentDotState } from '../tab-bar/terminal-tab-activity-status'
import { isTerminalAskStatus } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'

export type PaneHeaderAttention = 'needs-input' | 'failed'

export type PaneHeaderStatus = {
  agent: TerminalAgent | null
  shell: TerminalTab['shellOverride']
  /** Null while idle: the header draws a dot only for live or settled agent states. */
  dotState: ReturnType<typeof terminalTabActivityToAgentDotState>
  attention: PaneHeaderAttention | null
}

function paneActivityStatus(
  entry: AgentStatusEntry | undefined,
  hasPendingAsk: boolean
): TerminalTabActivityStatus {
  const flags = {
    hasPermission: false,
    hasLiveWorking: false,
    hasLiveMonitoring: false,
    hasFailed: false,
    hasInterrupted: false,
    hasUnconfirmed: false,
    hasLiveDone: false
  }
  if (entry && isExplicitAgentStatusFresh(entry, Date.now(), AGENT_STATUS_STALE_AFTER_MS)) {
    applyAgentPaneActivityFlags(flags, entry)
  }
  if (hasPendingAsk || flags.hasPermission) {
    return 'permission'
  }
  if (flags.hasFailed) {
    return 'failed'
  }
  if (flags.hasLiveWorking) {
    return 'working'
  }
  if (flags.hasLiveMonitoring) {
    return 'monitoring'
  }
  if (flags.hasInterrupted) {
    return 'interrupted'
  }
  if (flags.hasUnconfirmed) {
    return 'unconfirmed'
  }
  return flags.hasLiveDone ? 'done' : 'inactive'
}

/** One pane's agent identity and attention state, read from the same rows the Needs you view folds. */
export function usePaneHeaderStatus(
  tabId: string,
  worktreeId: string,
  leafId: string
): PaneHeaderStatus {
  const paneKey = makePaneKey(tabId, leafId)
  const agentType = useAppStore((s) => s.agentStatusByPaneKey?.[paneKey]?.agentType)
  // a primitive, and keyed on the epoch so a row crossing the staleness boundary re-renders
  const status = useAppStore((s) => {
    void s.agentStatusEpoch
    return paneActivityStatus(
      s.agentStatusByPaneKey?.[paneKey],
      s.pendingAsksByPaneKey?.[paneKey]?.some((card) => !isTerminalAskStatus(card.status)) ?? false
    )
  })
  const shell = useAppStore(
    (s) => s.tabsByWorktree?.[worktreeId]?.find((tab) => tab.id === tabId)?.shellOverride
  )
  return {
    agent: agentTypeToIconAgent(agentType),
    shell,
    dotState: terminalTabActivityToAgentDotState(status),
    attention: status === 'permission' ? 'needs-input' : status === 'failed' ? 'failed' : null
  }
}
