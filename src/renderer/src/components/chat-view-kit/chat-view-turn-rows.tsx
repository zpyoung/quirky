import { Fragment, type ReactNode } from 'react'
import { compareAgentJournalItems } from '../../../../shared/agent-session-journal-position'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { namedSubagents } from '../../../../shared/native-chat-subagent-items'
import type { ChatBlock, ChatTurn } from '../chat/chat-turns'
import { ChatDeliveryError } from '../chat/turn/chat-delivery-error'
import type { ChatTurnRows } from '../chat/turn/chat-turn-rows'

/** The one journal row a block draws; none for a block that gathers several. */
function blockRowId(block: ChatBlock): string | undefined {
  if (block.type === 'prose' || block.type === 'reasoning') {
    return block.itemId
  }
  return 'item' in block ? block.item.itemId : undefined
}

function names(row: AgentJournalRenderItem, agentId: string): boolean {
  return (
    row.body.kind === 'message' &&
    row.body.blocks.some((block) => namedSubagents(block).some((entry) => entry.id === agentId))
  )
}

/** A view's node where a built-in row stood, still findable as the reading place. */
function inPlace(itemId: string, node: ReactNode): ReactNode {
  return node === null ? null : (
    <div key={itemId} data-chat-reply-item={itemId}>
      {node}
    </div>
  )
}

/**
 * The turns' rows as a view changes them: `replacement` answers for one row, undefined keeping the
 * built-in's, and `unlisted` draws a row the built-in has nothing for.
 */
export function chatViewTurnRows({
  rowOf,
  replacement,
  unlisted
}: {
  rowOf: (itemId: string) => AgentJournalRenderItem | undefined
  replacement: (itemId: string) => ReactNode | undefined
  unlisted: (row: AgentJournalRenderItem) => ReactNode
}): ChatTurnRows {
  /** A run of calls folds into one line, so a changed or added row splits the run around it. */
  const activity = (
    turn: ChatTurn,
    block: Extract<ChatBlock, { type: 'activity' }>,
    draw: (block: ChatBlock) => ReactNode
  ): ReactNode => {
    const between = (turn.unlisted ?? []).filter((row) => within(block, row))
    const changed = new Map(block.calls.map((call) => [call.itemId, replacement(call.itemId)]))
    if (between.length === 0 && [...changed.values()].every((node) => node === undefined)) {
      return draw(block)
    }
    const parts: ReactNode[] = []
    let run: typeof block.calls = []
    const closeRun = (): void => {
      if (run.length > 0) {
        parts.push(
          <Fragment key={`run-${run[0]?.itemId}`}>
            {draw({ type: 'activity', calls: run })}
          </Fragment>
        )
        run = []
      }
    }
    for (const row of [...block.calls, ...between].sort(compareAgentJournalItems)) {
      const call = block.calls.find((candidate) => candidate === row)
      const node = call ? changed.get(call.itemId) : unlisted(row)
      if (call && node === undefined) {
        run.push(call)
        continue
      }
      closeRun()
      if (node !== null) {
        parts.push(call ? inPlace(row.itemId, node) : <Fragment key={row.itemId}>{node}</Fragment>)
      }
    }
    closeRun()
    return parts.length > 0 ? parts : null
  }

  /** The Agents card gathers several rows' names, so a replaced row takes its own names with it. */
  const agents = (
    turn: ChatTurn,
    block: Extract<ChatBlock, { type: 'agents' }>,
    draw: (block: ChatBlock) => ReactNode
  ): ReactNode => {
    const naming = (block.namedBy ?? []).map((row) => ({ row, node: replacement(row.itemId) }))
    if (naming.every(({ node }) => node === undefined)) {
      return draw(block)
    }
    const kept = block.agentIds.filter((id) =>
      naming.some(({ row, node }) => node === undefined && names(row, id))
    )
    // A row that also wrote words has its node where the words stood.
    const drawnElsewhere = new Set(turn.blocks.map(blockRowId))
    const own = naming.flatMap(({ row, node }) =>
      node === undefined || drawnElsewhere.has(row.itemId) ? [] : [inPlace(row.itemId, node)]
    )
    const card = kept.length > 0 ? draw({ ...block, agentIds: kept }) : null
    return own.some((node) => node !== null) || card ? (
      <>
        {own}
        {card}
      </>
    ) : null
  }

  const within = (block: ChatBlock, row: AgentJournalRenderItem): boolean => {
    if (block.type !== 'activity') {
      return false
    }
    const first = block.calls[0]
    const last = block.calls.at(-1)
    return Boolean(
      first &&
      last &&
      compareAgentJournalItems(row, first) > 0 &&
      compareAgentJournalItems(row, last) < 0
    )
  }

  const startOf = (block: ChatBlock): AgentJournalRenderItem | undefined => {
    if (block.type === 'activity') {
      return block.calls[0]
    }
    if (block.type === 'agents') {
      return block.namedBy?.[0]
    }
    const id = blockRowId(block)
    return id === undefined ? undefined : rowOf(id)
  }

  return {
    user(itemId, drawn) {
      const node = replacement(itemId)
      if (node === undefined) {
        return drawn
      }
      return inPlace(
        itemId,
        node === null ? null : (
          <>
            {node}
            <ChatDeliveryError itemId={itemId} />
          </>
        )
      )
    },
    block(turn, block, draw) {
      if (block.type === 'activity') {
        return activity(turn, block, draw)
      }
      if (block.type === 'agents') {
        return agents(turn, block, draw)
      }
      const id = blockRowId(block)
      const node = id === undefined ? undefined : replacement(id)
      return id === undefined || node === undefined ? draw(block) : inPlace(id, node)
    },
    added(turn) {
      return (turn.unlisted ?? []).flatMap((row) => {
        if (turn.blocks.some((block) => within(block, row))) {
          return []
        }
        const node = unlisted(row)
        const next = turn.blocks.findIndex((block) => {
          const start = startOf(block)
          return start !== undefined && compareAgentJournalItems(start, row) > 0
        })
        return node === null
          ? []
          : [{ key: row.itemId, before: next === -1 ? turn.blocks.length : next, node }]
      })
    }
  }
}
