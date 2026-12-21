import { stripLeadingAgentTitleDecorationOrEmpty } from '../../../src/shared/agent-title-decoration'
import { agentTypeToIconAgent } from '../../../src/shared/agent-type-icon-agent'
import { resolveTabAgentFromSignalSnapshot } from '../../../src/shared/tab-agent-from-signals'
import type { AgentStatusEntry } from '../../../src/shared/agent-status-types'
import type { TuiAgent } from '../../../src/shared/tui-agent'
import { isBlankBrowserUrl } from '../browser/browser-url'
import type { MobileSessionTab } from './mobile-session-route-types'
import { mobilePluginAgentName } from './mobile-host-agent-directory'
import {
  mobileChatIdentityOf,
  mobileChatIdentityText
} from '../components/mobile-chat-provider-identity'

// Why: tab identity + title cleaning uses the same shared glyph/label maps as
// desktop, so the two platforms do not drift on which titles identify agents.

type MobileTerminalTabAgentIdentity = {
  title: string
  agentStatus?: {
    agentType?: AgentStatusEntry['agentType'] | null
    state?: AgentStatusEntry['state']
  } | null
  launchAgent?: TuiAgent | null
}

/** Agent identity Quirky owns, excluding the display-only title fallback. */
export function resolveMobileTerminalTabOwnedAgentId(
  tab: MobileTerminalTabAgentIdentity
): string | null {
  const hookAgentType = tab.agentStatus?.agentType?.trim()
  if (hookAgentType && hookAgentType !== 'unknown') {
    return hookAgentType
  }
  if (tab.launchAgent) {
    return tab.launchAgent
  }
  return null
}

/**
 * Resolve which coding agent a mobile terminal tab is running, for its tab icon, with the rule the
 * desktop tab strip runs. Phones get no process, sleeping-session or sibling signals. Returns null
 * when no agent is identified, so the tab keeps its text-only label.
 */
export function resolveMobileTerminalTabAgentId(
  tab: MobileTerminalTabAgentIdentity
): string | null {
  const status = tab.agentStatus
  const hookAgent = agentTypeToIconAgent(status?.agentType)
  return resolveTabAgentFromSignalSnapshot({
    title: tab.title,
    hookAgent: status?.state === 'done' ? null : hookAgent,
    focusedCompletedHookAgent: status?.state === 'done' ? hookAgent : null,
    launchAgent: tab.launchAgent ?? undefined
  })
}

export function getMobileSessionTabTitle(
  tab: MobileSessionTab,
  agentHostId?: string | null
): string {
  if (tab.type === 'browser') {
    const title = tab.title.trim()
    if (title && !isBlankBrowserUrl(title)) {
      return title
    }
    if (isBlankBrowserUrl(tab.url)) {
      return 'New Browser'
    }
    return 'Browser'
  }
  if (tab.type === 'markdown') {
    return tab.title || 'Markdown'
  }
  if (tab.type === 'file') {
    return tab.title || 'File'
  }
  if (tab.type === 'agent-session') {
    if (tab.title) {
      return tab.title
    }
    const chat = tab.chatProvider === true ? mobileChatIdentityOf(tab) : null
    if (!chat) {
      return 'Chat'
    }
    const pluginName = chat.engine ? mobilePluginAgentName(chat.engine, agentHostId) : null
    return mobileChatIdentityText(chat, pluginName)
  }
  // Why: strip the leading agent status glyph (✳ etc.) once the tab shows the
  // provider icon. Mobile falls back for glyph-only titles because iOS can
  // render the bare status glyph as a stray colored box beside the icon.
  if (resolveMobileTerminalTabAgentId(tab)) {
    return stripLeadingAgentTitleDecorationOrEmpty(tab.title) || 'Terminal'
  }
  return tab.title || 'Terminal'
}
