import { useCallback, useEffect, useState } from 'react'
import { useStructuredAgentSessionRead } from '@/components/native-chat/use-structured-agent-session-read'
import {
  readStructuredAgentSessionItem,
  supportsStructuredAgentSessionItemDetail
} from '@/runtime/structured-agent-session-client'
import { agentJournalItemKey } from '../../../../../shared/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentJournalTurnChangesItem } from '../../../../../shared/agent-session-journal-v1-items'
import type { TurnChangesTabSource } from './open-turn-changes-tab'

export type TurnChangesItem =
  | { status: 'loading' }
  | { status: 'gone' }
  | { status: 'failed' }
  | { status: 'ready'; body: AgentJournalTurnChangesItem }

function turnChangesBody(
  item: AgentJournalRenderItem | null | undefined,
  turnId: string
): AgentJournalTurnChangesItem | null {
  return item?.body.kind === 'turn-changes' && item.body.turnId === turnId ? item.body : null
}

/** The turn's `turn-changes` item as the chat's journal has it now. A turn older than the loaded
 *  history is read on its own; `retry` reads again after a failure. */
export function useTurnChangesItem({ target, sessionId, turnId }: TurnChangesTabSource): {
  item: TurnChangesItem
  fence: number | undefined
  retry: () => void
} {
  const { state, refresh } = useStructuredAgentSessionRead({ sessionId, target, isViewed: false })
  const live = state.items.reduce<AgentJournalTurnChangesItem | null>(
    (found, item) => found ?? turnChangesBody(item, turnId),
    null
  )
  const [fetched, setFetched] = useState<TurnChangesItem>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const needsRead = live === null && state.status === 'ready'
  // A row older than the loaded history gets no live updates, and a later turn can expire it.
  const newestChanges = state.items.findLast((item) => item.body.kind === 'turn-changes')?.itemId
  useEffect(() => {
    if (!needsRead) {
      return
    }
    let cancelled = false
    const read = async (): Promise<TurnChangesItem> => {
      if (!(await supportsStructuredAgentSessionItemDetail(target))) {
        return { status: 'gone' }
      }
      // the host keys a turn's changes by this id
      const itemId = agentJournalItemKey({
        provider: 'quirky',
        clientMessageId: `turn-changes:${turnId}`
      })
      const body = turnChangesBody(
        await readStructuredAgentSessionItem(target, sessionId, itemId),
        turnId
      )
      return body ? { status: 'ready', body } : { status: 'gone' }
    }
    void read()
      .catch((): TurnChangesItem => ({ status: 'failed' }))
      .then((next) => {
        if (!cancelled) {
          // a failed second read keeps what is already shown
          setFetched((shown) =>
            next.status === 'failed' && shown.status === 'ready' ? shown : next
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [attempt, needsRead, newestChanges, sessionId, target, turnId])
  const retry = useCallback(() => {
    setFetched({ status: 'loading' })
    setAttempt((current) => current + 1)
    refresh()
  }, [refresh])
  const fallback: TurnChangesItem =
    state.status === 'error' && fetched.status === 'loading' ? { status: 'failed' } : fetched
  return {
    item: live ? { status: 'ready', body: live } : fallback,
    fence: state.fence ?? undefined,
    retry
  }
}
