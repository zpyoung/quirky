import { memo, useCallback, useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { ChatTurn } from '../chat-turns'
import { Turn } from './Turn'

/**
 * The turns of a chat, oldest first. It holds which settled turns the reader has opened, so a
 * reload closes them again, and tells each turn whether it is the latest one.
 */
export const ChatTurnList = memo(function ChatTurnList({
  turns,
  isWorking,
  avatar = false
}: {
  turns: readonly ChatTurn[]
  isWorking: boolean
  avatar?: boolean
}): React.JSX.Element {
  const [openedTurns, setOpenedTurns] = useState<ReadonlySet<string>>(() => new Set())
  const toggleTurn = useCallback((key: string) => {
    setOpenedTurns((held) => {
      const next = new Set(held)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })
  }, [])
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
          avatar={avatar}
          expanded={openedTurns.has(turn.key)}
          onToggle={toggleTurn}
        />
      ))}
    </div>
  )
})
