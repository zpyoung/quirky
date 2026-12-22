import { useEffect, useLayoutEffect, useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import type { ChatTimelineProps } from '../../../../packages/plugin-sdk/chat-view'
import { attachmentPairingRevision } from '../chat/chat-attachment-reader'
import { ChatMediaGalleryProvider } from '../chat/ChatMediaGallery'
import { WithChatDeliveryError } from '../chat/turn/chat-delivery-error'
import { ChatTranscript } from '../chat/ChatTranscript'
import { useAgentsCardsOnScreen } from '../chat/turn/use-agents-cards-on-screen'
import { useChatTranscriptScroll } from '../chat/use-chat-transcript-scroll'
import { useChatViewKitSlice } from './chat-view-kit-store'
import { ChatViewKitPieceEnv } from './ChatViewKitPieceEnv'
import { ChatViewTimelineItem } from './ChatViewTimelineItem'
import { ChatViewTurns } from './ChatViewTurns'

export function ChatViewTimeline({ items, renderItem }: ChatTimelineProps): React.JSX.Element {
  const session = useChatViewKitSlice('session')
  const held = useChatViewKitSlice('items')
  const { wiring, scroller, holdPlace, sessionId, turnEnv, setAgentIdsOnScreen } = session
  const { controller } = wiring
  const cards = useAgentsCardsOnScreen(scroller)
  const scroll = useChatTranscriptScroll({
    scroller,
    sessionId,
    status: controller.status,
    journalItems: controller.journalItems,
    olderHistoryGeneration: controller.olderHistoryGeneration,
    loadOlder: controller.loadOlder
  })
  const { holdPlace: keepPlace } = scroll
  useLayoutEffect(() => {
    holdPlace.current = keepPlace
    return () => {
      holdPlace.current = null
    }
  }, [holdPlace, keepPlace])
  useEffect(() => {
    setAgentIdsOnScreen(cards.agentIdsOnScreen)
  }, [cards.agentIdsOnScreen, setAgentIdsOnScreen])
  const env = useMemo(() => ({ ...turnEnv, watchAgentsCard: cards.watch }), [turnEnv, cards.watch])
  return (
    <ChatViewKitPieceEnv session={session} turnEnv={env}>
      <ChatMediaGalleryProvider
        key={`${session.childScope}:${attachmentPairingRevision(session.target) ?? ''}`}
      >
        <div className="flex min-h-0 flex-1 flex-col bg-chat-canvas text-chat-foreground">
          <ChatTranscript
            scroller={scroller}
            column={scroll.column}
            onScroll={scroll.onScroll}
            hasOlder={controller.hasOlder}
            loadingOlder={controller.loadingOlder}
            onLoadOlder={scroll.loadOlder}
            failed={controller.status === 'error'}
          >
            {items === undefined ? (
              <ChatViewTurns session={session} items={held.items} renderItem={renderItem} />
            ) : (
              <div
                className="flex flex-col gap-3"
                role="log"
                aria-label={translate('components.chat.turn.chatLog', 'Chat')}
              >
                {items.map((item) => {
                  const drawn = renderItem?.(item)
                  return (
                    <div
                      key={item.id}
                      data-chat-reply-item={item.id}
                      className="flex min-w-0 flex-col gap-2 empty:hidden"
                    >
                      {drawn === undefined ? (
                        <ChatViewTimelineItem item={item} />
                      ) : drawn === null ? null : (
                        <WithChatDeliveryError itemId={item.id}>{drawn}</WithChatDeliveryError>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </ChatTranscript>
        </div>
      </ChatMediaGalleryProvider>
    </ChatViewKitPieceEnv>
  )
}
