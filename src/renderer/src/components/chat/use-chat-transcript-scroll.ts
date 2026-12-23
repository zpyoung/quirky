import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import {
  getStructuredAgentSessionPendingSends,
  subscribeToStructuredAgentSessionPendingSends
} from '../native-chat/structured-agent-session-pending-sends'
import {
  readChatReadingPosition,
  saveChatReadingPosition,
  type ChatReadingPosition
} from '../native-chat/native-chat-reading-position-store'

const NEAR_BOTTOM_PX = 64

function isNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX
}

function currentReadingPosition(element: HTMLElement): ChatReadingPosition | null {
  if (isNearBottom(element)) {
    return { atBottom: true }
  }
  const viewportTop = element.getBoundingClientRect().top
  for (const item of element.querySelectorAll<HTMLElement>('[data-chat-reply-item]')) {
    const { top, bottom } = item.getBoundingClientRect()
    const anchorItemId = item.dataset.chatReplyItem
    if (bottom > viewportTop && anchorItemId) {
      return { atBottom: false, anchorItemId, offsetPx: top - viewportTop }
    }
  }
  return null
}

/**
 * Where a chat's transcript is scrolled: pinned to the bottom until the reader scrolls up,
 * following again when this client sends, kept in place as older rows arrive, and restored per chat.
 * `loadOlder` is the reader's paging; a caller that pages another way calls `holdPlace` first.
 */
export function useChatTranscriptScroll({
  scroller,
  sessionId,
  status,
  journalItems,
  olderHistoryGeneration,
  loadOlder
}: {
  scroller: RefObject<HTMLDivElement | null>
  sessionId: string
  status: string
  journalItems: readonly AgentJournalRenderItem[]
  olderHistoryGeneration: number
  loadOlder: () => Promise<unknown>
}): {
  column: RefObject<HTMLDivElement | null>
  onScroll: () => void
  holdPlace: () => void
  loadOlder: () => void
} {
  const stuckToBottom = useRef(true)
  const lastScrollTop = useRef(0)
  const scrollSession = useRef(sessionId)
  const heightBelowTop = useRef<number | null>(null)
  const readingPositionRestoredFor = useRef<string | null>(null)
  const lastReadingPosition = useRef<{
    sessionId: string
    position: ChatReadingPosition
  } | null>(null)
  const rememberReadingPosition = useCallback(() => {
    const element = scroller.current
    if (!element || readingPositionRestoredFor.current !== sessionId) {
      return
    }
    const position = currentReadingPosition(element)
    if (position) {
      lastReadingPosition.current = { sessionId, position }
      saveChatReadingPosition(sessionId, position)
    }
  }, [scroller, sessionId])
  const onScroll = useCallback(() => {
    const element = scroller.current
    if (element) {
      if (isNearBottom(element)) {
        stuckToBottom.current = true
      } else if (element.scrollTop < lastScrollTop.current) {
        stuckToBottom.current = false
      }
      lastScrollTop.current = element.scrollTop
      rememberReadingPosition()
    }
  }, [rememberReadingPosition, scroller])
  const column = useRef<HTMLDivElement | null>(null)
  const pinToBottom = useCallback(() => {
    const element = scroller.current
    if (element && stuckToBottom.current && !element.closest('[inert]')) {
      element.scrollTop = element.scrollHeight
      lastScrollTop.current = element.scrollTop
    }
  }, [scroller])
  useLayoutEffect(() => {
    if (scrollSession.current !== sessionId) {
      scrollSession.current = sessionId
      stuckToBottom.current = true
    }
    let previousSends = getStructuredAgentSessionPendingSends(sessionId)
    return subscribeToStructuredAgentSessionPendingSends(sessionId, () => {
      const pending = getStructuredAgentSessionPendingSends(sessionId)
      const hasNewSend = pending.some(
        (entry) => !previousSends.some((prior) => prior.clientMessageId === entry.clientMessageId)
      )
      previousSends = pending
      if (hasNewSend) {
        stuckToBottom.current = true
        pinToBottom()
      }
    })
  }, [pinToBottom, sessionId])
  useLayoutEffect(() => pinToBottom(), [journalItems, pinToBottom, sessionId])
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || status !== 'ready' || readingPositionRestoredFor.current === sessionId) {
      return
    }
    readingPositionRestoredFor.current = sessionId
    const saved = readChatReadingPosition(sessionId)
    if (saved === null || saved.atBottom) {
      return
    }
    const anchor = element.querySelector<HTMLElement>(
      `[data-chat-reply-item="${CSS.escape(saved.anchorItemId)}"]`
    )
    if (!anchor) {
      return
    }
    const drift =
      anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offsetPx
    element.scrollTop += drift
    lastScrollTop.current = element.scrollTop
    stuckToBottom.current = isNearBottom(element)
  }, [status, journalItems, scroller, sessionId])
  useEffect(
    () => () => {
      const element = scroller.current
      const live = element?.isConnected ? currentReadingPosition(element) : null
      const last = lastReadingPosition.current
      const position = live ?? (last?.sessionId === sessionId ? last.position : null)
      if (position && readingPositionRestoredFor.current === sessionId) {
        saveChatReadingPosition(sessionId, position)
      }
    },
    [scroller, sessionId]
  )
  useEffect(() => {
    const content = column.current
    const viewport = scroller.current
    if (!content || !viewport || typeof ResizeObserver === 'undefined') {
      return
    }
    // content also grows after it mounts, such as an inline visual reporting its height
    const observer = new ResizeObserver(() => pinToBottom())
    observer.observe(content)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [pinToBottom, scroller])
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && heightBelowTop.current !== null) {
      element.scrollTop = element.scrollHeight - heightBelowTop.current
      lastScrollTop.current = element.scrollTop
      heightBelowTop.current = null
    }
  }, [olderHistoryGeneration, scroller])
  const holdPlace = useCallback(() => {
    const element = scroller.current
    if (element) {
      heightBelowTop.current = element.scrollHeight - element.scrollTop
    }
  }, [scroller])
  return {
    column,
    onScroll,
    holdPlace,
    loadOlder: () => {
      holdPlace()
      void loadOlder()
    }
  }
}
