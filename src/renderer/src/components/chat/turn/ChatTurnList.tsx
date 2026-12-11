import { memo, useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import type { ChatTurn } from '../chat-turns'
import { planChatTranscript } from '../chat-transcript-plan'
import { Turn } from './Turn'

const NO_ROWS: readonly never[] = []

/**
 * The turns of a chat, oldest first, drawn from one transcript plan so time stamps compare across
 * turns and move with them when an older page arrives. Tells each turn whether it is the latest.
 */
export const ChatTurnList = memo(function ChatTurnList({
  turns,
  isWorking,
  sessionId,
  epoch
}: {
  turns: readonly ChatTurn[]
  isWorking: boolean
  sessionId: string
  epoch: string | number | null | undefined
}): React.JSX.Element {
  const plan = useMemo(
    () => planChatTranscript(turns, { sessionId, epoch }),
    [epoch, sessionId, turns]
  )
  return (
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
        />
      ))}
    </div>
  )
})
