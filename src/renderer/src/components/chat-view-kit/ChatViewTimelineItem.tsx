import { memo, useContext } from 'react'
import type { ChatTimelineItemProps, ChatViewItem } from '../../../../packages/plugin-sdk/chat-view'
import { readAgentJournalTurn } from '../../../../shared/agent-session-turn-record'
import { projectChatTurns } from '../chat/chat-turns'
import { ChatDeliveryError } from '../chat/turn/chat-delivery-error'
import { ChatTurnEnvContext } from '../chat/turn/chat-turn-env'
import { Prose } from '../chat/turn/Prose'
import { ReasoningRow } from '../chat/turn/ReasoningRow'
import { AgentStartedLine, TurnItemRows } from '../chat/turn/Turn'
import { chatViewItemSource, chatViewItemStandIn, isKnownJournalKind } from './chat-view-items'
import { useChatViewKitSlice } from './chat-view-kit-store'
import { ChatViewKitPieceEnv } from './ChatViewKitPieceEnv'

/** A kind nothing here draws: its name and whatever words it carries. */
function LabelledRow({ item }: { item: ChatViewItem }): React.JSX.Element {
  const words = item.text ?? item.tool?.name ?? item.diff?.path
  return (
    <div
      data-chat-item-kind={item.kind}
      className="flex min-w-0 gap-2 text-xs text-chat-foreground-faint"
    >
      <span className="shrink-0 font-medium">{item.kind}</span>
      {words ? <span className="min-w-0 [overflow-wrap:anywhere]">{words}</span> : null}
    </div>
  )
}

/** An item the view built or changed, drawn from what it says. */
function ViewItemRow({ item }: { item: ChatViewItem }): React.JSX.Element {
  const text = item.text ?? ''
  if (item.kind === 'reasoning') {
    return <ReasoningRow text={text} streaming={false} />
  }
  if (item.kind !== 'message') {
    return <LabelledRow item={item} />
  }
  return item.role === 'user' ? (
    <div className="flex flex-col items-end">
      <div className="max-w-[80%] rounded-lg border border-border bg-accent px-3 py-2 text-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
        {text}
      </div>
      <ChatDeliveryError itemId={item.id} />
    </div>
  ) : (
    <Prose text={text} streaming={false} tone="answer" turnId={item.turnId ?? null} />
  )
}

/** Memoized so a row is projected again only when it, or what surrounds it, moves. */
const ItemRows = memo(function ItemRows({
  item,
  agent,
  turnEnded
}: {
  item: ChatViewItem
  /** The harness that made the row. */
  agent: string
  turnEnded: boolean
}): React.JSX.Element | null {
  const row = chatViewItemSource(item) ?? chatViewItemStandIn(item)
  if (!row) {
    return <ViewItemRow item={item} />
  }
  if (!isKnownJournalKind(row.body.kind)) {
    return <LabelledRow item={item} />
  }
  const [turn] = projectChatTurns([row], { sessionAgent: agent })
  if (!turn) {
    return null
  }
  if (readAgentJournalTurn(row.body)) {
    return turn.startedByAgent ? <AgentStartedLine turn={turn} /> : null
  }
  return <TurnItemRows turn={turn} turnEnded={turnEnded} />
})

export function ChatViewTimelineItem({ item }: ChatTimelineItemProps): React.JSX.Element {
  const session = useChatViewKitSlice('session')
  const source = chatViewItemSource(item)
  const { controller, agent } = session.wiring
  // a copy keeps its id, which finds the harness and turn state it was made under
  const made =
    source ??
    (item.kind === 'turn' || item.tool?.state === 'running'
      ? controller.journalItems.find((row) => row.itemId === item.id)
      : undefined)
  const rows = (
    <ItemRows
      item={item}
      agent={made ? session.agentAt(made) : agent}
      turnEnded={
        item.turnId === undefined
          ? // a built item outside any turn is as running as it says it is
            made !== undefined && !controller.isWorking
          : item.turnId !== controller.turnId
      }
    />
  )
  // Inside the timeline its contexts already stand; alone, the item brings them.
  return useContext(ChatTurnEnvContext) ? (
    rows
  ) : (
    <ChatViewKitPieceEnv session={session}>{rows}</ChatViewKitPieceEnv>
  )
}
