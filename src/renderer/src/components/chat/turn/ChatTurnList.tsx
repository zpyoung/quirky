import { memo, useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import type { ChatTurn } from '../chat-turns'
import { planChatTranscript } from '../chat-transcript-plan'
import {
  ChatWorkRunOverridesProvider,
  useChatWorkRunOverridesStore
} from '../chat-work-run-overrides'
import { useChatWorkDetail } from '../use-chat-work-detail'
import { useChatTurnEnv } from './chat-turn-env'
import { Turn } from './Turn'

const NO_ROWS: readonly never[] = []

/**
 * The turns of a chat, oldest first, drawn from one transcript plan so time stamps compare across
 * turns and move with them when an older page arrives. Tells each turn whether it is the latest.
 * Holds the chat's manual work run choices above the turns, so they outlive any one row and
 * reset only for another chat or a replaced session.
 */
export const ChatTurnList = memo(function ChatTurnList({
  turns,
  isWorking,
  sessionId,
  epoch,
  unreadItemId = null
}: {
  turns: readonly ChatTurn[]
  isWorking: boolean
  sessionId: string
  epoch: string | number | null | undefined
  /** The reply the unread line sits above for this visit, or null for none. */
  unreadItemId?: string | null
}): React.JSX.Element {
  const plan = useMemo(
    () => planChatTranscript(turns, { sessionId, epoch }),
    [epoch, sessionId, turns]
  )
  const { target } = useChatTurnEnv()
  const workDetail = useChatWorkDetail(target)
  const overrides = useChatWorkRunOverridesStore(JSON.stringify([sessionId, epoch ?? null]))
  return (
    <ChatWorkRunOverridesProvider value={overrides}>
      <div
        className="flex flex-col gap-4"
        role="log"
        aria-label={translate('components.chat.turn.chatLog', 'Chat')}
      >
        {turns.map((turn, index) => (
          <Turn
            key={turn.key}
            turn={turn}
            index={index}
            isLatest={index === turns.length - 1}
            isWorking={isWorking}
            rows={plan.rowsByTurn.get(turn.key) ?? NO_ROWS}
            sources={plan.sources}
            workDetail={workDetail}
            unreadItemId={unreadItemId}
          />
        ))}
      </div>
    </ChatWorkRunOverridesProvider>
  )
})
