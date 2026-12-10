import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { tabSelectionKey } from '@/store/slices/tabs/moved-tab-selection'
import { mirrorWebRuntimeTabMove } from '@/components/tab-bar/web-runtime-tab-move-mirror'
import { dropTabThroughLayoutOwner } from '@/components/tab-group/tab-group-layout-owner-commands'
import { requestNativeChatComposerFocus } from '@/components/native-chat/use-native-chat-composer-reveal-focus'
import { openStructuredAgentSessionProvisionalTab } from '@/lib/structured-agent-session-launch-surface'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/structured-agent-session-host-capability'
import { forkStructuredAgentSession } from '@/runtime/structured-agent-session-v1-chat-client'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { completedChatResponses } from '../../../../../shared/agent-session-fork-boundary'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import { AGENT_SESSION_COMPLETED_FORK_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import { QUIRKY_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/layout-owner-switch'
import type {
  AgentSessionCompletedFork,
  AgentSessionForkFailure
} from '../../../../../shared/rpc-contract/structured-agent-session-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'

export function forkFailureWords(reason: AgentSessionForkFailure): string {
  switch (reason) {
    case 'unsupported':
      return translate('components.chat.header.forkUnsupported', "This agent can't fork a chat.")
    case 'busy':
      return translate('components.chat.header.forkBusy', 'Wait for the turn to finish, then fork.')
    case 'no-response':
      return translate(
        'components.chat.fork.noResponse',
        'Fork is available after the first finished reply.'
      )
    case 'original-unavailable':
      return translate(
        'components.chat.fork.originalUnavailable',
        'The original response is no longer available to fork.'
      )
    case 'unconfirmed':
      return translate(
        'components.chat.fork.unconfirmed',
        'Could not confirm the fork. Check your chat tabs before trying again.'
      )
    case 'failed':
      return translate('components.chat.header.forkFailed', 'Could not fork this chat.')
  }
}

export type ChatForkActions = {
  supported: boolean
  unavailable: string | null
  latest: string | undefined
  responses: ReadonlyMap<string, number>
  pending: boolean
  openingDraft?: string
  run: (
    input: AgentSessionCompletedFork,
    report?: (message: string) => void,
    draft?: string
  ) => Promise<boolean>
}

// An opening fork belongs to the source chat, even if its view is released and mounted again.
const openingForks = new Map<string, { draft: string | undefined }>()
const forkListeners = new Set<() => void>()
function subscribeToOpeningForks(listener: () => void): () => void {
  forkListeners.add(listener)
  return () => {
    forkListeners.delete(listener)
  }
}

function placeSideChat(worktreeId: string, sourceTabId: string, forkTabId: string): void {
  const state = useAppStore.getState()
  const source = state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === sourceTabId)
  if (!source) {
    return
  }
  const groupId = source.groupId
  if (
    !QUIRKY_LAYOUT_OWNER_IS_MAIN ||
    !dropTabThroughLayoutOwner(worktreeId, {
      kind: 'split',
      tabId: forkTabId,
      groupId,
      direction: 'right'
    })
  ) {
    if (state.dropUnifiedTab(forkTabId, { groupId, splitDirection: 'right' })) {
      mirrorWebRuntimeTabMove({
        kind: 'split',
        worktreeId,
        tabId: forkTabId,
        targetGroupId: groupId,
        splitDirection: 'right'
      })
    } else {
      state.activateTab(forkTabId, { worktreeId })
    }
  }
  requestNativeChatComposerFocus(forkTabId)
}

export function useChatFork({
  target,
  sessionId,
  tabId,
  worktreeId,
  items,
  working,
  fence,
  onForked
}: {
  target: RuntimeClientTarget
  sessionId: string
  tabId: string
  worktreeId: string | null
  items: readonly AgentJournalRenderItem[]
  working: boolean
  fence: number | null
  onForked: (sessionId: string, agent?: string) => void
}): ChatForkActions {
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_COMPLETED_FORK_RUNTIME_CAPABILITY
  )
  const supported = capability === 'supported'
  const responses = useMemo(() => completedChatResponses(items, working), [items, working])
  let latest: string | undefined
  for (const id of responses.keys()) {
    latest = id
  }
  const unavailable =
    capability === 'unsupported'
      ? translate(
          'components.chat.fork.updateHost',
          'Update the host to fork from a finished response.'
        )
      : !supported || fence === null
        ? translate('components.chat.fork.notReady', 'Fork is not ready yet.')
        : null
  const key = `${structuredAgentSessionHostKey(target)}:${sessionId}`
  const opening = useSyncExternalStore(subscribeToOpeningForks, () => openingForks.get(key))
  const run = useCallback(
    async (
      input: AgentSessionCompletedFork,
      report: (message: string) => void = toast.error,
      draft?: string
    ) => {
      if (unavailable || fence === null) {
        report(unavailable ?? forkFailureWords('failed'))
        return false
      }
      if (openingForks.has(key)) {
        report(translate('components.chat.fork.opening', 'Forking this chat…'))
        return false
      }
      const throughItemId = input.throughItemId ?? latest
      if (!throughItemId || !responses.has(throughItemId)) {
        report(forkFailureWords(working ? 'busy' : 'no-response'))
        return false
      }
      const side = input.sideQuestion !== undefined
      const title = side ? translate('components.chat.fork.sideChat', 'Side chat') : undefined
      const initial = useAppStore.getState()
      const selection = (state: typeof initial) =>
        worktreeId === null ? '' : tabSelectionKey(state, worktreeId)
      const startSelection = selection(initial)
      let mayPlace = initial.activeWorktreeId === worktreeId
      const stopWatching = side
        ? useAppStore.subscribe((state) => {
            if (state.activeWorktreeId !== worktreeId || selection(state) !== startSelection) {
              mayPlace = false
            }
          })
        : undefined
      openingForks.set(key, { draft })
      forkListeners.forEach((listener) => listener())
      try {
        const result = await forkStructuredAgentSession(
          target,
          sessionId,
          {
            completed: { ...input, throughItemId },
            ...(title ? { title } : {})
          },
          fence
        )
        if (!result.ok) {
          report(forkFailureWords(result.reason))
          return false
        }
        if (!side) {
          onForked(result.sessionId, result.agent)
          return true
        }
        if (input.sideQuestion && result.questionAccepted !== true) {
          report(
            result.questionAccepted === false
              ? translate(
                  'components.chat.fork.questionRefused',
                  'The side chat did not send the question. Check its queue before trying again.'
                )
              : translate(
                  'components.chat.fork.questionUnconfirmed',
                  'Check the side chat before sending the question again.'
                )
          )
          return false
        }
        if (
          mayPlace &&
          worktreeId &&
          typeof result.agent === 'string' &&
          isTuiAgent(result.agent)
        ) {
          stopWatching?.()
          const tab = openStructuredAgentSessionProvisionalTab({
            worktreeId,
            executionHostId: executionHostIdForStructuredTarget(target),
            sessionId: result.sessionId,
            agent: result.agent,
            afterTabId: tabId,
            activate: false,
            label: title
          })
          placeSideChat(worktreeId, tabId, tab.id)
        }
        return true
      } finally {
        stopWatching?.()
        openingForks.delete(key)
        forkListeners.forEach((listener) => listener())
      }
    },
    [
      fence,
      key,
      latest,
      onForked,
      responses,
      sessionId,
      tabId,
      target,
      unavailable,
      working,
      worktreeId
    ]
  )
  return useMemo(
    () => ({
      supported,
      unavailable,
      latest,
      responses,
      pending: opening !== undefined,
      ...(opening?.draft === undefined ? {} : { openingDraft: opening.draft }),
      run
    }),
    [supported, unavailable, latest, responses, opening, run]
  )
}
