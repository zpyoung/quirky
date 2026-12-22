import {
  missingPluginChatViewReason,
  type PluginChatViewListing
} from '@/lib/plugin-chat-view-directory'
import type { PluginChatViewReason } from '@/lib/plugin-chat-view-reason'
import type { ChatViewChoice } from '../../../../shared/plugins/plugin-approval'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import type { PluginChatViewListEntry } from '../../../../shared/plugins/plugin-chat-view'

export type ReadyPluginChatView = Extract<PluginChatViewListEntry, { state: 'ready' }>

/** A failure this window saw for a view main offered. */
export type PluginChatViewProblem = {
  reason: 'crashed' | 'load-error' | 'contract-unsupported'
  detail: string
}

export type PluginChatViewNoticeState = {
  viewKey: string
  /** Null when nothing still knows whose view was wanted. */
  pluginName: string | null
  /** Null when the list has no such view. */
  entry: PluginChatViewListEntry | null
  reason: PluginChatViewReason
  detail?: string
}

/** A null view is the built-in one; a notice says why a wanted view isn't drawn. */
export type PluginChatViewSelection = {
  view: ReadyPluginChatView | null
  notice: PluginChatViewNoticeState | null
}

export const BUILT_IN_CHAT_SELECTION: PluginChatViewSelection = { view: null, notice: null }

/** Why a wanted view the list doesn't have is worth a notice, if it is. */
function absenceReason(
  listing: PluginChatViewListing,
  chosen: ChatViewChoice | undefined,
  agent: string
): 'removed' | 'unchecked' | 'recovery' | null {
  // Only a plugin's own agent can have a default view.
  const mayHaveDefault = isPluginAgentId(agent)
  if (listing === 'recovery') {
    return chosen !== undefined || mayHaveDefault ? 'recovery' : null
  }
  if (chosen !== undefined) {
    return missingPluginChatViewReason(listing)
  }
  return listing === 'unread' && mayHaveDefault ? 'unchecked' : null
}

function builtInWith(
  entry: PluginChatViewListEntry,
  reason: PluginChatViewReason,
  detail?: string
): PluginChatViewSelection {
  const { viewKey, pluginName } = entry
  return { view: null, notice: { viewKey, pluginName, entry, reason, detail } }
}

/** Which view draws a chat: its own menu choice, then the setting for its current agent, then the
 *  view that defaults to that agent. The first of those that exists decides. */
export function selectPluginChatView(input: {
  views: readonly PluginChatViewListEntry[]
  agent: string
  choice: ChatViewChoice | undefined
  agentSetting: ChatViewChoice | undefined
  listing: PluginChatViewListing
  nameFor(viewKey: string): string | null
  problemFor(view: ReadyPluginChatView): PluginChatViewProblem | null
}): PluginChatViewSelection {
  const { views, agent, choice, agentSetting, listing, nameFor, problemFor } = input
  const chosen = choice ?? agentSetting
  if (chosen === 'builtin') {
    return BUILT_IN_CHAT_SELECTION
  }
  const entry = chosen
    ? views.find((view) => view.viewKey === chosen)
    : views.find((view) => view.defaultFor.includes(agent))
  if (!entry) {
    const reason = absenceReason(listing, chosen, agent)
    if (!reason) {
      return BUILT_IN_CHAT_SELECTION
    }
    const viewKey = chosen ?? ''
    const pluginName = chosen ? nameFor(chosen) : null
    return { view: null, notice: { viewKey, pluginName, entry: null, reason } }
  }
  if (entry.state === 'unavailable') {
    // A default nobody chose stays quiet once declined, or while its plugin is off.
    const quiet =
      chosen === undefined && (entry.reason === 'declined' || entry.reason === 'plugin-off')
    return quiet ? BUILT_IN_CHAT_SELECTION : builtInWith(entry, entry.reason)
  }
  const problem = problemFor(entry)
  return problem
    ? builtInWith(entry, problem.reason, problem.detail)
    : { view: entry, notice: null }
}
