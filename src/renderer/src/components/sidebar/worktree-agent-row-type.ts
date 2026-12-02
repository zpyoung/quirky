import type { AgentStatusEntry, AgentType } from '../../../../shared/agent-status-types'
import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import { resolveCompatibleAgentTypeForOwner } from '../../../../shared/agent-title-owner'
import {
  chatIdentity,
  chatIdentityLabel,
  type ChatIdentity
} from '../../../../shared/chat-provider'
import { formatAgentTypeLabel } from '../../../../shared/agent-type-label'
import { resolveAgentTypeFromTerminalTitle } from './worktree-title-derived-agent-rows'

/**
 * Resolves the sidebar row agent type, prioritizing launch agent configuration
 * and normalizing compatible agent kinds.
 */
export function resolveRowAgentType(entry: AgentStatusEntry, tab?: TerminalTab | null): AgentType {
  const launchOwner = { ownerIsLaunch: Boolean(tab?.launchAgent) }
  const entryAgentType = resolveCompatibleAgentTypeForOwner(
    entry.agentType,
    tab?.launchAgent,
    launchOwner
  )
  if (entryAgentType && entryAgentType !== 'unknown') {
    return entryAgentType
  }
  return (
    resolveAgentTypeFromTerminalTitle(
      entry.terminalTitle ?? tab?.title,
      tab?.launchAgent,
      launchOwner
    ) ??
    tab?.launchAgent ??
    entryAgentType ??
    'unknown'
  )
}

/** What a status row shows as its agent: a chat reads as Chat on its engine, anything else as its agent type. */
export type RowAgentIdentity = ChatIdentity | AgentType

export function isChatRowAgentIdentity(identity: RowAgentIdentity): identity is ChatIdentity {
  return typeof identity !== 'string'
}

/**
 * Same engine as `resolveRowAgentType`, which keeps naming the agent for every reader that
 * branches on it; this adds the Chat reading for rows backed by a structured chat.
 */
export function resolveRowAgentIdentity(
  entry: AgentStatusEntry,
  tab?: TerminalTab | null,
  /** The type a row already resolved, so a reader holding a built row does not resolve it twice. */
  resolvedAgentType?: AgentType
): RowAgentIdentity {
  const agentType = resolvedAgentType ?? resolveRowAgentType(entry, tab)
  if (entry.chatProvider === true && agentType !== 'unknown') {
    return chatIdentity(agentType, entry.model)
  }
  return agentType
}

/** The same reading for a dashboard card, which carries the entry's chat marker and model flat. */
export function resolveCardAgentIdentity(card: {
  agentType: AgentType
  chatProvider?: true
  model?: string
}): RowAgentIdentity {
  return card.chatProvider === true && card.agentType !== 'unknown'
    ? chatIdentity(card.agentType, card.model)
    : card.agentType
}

export function rowAgentIdentityLabel(identity: RowAgentIdentity): string {
  return isChatRowAgentIdentity(identity)
    ? chatIdentityLabel(identity)
    : formatAgentTypeLabel(identity)
}

/** Rows that share a key draw one icon in a collapsed status cluster. */
export function rowAgentIdentityKey(identity: RowAgentIdentity): string {
  return isChatRowAgentIdentity(identity) ? `chat:${identity.engine}` : identity
}
