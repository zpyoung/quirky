import { defaultAgentChatLabel } from '../../shared/agent-session-chat-label'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { RuntimeMobileSessionTabsSnapshot } from '../../shared/runtime-types'

type TitledRecord = Pick<AgentSessionRecord, 'conversationName' | 'peerOf' | 'provider'> & {
  location: Pick<AgentSessionRecord['location'], 'workspaceId'>
}

/** The name a structured tab in `workspaceId` shows: a consult peer says whose chat it serves. */
export function structuredConversationTabName(
  sessionId: string,
  workspaceId: string,
  getRecord: (sessionId: string) => TitledRecord | null | undefined
): string | null {
  const record = getRecord(sessionId)
  if (record?.location.workspaceId !== workspaceId) {
    return null
  }
  if (!record.peerOf) {
    return record.conversationName ?? null
  }
  const lead = getRecord(record.peerOf.leadSessionId)
  const leadName = lead?.conversationName ?? (lead ? defaultAgentChatLabel(lead.provider) : null)
  return leadName ? `${record.peerOf.peer.name} (peer of ${leadName})` : record.peerOf.peer.name
}

/** Project the one durable conversation name onto each structured tab's display title. */
export function titleStructuredConversationTabs(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  nameFor: (sessionId: string) => string | null | undefined
): RuntimeMobileSessionTabsSnapshot {
  let changed = false
  const tabs = snapshot.tabs.map((tab) => {
    if (tab.type !== 'agent-session') {
      return tab
    }
    const title = nameFor(tab.sessionId) ?? defaultAgentChatLabel(tab.agent)
    if (tab.title === title) {
      return tab
    }
    changed = true
    return { ...tab, title }
  })
  return changed ? { ...snapshot, tabs } : snapshot
}

/** A changed title must cross the renderer's snapshot-version fence. */
export function retitleStructuredConversationTab(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  sessionId: string,
  name: string | null | undefined
): RuntimeMobileSessionTabsSnapshot | null {
  let changed = false
  const tabs = snapshot.tabs.map((tab) => {
    if (tab.type !== 'agent-session' || tab.sessionId !== sessionId) {
      return tab
    }
    const title = name ?? defaultAgentChatLabel(tab.agent)
    if (tab.title === title) {
      return tab
    }
    changed = true
    return { ...tab, title }
  })
  return changed ? { ...snapshot, tabs, snapshotVersion: snapshot.snapshotVersion + 1 } : null
}
