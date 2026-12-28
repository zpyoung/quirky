import { translate } from '@/i18n/i18n'
import { useMemo, useRef, type MouseEvent } from 'react'
import type { ChatSessionProps, AvatarChatMount } from './ChatSession'
import { useStructuredAgentSessionRead } from '@/components/native-chat/use-structured-agent-session-read'
import { projectChatTurns } from '../chat-turns'
import { ChatTranscript } from '../ChatTranscript'
import { ChatTurnList } from '../turn/ChatTurnList'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../turn/chat-turn-env'
import { useChatTranscriptScroll } from '../use-chat-transcript-scroll'
import { AvatarChatContext } from '../../avatar/blocks/avatar-chat-context'
import { interleaveAvatarFeed } from '../../avatar/blocks/avatar-block-feed'
import { ChatMediaGalleryProvider } from '../ChatMediaGallery'

function blockHistoryClick(event: MouseEvent<HTMLFieldSetElement>): void {
  event.preventDefault()
  event.stopPropagation()
}

/** Downtime reads the same journal owner without constructing a launch, send, queue or recovery
 * controller. Only the host-owned banner can recover the session. Disabled controls stay in the
 * accessibility tree; unlike inert, this leaves available conversation text readable. */
export function ReadOnlyAvatarSession({
  sessionId,
  target,
  agent,
  isVisible,
  avatar
}: ChatSessionProps & { avatar: AvatarChatMount }): React.JSX.Element {
  const read = useStructuredAgentSessionRead({ sessionId, target, isVisible, avatarThread: true })
  const { state } = read
  const feed = useMemo(
    () => (avatar.feed ? { ...avatar.feed, readOnly: true } : null),
    [avatar.feed]
  )
  const scroller = useRef<HTMLDivElement | null>(null)
  const scroll = useChatTranscriptScroll({
    scroller,
    sessionId,
    status: state.status,
    journalItems: state.items,
    olderHistoryGeneration: read.olderHistoryGeneration,
    loadOlder: read.loadOlder
  })
  const turns = useMemo(() => {
    const projected = projectChatTurns(state.items, { sessionAgent: agent })
    return interleaveAvatarFeed(
      projected,
      avatar.feed ?? { state: null, rules: null, log: [] },
      state.items
    )
  }, [state.items, agent, avatar.feed])
  const env = useMemo<ChatTurnEnv>(
    () => ({
      sessionId,
      target,
      roster: state.subagentRoster ?? new Map(),
      rewind: undefined,
      answerableAskIds: new Set(),
      respond: async () => false,
      cancelAsk: () => {},
      markdown: { assets: undefined, onOpenLink: () => {} },
      onOpenPlan: undefined,
      onOpenVisual: undefined,
      onSendComments: undefined,
      hostServesV1ChatMethods: false
    }),
    [sessionId, target, state.subagentRoster]
  )

  return (
    <ChatMediaGalleryProvider>
      <AvatarChatContext.Provider value={feed}>
        <ChatTurnEnvContext.Provider value={env}>
          <div
            data-chat-view=""
            data-avatar-history-readonly="true"
            className="flex min-h-0 flex-1 flex-col bg-chat-canvas text-chat-foreground"
          >
            {avatar.header}
            <ChatTranscript
              scroller={scroller}
              column={scroll.column}
              onScroll={scroll.onScroll}
              hasOlder={state.hasOlder}
              loadingOlder={read.loadingOlder}
              onLoadOlder={scroll.loadOlder}
              failed={state.status === 'error' && turns.length === 0}
            >
              <fieldset
                disabled
                aria-label={translate(
                  'components.avatar.history.readOnly',
                  'Conversation history (read only)'
                )}
                className="min-w-0 border-0 p-0"
                onClickCapture={blockHistoryClick}
                onAuxClickCapture={blockHistoryClick}
                onKeyDownCapture={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    event.stopPropagation()
                  }
                }}
              >
                <ChatTurnList turns={turns} isWorking={false} expandedAll />
                {turns.length === 0 ? avatar.emptyState : null}
              </fieldset>
            </ChatTranscript>
          </div>
        </ChatTurnEnvContext.Provider>
      </AvatarChatContext.Provider>
    </ChatMediaGalleryProvider>
  )
}
