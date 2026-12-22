import type { ChatViewChoice } from '../../../../shared/plugins/plugin-approval'
import type {
  PluginChatViewListEntry,
  PluginChatViewUnavailableReason
} from '../../../../shared/plugins/plugin-chat-view'

export type ReadyPluginChatView = Extract<PluginChatViewListEntry, { state: 'ready' }>

/** A failure this window saw for a view main offered. */
export type PluginChatViewProblem = {
  reason: 'crashed' | 'load-error' | 'contract-unsupported'
  detail: string
}

export type PluginChatViewNoticeReason =
  | PluginChatViewUnavailableReason
  | PluginChatViewProblem['reason']

export type PluginChatViewNoticeState = {
  entry: PluginChatViewListEntry
  reason: PluginChatViewNoticeReason
  detail?: string
}

/** A null view is the built-in one; a notice says why a wanted view isn't drawn. */
export type PluginChatViewSelection = {
  view: ReadyPluginChatView | null
  notice: PluginChatViewNoticeState | null
}

export const BUILT_IN_CHAT_SELECTION: PluginChatViewSelection = { view: null, notice: null }

/** Which view draws a chat: its own menu choice, then the setting for its current agent, then the
 *  view that defaults to that agent. The first of those that exists decides. */
export function selectPluginChatView(input: {
  views: readonly PluginChatViewListEntry[]
  agent: string
  choice: ChatViewChoice | undefined
  agentSetting: ChatViewChoice | undefined
  problemFor(view: ReadyPluginChatView): PluginChatViewProblem | null
}): PluginChatViewSelection {
  const { views, agent, choice, agentSetting, problemFor } = input
  const chosen = choice ?? agentSetting
  if (chosen === 'builtin') {
    return BUILT_IN_CHAT_SELECTION
  }
  const entry = chosen
    ? views.find((view) => view.viewKey === chosen)
    : views.find((view) => view.defaultFor.includes(agent))
  if (!entry) {
    return BUILT_IN_CHAT_SELECTION
  }
  if (entry.state === 'unavailable') {
    // A default nobody chose stays quiet once declined, or while its plugin is off.
    const quiet =
      chosen === undefined && (entry.reason === 'declined' || entry.reason === 'plugin-off')
    return { view: null, notice: quiet ? null : { entry, reason: entry.reason } }
  }
  const problem = problemFor(entry)
  return problem ? { view: null, notice: { entry, ...problem } } : { view: entry, notice: null }
}
