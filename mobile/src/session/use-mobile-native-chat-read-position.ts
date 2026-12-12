import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { AppState, Platform, type NativeScrollEvent, type ViewToken } from 'react-native'
import type { AgentSessionReadPositionReply } from '../../../src/shared/agent-session-read-position'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import {
  NO_NATIVE_CHAT_UNREAD_ANCHOR,
  NativeChatReadTracker,
  nativeChatReadRepliesFromMessages,
  nativeChatRepliesSeen,
  nativeChatUnreadItemId,
  type NativeChatReadWindow,
  type NativeChatUnreadAnchor
} from '../../../src/shared/native-chat-read-tracker'
import {
  markMobileAgentSessionRead,
  readMobileAgentSessionReadPosition
} from './mobile-agent-session-read-position'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { mobileNativeChatRowEndsOnScreen } from './MobileNativeChatScrollHold'
import {
  MOBILE_NATIVE_CHAT_READ_TAIL_SLOP,
  mobileNativeChatRowsEndingInView
} from './mobile-native-chat-read-ends'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

/** The chat whose host keeps read positions, in its live journal epoch. */
export type MobileNativeChatReadPositionSource = MobileNativeChatVisualSource & { epoch: string }

export type MobileNativeChatReadPosition = {
  /** The reply the unread line sits above for this visit, or null. */
  unreadItemId: string | null
  /** Every scroll of the list: the page looks at what is on screen, a native list at its end. */
  onScroll: (event: NativeScrollEvent) => void
  /** Native list: the rows it reports in view. */
  onViewableItemsChanged: (info: { viewableItems: ViewToken[] }) => void
}

/** Any row a pixel in view counts; whether its end shows is decided from the rows after it. */
export const MOBILE_NATIVE_CHAT_READ_VIEWABILITY = { itemVisiblePercentThreshold: 1 } as const

function appInForeground(): boolean {
  if (Platform.OS === 'web') {
    return typeof document === 'undefined' || document.visibilityState === 'visible'
  }
  return AppState.currentState === 'active'
}

const NONE: MobileNativeChatReadPosition['onScroll'] = () => {}

/**
 * The owner's last seen reply on the phone, as desktop's `useChatReadPosition` keeps it. Reads the
 * owning host's saved place when the chat opens and only then writes; advances it as the reader,
 * in the foreground with the transcript shown, brings each settled reply's end into view. Sends
 * what waits when the app leaves the foreground or the chat closes, and drops it when the journal
 * epoch is replaced or the host stops offering read positions. A read that fails is asked again
 * when the client reconnects, for the same session and epoch only. Without a source (an older
 * host, or no live chat) it draws no line and writes nothing.
 */
export function useMobileNativeChatReadPosition({
  source,
  messages,
  rows,
  rowKeyOf,
  hasMore,
  hidden,
  listRef
}: {
  source: MobileNativeChatReadPositionSource | null | undefined
  /** The chat's projected transcript, which places each reply in the journal. */
  messages: readonly NativeChatMessage[]
  /** The rows the list draws, in order. */
  rows: readonly NativeChatMessage[]
  rowKeyOf: (message: NativeChatMessage) => string
  hasMore: boolean
  /** The transcript is covered, as by the terminal it sits over. */
  hidden: boolean
  listRef: RefObject<MobileNativeChatListHandle | null>
}): MobileNativeChatReadPosition {
  const [anchor, setAnchor] = useState<NativeChatUnreadAnchor>(NO_NATIVE_CHAT_UNREAD_ANCHOR)
  const tracker = useRef<NativeChatReadTracker | null>(null)
  const replies = useMemo(() => nativeChatReadRepliesFromMessages(messages), [messages])
  const readWindow = useMemo<NativeChatReadWindow>(
    () => ({ replies, complete: !hasMore }),
    [hasMore, replies]
  )
  const rowIndexByKey = useMemo(
    () => new Map(rows.map((row, index) => [rowKeyOf(row), index])),
    [rows, rowKeyOf]
  )
  const latest = useRef({ readWindow, rows, rowKeyOf, rowIndexByKey, hidden })
  useLayoutEffect(() => {
    latest.current = { readWindow, rows, rowKeyOf, rowIndexByKey, hidden }
  }, [readWindow, rows, rowKeyOf, rowIndexByKey, hidden])
  // by key: a prepend shifts every index, and a row newly at an old index is not yet in view
  const viewable = useRef<string[]>([])
  const atTail = useRef(true)

  const look = useCallback((): void => {
    const current = tracker.current
    if (!current) {
      return
    }
    const {
      readWindow: shown,
      rows: drawn,
      rowKeyOf: keyOf,
      rowIndexByKey: indexOf,
      hidden: covered
    } = latest.current
    const foreground = !covered && appInForeground()
    const replyIds = new Set(shown.replies.map((reply) => reply.itemId))
    if (Platform.OS === 'web') {
      const scroller = listRef.current?.getScrollableNode()
      if (!scroller) {
        return
      }
      const keyed = new Map(
        drawn.flatMap((row) => (replyIds.has(row.id) ? [[keyOf(row), row.id] as const] : []))
      )
      const { view, ends } = mobileNativeChatRowEndsOnScreen(scroller)
      current.see(
        nativeChatRepliesSeen(
          foreground,
          view,
          ends.flatMap(({ key, bottom }) => {
            const itemId = keyed.get(key)
            return itemId === undefined ? [] : [{ itemId, bottom }]
          })
        )
      )
      return
    }
    if (!foreground) {
      return
    }
    const inView = viewable.current.flatMap((key) => indexOf.get(key) ?? [])
    current.see(
      mobileNativeChatRowsEndingInView(inView, atTail.current).flatMap((index) => {
        const id = drawn[index]?.id
        return id !== undefined && replyIds.has(id) ? [id] : []
      })
    )
  }, [listRef])

  const scope = source ? `${source.sessionId}\0${source.epoch}` : null
  const sourceRef = useRef(source)
  useLayoutEffect(() => {
    sourceRef.current = source
  }, [source])
  useEffect(() => {
    const opening = sourceRef.current
    if (!opening) {
      return
    }
    const { client, sessionId, epoch } = opening
    let open = true
    let reading = false
    const begin = (opened: AgentSessionReadPositionReply): void => {
      if (!open) {
        return
      }
      const next = new NativeChatReadTracker({
        epoch,
        opened,
        write: (position) => markMobileAgentSessionRead(client, sessionId, position),
        onAnchor: setAnchor
      })
      tracker.current = next
      next.setWindow(latest.current.readWindow)
      look()
    }
    const read = (): void => {
      if (reading || tracker.current) {
        return
      }
      reading = true
      void readMobileAgentSessionReadPosition(client, sessionId)
        .then(begin, () => {
          // no line and no writes until a reconnect lets the host be asked again
        })
        .finally(() => {
          reading = false
        })
    }
    read()
    const connection = client.onStateChange((state) => {
      if (state !== 'connected' || !open) {
        return
      }
      if (tracker.current) {
        tracker.current.flush()
      } else {
        read()
      }
    })
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        look()
      } else {
        tracker.current?.flush()
      }
    })
    return () => {
      open = false
      appState.remove()
      connection()
      const next = sourceRef.current
      // what waits belongs to the old epoch, or to a host that no longer takes it
      if (
        !next ||
        (next.client === client && next.sessionId === sessionId && next.epoch !== epoch)
      ) {
        tracker.current?.discard()
      } else {
        tracker.current?.close()
      }
      tracker.current = null
      setAnchor(NO_NATIVE_CHAT_UNREAD_ANCHOR)
    }
  }, [scope, look])

  useEffect(() => {
    tracker.current?.setWindow(readWindow)
    look()
  }, [readWindow, hidden, look])

  const onScroll = useCallback(
    (event: NativeScrollEvent): void => {
      const { contentOffset, contentSize, layoutMeasurement } = event
      atTail.current =
        contentSize.height - (contentOffset.y + layoutMeasurement.height) <=
        MOBILE_NATIVE_CHAT_READ_TAIL_SLOP
      look()
    },
    [look]
  )
  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken[] }): void => {
      viewable.current = viewableItems.map((token) => token.key)
      look()
    },
    [look]
  )
  return {
    unreadItemId: nativeChatUnreadItemId(anchor),
    onScroll: source ? onScroll : NONE,
    onViewableItemsChanged
  }
}
