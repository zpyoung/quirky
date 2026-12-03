import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  ActivityEntry,
  Workstream
} from '../../../../shared/fork-workstreams/workstream-types'
import type { ChatBlock, ChatTurn } from '../chat/chat-turns'

/** The workstream whose orchestrator is this chat session, or null for any other session. */
export function workstreamForOrchestratorSession(
  workstreamsById: Readonly<Record<string, Workstream>>,
  sessionId: string
): Workstream | null {
  // stores assembled without the workstreams slice leave the field undefined
  for (const workstream of Object.values(workstreamsById ?? {})) {
    if (workstream.archivedAt === null && workstream.orchestrator.agentSessionId === sessionId) {
      return workstream
    }
  }
  return null
}

function blockObservedAt(
  block: ChatBlock,
  observedAtByItemId: ReadonlyMap<string, number>
): number | null {
  switch (block.type) {
    case 'prose':
    case 'reasoning':
      return observedAtByItemId.get(block.itemId) ?? null
    case 'activity':
      return block.calls[0]?.observedAt ?? null
    case 'agents':
    case 'workstream-activity':
      return null
    case 'ask':
    case 'brainstorm-step':
    case 'changes':
    case 'error':
    case 'file-change':
    case 'fork':
    case 'mention':
    case 'mode':
    case 'plan':
    case 'skill-use':
    case 'status':
    case 'switch':
    case 'test-result':
    case 'visual':
      return block.item.observedAt
  }
}

/** Each block's time, with blocks that carry none taking the time of the block before them. */
function blockTimes(
  turn: ChatTurn,
  observedAtByItemId: ReadonlyMap<string, number>
): readonly number[] {
  let last = turn.at
  return turn.blocks.map((block) => {
    last = blockObservedAt(block, observedAtByItemId) ?? last
    return last
  })
}

/**
 * Places a workstream's activity entries among an orchestrator chat's blocks by time: an entry
 * lands in the turn that was open when it happened, after every block at or before that moment.
 * Entries with equal times keep their recorded order, and an entry later than every block ends
 * its turn. Turns come back untouched when there is no activity or no turn to hold it.
 */
export function interleaveWorkstreamActivity(
  turns: readonly ChatTurn[],
  activity: readonly ActivityEntry[],
  journalItems: readonly Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[]
): readonly ChatTurn[] {
  if (activity.length === 0 || turns.length === 0) {
    return turns
  }
  const dated = activity
    .map((entry) => ({ entry, at: Date.parse(entry.at) }))
    .filter(({ at }) => Number.isFinite(at))
  if (dated.length === 0) {
    return turns
  }
  const observedAtByItemId = new Map(journalItems.map((item) => [item.itemId, item.observedAt]))
  const entriesByTurn = turns.map((): { entry: ActivityEntry; at: number }[] => [])
  for (const row of dated) {
    const turnIndex = Math.max(
      0,
      turns.findLastIndex((turn) => turn.at <= row.at)
    )
    entriesByTurn[turnIndex].push(row)
  }
  return turns.map((turn, turnIndex) => {
    const rows = entriesByTurn[turnIndex]
    if (rows.length === 0) {
      return turn
    }
    const sorted = [...rows].sort((a, b) => a.at - b.at)
    const times = blockTimes(turn, observedAtByItemId)
    const blocks: ChatBlock[] = []
    let next = 0
    turn.blocks.forEach((block, blockIndex) => {
      while (next < sorted.length && sorted[next].at < times[blockIndex]) {
        blocks.push({ type: 'workstream-activity', entry: sorted[next].entry })
        next += 1
      }
      blocks.push(block)
    })
    for (; next < sorted.length; next += 1) {
      blocks.push({ type: 'workstream-activity', entry: sorted[next].entry })
    }
    return { ...turn, blocks }
  })
}
