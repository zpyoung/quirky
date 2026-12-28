import { memo, useCallback, useMemo, useState } from 'react'
import { newestUncheckedChanges } from '../../../../../shared/completion-claim-display'
import { translate } from '@/i18n/i18n'
import type { ChatTurn } from '../chat-turns'
import { Turn } from './Turn'
import type { ChatTurnRows } from './chat-turn-rows'
import { UncheckedChangesContext } from './unchecked-changes-context'

/**
 * The turns of a chat, oldest first. It holds which settled turns the reader has opened, so a
 * reload closes them again, and tells each turn whether it is the latest one.
 */
export const ChatTurnList = memo(function ChatTurnList({
  turns,
  isWorking,
  rows,
  expandedAll = false
}: {
  turns: readonly ChatTurn[]
  isWorking: boolean
  /** What a plugin's view draws differently. */
  rows?: ChatTurnRows
  /** Downtime history has no interactive controls, so keep its turns readable in full. */
  expandedAll?: boolean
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
  const unchecked = useMemo(
    () =>
      newestUncheckedChanges(
        turns.flatMap(({ blocks }) =>
          blocks.flatMap((block) =>
            block.type === 'changes' || block.type === 'status' ? [block.item] : []
          )
        )
      )?.itemId ?? null,
    [turns]
  )
  return (
    <UncheckedChangesContext.Provider value={unchecked}>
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
            expanded={expandedAll || openedTurns.has(turn.key)}
            onToggle={toggleTurn}
            rows={rows}
          />
        ))}
      </div>
    </UncheckedChangesContext.Provider>
  )
})
