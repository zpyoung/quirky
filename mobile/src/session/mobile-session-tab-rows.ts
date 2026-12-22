import { formatAgentToolPreviewLine } from '../../../src/shared/agent-tool-preview'
import { withoutNativeChatVisualDirectiveLines } from '../../../src/shared/native-chat-visual-directive'
import type { AgentStatusEntry } from '../../../src/shared/agent-status-types'
import {
  agentDotState,
  agentRowTimeAt,
  agentStateLabel,
  type AgentDotState
} from '../worktree/agent-row-display'
import {
  getMobileSessionTabTitle,
  resolveMobileTerminalTabAgentId
} from './mobile-terminal-tab-agent'
import type { MobileSessionTab } from './mobile-session-route-types'

export type MobileSessionTabGroup = 'needs-you' | 'working' | 'other'

/** What the tab bar draws for every tab; cheap enough to rebuild on each tab snapshot and clock tick. */
export type MobileSessionTabSummary = {
  tab: MobileSessionTab
  title: string
  /** The agent whose icon marks the tab; null draws the tab kind's icon. */
  agentId: string | null
  dotState: AgentDotState | undefined
  group: MobileSessionTabGroup
}

/** A row of the all-tabs sheet: the summary plus what only the open sheet shows. */
export type MobileSessionTabRow = MobileSessionTabSummary & {
  /** The second line: the state, then what the tab is doing or showing. */
  detail: string
  timeAt: number | null
}

export function mobileSessionTabDotState(
  tab: MobileSessionTab,
  now: number
): AgentDotState | undefined {
  // Why: a status restored across a host restart is unconfirmed, so like desktop it shows no live state.
  if (tab.type === 'terminal' && tab.agentStatus && !tab.agentStatus.restoredUnconfirmed) {
    return agentDotState(tab.agentStatus, now)
  }
  if (tab.type === 'agent-session' && tab.chatStatus) {
    return agentDotState(tab.chatStatus, now)
  }
  return undefined
}

/** Desktop's attention order cut into sections: what waits on the user, then live work. */
function tabGroup(state: AgentDotState | undefined): MobileSessionTabGroup {
  switch (state) {
    case 'waiting':
    case 'blocked':
    case 'failed':
    case 'unconfirmed':
      return 'needs-you'
    case 'working':
    case 'monitoring':
      return 'working'
    default:
      return 'other'
  }
}

function oneLine(text: string | null | undefined): string {
  return text?.replace(/\s+/g, ' ').trim() ?? ''
}

function terminalPreview(status: AgentStatusEntry, group: MobileSessionTabGroup, title: string) {
  const tool = oneLine(formatAgentToolPreviewLine(status, false))
  const message = status.lastAssistantMessage
    ? oneLine(withoutNativeChatVisualDirectiveLines(status.lastAssistantMessage))
    : ''
  const preview = group === 'other' ? message || tool : tool || message
  if (preview) {
    return preview
  }
  const prompt = oneLine(status.prompt)
  return prompt === title ? '' : prompt
}

function tabContent(
  tab: MobileSessionTab,
  title: string,
  dotState: AgentDotState | undefined,
  group: MobileSessionTabGroup
): string {
  switch (tab.type) {
    case 'terminal':
      return tab.agentStatus && dotState ? terminalPreview(tab.agentStatus, group, title) : ''
    case 'browser':
      return tab.url === title ? '' : tab.url
    case 'markdown':
    case 'file':
      return tab.relativePath === title ? '' : tab.relativePath
    case 'agent-session':
      return ''
  }
}

function tabKindLabel(tab: MobileSessionTab): string {
  switch (tab.type) {
    case 'browser':
      return 'Browser'
    case 'markdown':
      return 'Markdown note'
    case 'file':
      return 'File'
    case 'agent-session':
      return 'Chat'
    case 'terminal':
      return 'Terminal'
  }
}

export function buildMobileSessionTabSummary(
  tab: MobileSessionTab,
  now: number,
  agentHostId?: string | null
): MobileSessionTabSummary {
  const dotState = mobileSessionTabDotState(tab, now)
  return {
    tab,
    title: getMobileSessionTabTitle(tab, agentHostId),
    agentId:
      tab.type === 'agent-session'
        ? tab.agent
        : tab.type === 'terminal'
          ? resolveMobileTerminalTabAgentId(tab)
          : null,
    dotState,
    group: tabGroup(dotState)
  }
}

// Why: the preview scans each agent's last message, so only the open sheet pays for it.
export function buildMobileSessionTabRow(summary: MobileSessionTabSummary): MobileSessionTabRow {
  const { tab, title, dotState, group } = summary
  const stateWord = dotState && dotState !== 'idle' ? agentStateLabel(dotState) : ''
  const content = tabContent(tab, title, dotState, group)
  const timeAt =
    tab.type === 'terminal' && tab.agentStatus && !tab.agentStatus.restoredUnconfirmed
      ? agentRowTimeAt(tab.agentStatus)
      : tab.type === 'agent-session' && tab.chatStatus
        ? tab.chatStatus.updatedAt
        : null
  return {
    ...summary,
    detail: [stateWord, content].filter(Boolean).join(' · ') || tabKindLabel(tab),
    timeAt
  }
}
