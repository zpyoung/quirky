import { useEffect, useState, useSyncExternalStore } from 'react'
import { usePluginChatViews } from '@/lib/plugin-chat-view-directory'
import { pluginChatViewOwnerName } from '@/lib/plugin-chat-view-name-memory'
import {
  setPluginChatViewChoice,
  usePluginChatViewChoice
} from '@/lib/plugin-chat-view-session-choice'
import { useAppStore } from '@/store'
import type { AgentType } from '../../../../shared/agent-status-types'
import type { ChatViewChoice } from '../../../../shared/plugins/plugin-approval'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import { isLocalChatViewOverridden, subscribeLocalChatViewOverride } from './chat-view-registry'
import {
  forgetPluginChatViewDismissals,
  isPluginChatViewNoticeDismissed,
  pluginChatViewProblem,
  retryPluginChatView,
  usePluginChatViewFailures
} from './plugin-chat-view-failures'
import {
  BUILT_IN_CHAT_SELECTION,
  selectPluginChatView,
  type ReadyPluginChatView
} from './plugin-chat-view-selection'

/**
 * Which plugin view, if any, draws one chat, and what the slot shows around it. `eligible` is false
 * wherever only the built-in view runs.
 */
export function usePluginChatView(input: {
  eligible: boolean
  sessionId: string
  tabAgent: AgentType
}) {
  const { eligible, sessionId, tabAgent } = input
  const directory = usePluginChatViews()
  const overridden = useSyncExternalStore(
    subscribeLocalChatViewOverride,
    isLocalChatViewOverridden,
    isLocalChatViewOverridden
  )
  const [live, setLive] = useState<{ sessionId: string; agent: AgentType } | null>(null)
  const agent = live?.sessionId === sessionId ? live.agent : tabAgent
  const choice = usePluginChatViewChoice(sessionId)
  const agentSetting = useAppStore((state) => state.settings?.chatViewByAgent?.[agent])
  const settingNamesView = useAppStore((state) =>
    Object.values(state.settings?.chatViewByAgent ?? {}).some((value) => value !== 'builtin')
  )
  usePluginChatViewFailures()

  const active = eligible && !overridden
  const selection = active
    ? selectPluginChatView({
        views: directory.views,
        agent,
        choice,
        agentSetting,
        listing: directory.listing,
        nameFor: (viewKey) => pluginChatViewOwnerName(viewKey, directory.views),
        problemFor: (view) => pluginChatViewProblem(sessionId, view)
      })
    : BUILT_IN_CHAT_SELECTION
  const { notice } = selection
  const choosable = active
    ? directory.views.filter((entry): entry is ReadyPluginChatView => entry.state === 'ready')
    : []
  const wanted = choice ?? agentSetting
  const drawn = selection.view !== null
  useEffect(() => {
    if (drawn) {
      forgetPluginChatViewDismissals(sessionId)
    }
  }, [drawn, sessionId])
  return {
    view: selection.view,
    notice: notice && !isPluginChatViewNoticeDismissed(sessionId, notice) ? notice : null,
    /** A chat that may be a plugin view's waits for the list rather than flash the built-in one. */
    waiting:
      active &&
      directory.listing === 'loading' &&
      (wanted === undefined ? isPluginAgentId(agent) : wanted !== 'builtin'),
    agent,
    /** Set while the chat's current agent has to be followed. */
    watchAgent: active && (directory.views.length > 0 || settingNamesView) ? setLive : null,
    choosable,
    /** A chat with a choice of its own keeps the menu, so it can always go back to built-in. */
    hasMenu: active && (choosable.length > 0 || choice !== undefined),
    choose: (next: ChatViewChoice) => {
      if (next !== 'builtin') {
        const entry = directory.views.find((view) => view.viewKey === next)
        retryPluginChatView(
          sessionId,
          next,
          entry?.state === 'ready' ? entry.view.entryUrl : undefined
        )
      }
      setPluginChatViewChoice(sessionId, next)
    }
  }
}
