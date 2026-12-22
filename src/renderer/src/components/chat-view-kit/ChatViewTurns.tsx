import { useMemo, type ReactNode } from 'react'
import type { ChatTimelineProps, ChatViewItem } from '../../../../packages/plugin-sdk/chat-view'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { projectChatTurns } from '../chat/chat-turns'
import { ChatTurnList } from '../chat/turn/ChatTurnList'
import { chatViewItemSource, isUnlistedJournalRow } from './chat-view-items'
import { chatViewTurnRows } from './chat-view-turn-rows'
import { ChatViewTimelineItem } from './ChatViewTimelineItem'
import type { ChatViewKitSession } from './use-chat-view-kit-session'

/** The chat's turns through the built-in Chat's own list, with what the view changes in them. */
export function ChatViewTurns({
  session,
  items,
  renderItem
}: {
  session: ChatViewKitSession
  /** The chat's items. */
  items: readonly ChatViewItem[]
  renderItem: ChatTimelineProps['renderItem']
}): React.JSX.Element {
  const { controller, agent } = session.wiring
  const turns = useMemo(
    () =>
      projectChatTurns(controller.journalItems, {
        sessionAgent: agent,
        view: { unlisted: isUnlistedJournalRow }
      }),
    [controller.journalItems, agent]
  )
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
  const unlisted = (item: ChatViewItem): ReactNode => {
    const node = renderItem?.(item)
    return node === undefined ? <ChatViewTimelineItem item={item} /> : node
  }
  const rows = chatViewTurnRows({
    rowOf: (itemId) => {
      const item = byId.get(itemId)
      return item && chatViewItemSource(item)
    },
    replacement: (itemId) => {
      const item = byId.get(itemId)
      return item && renderItem?.(item)
    },
    unlisted: (row: AgentJournalRenderItem) => {
      const item = byId.get(row.itemId)
      return item ? unlisted(item) : null
    }
  })
  // A row from before the first turn has none to stand in.
  const placed = new Set(turns.flatMap((turn) => turn.unlisted?.map((row) => row.itemId) ?? []))
  const outside = items.filter((item) => {
    const row = chatViewItemSource(item)
    return row !== undefined && isUnlistedJournalRow(row) && !placed.has(item.id)
  })
  return (
    <>
      {outside.map((item) => (
        <div key={item.id} data-chat-reply-item={item.id}>
          {unlisted(item)}
        </div>
      ))}
      <ChatTurnList turns={turns} isWorking={controller.isWorking} rows={rows} />
    </>
  )
}
