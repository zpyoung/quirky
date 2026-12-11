import { Fragment, memo, useCallback, useState } from 'react'
import type { AgentJournalForkItem } from '../../../../../shared/agent-session-journal-v1-items'
import { translate } from '@/i18n/i18n'
import type { ChatTurn } from '../chat-turns'
import { Turn } from './Turn'
import { ForkRow } from './ForkRow'

/**
 * The turns of a chat, oldest first. It holds which settled turns the reader has opened, so a
 * reload closes them again, and tells each turn whether it is the latest one.
 */
export const ChatTurnList = memo(function ChatTurnList({
  turns,
  isWorking,
  fork
}: {
  turns: readonly ChatTurn[]
  isWorking: boolean
  fork: AgentJournalForkItem | undefined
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
  const forkIndex = fork ? turns.findIndex((turn) => turn.afterFork) : -1
  return (
    <div
      className="flex flex-col gap-4"
      role="log"
      aria-label={translate('components.chat.turn.chatLog', 'Chat')}
    >
      {turns.map((turn, index) => (
        <Fragment key={turn.key}>
          {fork && index === forkIndex ? <ForkRow fromTitle={fork.fromTitle} /> : null}
          <Turn
            turn={turn}
            index={index}
            isLatest={index === turns.length - 1}
            isWorking={isWorking}
            expanded={openedTurns.has(turn.key)}
            onToggle={toggleTurn}
          />
        </Fragment>
      ))}
      {fork && forkIndex === -1 ? <ForkRow fromTitle={fork.fromTitle} /> : null}
    </div>
  )
})
