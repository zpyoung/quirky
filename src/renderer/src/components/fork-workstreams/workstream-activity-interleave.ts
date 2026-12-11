import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type {
  ActivityEntry,
  Workstream
} from '../../../../shared/fork-workstreams/workstream-types'
import { selectListedWorkstreams } from '../../fork-workstreams/one-off-run-selectors'
import type { ChatBlock, ChatTurn } from '../chat/chat-turns'

/** The workstream whose orchestrator is this chat session, or null for any other session. */
export function workstreamForOrchestratorSession(
  workstreamsById: Readonly<Record<string, Workstream>>,
  sessionId: string
): Workstream | null {
  // stores assembled without the workstreams slice leave the field undefined
  for (const workstream of selectListedWorkstreams({ workstreamsById })) {
    if (workstream.orchestrator.agentSessionId === sessionId) {
      return workstream
    }
  }
  return null
}

/** The workstream whose liaison is this chat session, or null for any other session. */
export function workstreamForLiaisonSession(
  workstreamsById: Readonly<Record<string, Workstream>>,
  sessionId: string
): Workstream | null {
  for (const workstream of selectListedWorkstreams({ workstreamsById })) {
    if (workstream.liaison?.agentSessionId === sessionId) {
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
    case 'workstream-decision-batch':
    case 'workstream-settled-for-you':
    case 'avatar-day':
      return null
    case 'avatar-action':
    case 'avatar-settled':
      return block.entry.at
    case 'avatar-batch':
    case 'avatar-refreshed':
      return block.at
    case 'avatar-bot-draft':
      return block.draft.createdAt
    case 'avatar-rule-suggestion':
      return block.rule.createdAt
    case 'avatar-rule-confirm':
      return block.rule.confirmedAt ?? block.rule.createdAt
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
    case 'peer-card':
    case 'debate-round':
    case 'open-point':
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

/** A block to place among a chat's turns at `at`, epoch ms. */
export type TimedBlock = { at: number; block: ChatBlock }

/**
 * Places blocks among a chat's blocks by time: a block lands in the turn that was open when it
 * happened, after every block at or before that moment. Blocks with equal times keep their given
 * order, and one later than every block ends its turn. Turns come back untouched when there is
 * nothing to place or no turn to hold it.
 */
export function interleaveTimedBlocks(
  turns: readonly ChatTurn[],
  placed: readonly TimedBlock[],
  journalItems: readonly Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[]
): readonly ChatTurn[] {
  const dated = placed.filter(({ at }) => Number.isFinite(at))
  if (dated.length === 0 || turns.length === 0) {
    return turns
  }
  const observedAtByItemId = new Map(journalItems.map((item) => [item.itemId, item.observedAt]))
  const rowsByTurn = turns.map((): TimedBlock[] => [])
  for (const row of dated) {
    const turnIndex = Math.max(
      0,
      turns.findLastIndex((turn) => turn.at <= row.at)
    )
    rowsByTurn[turnIndex].push(row)
  }
  return turns.map((turn, turnIndex) => {
    const rows = rowsByTurn[turnIndex]
    if (rows.length === 0) {
      return turn
    }
    const sorted = [...rows].sort((a, b) => a.at - b.at)
    const times = blockTimes(turn, observedAtByItemId)
    const blocks: ChatBlock[] = []
    let next = 0
    turn.blocks.forEach((block, blockIndex) => {
      while (next < sorted.length && sorted[next].at < times[blockIndex]) {
        blocks.push(sorted[next].block)
        next += 1
      }
      blocks.push(block)
    })
    for (; next < sorted.length; next += 1) {
      blocks.push(sorted[next].block)
    }
    return { ...turn, blocks }
  })
}

/** Places a workstream's activity entries among an orchestrator chat's blocks by time. */
export function interleaveWorkstreamActivity(
  turns: readonly ChatTurn[],
  activity: readonly ActivityEntry[],
  journalItems: readonly Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[]
): readonly ChatTurn[] {
  return interleaveTimedBlocks(
    turns,
    activity.map((entry) => ({
      at: Date.parse(entry.at),
      block: { type: 'workstream-activity', entry }
    })),
    journalItems
  )
}

export type SentDecisionBatch = { batchId: string; sentAt: string }

/** The batches that have been sent, oldest first, each at the earliest send time among its decisions. */
export function sentDecisionBatches(decisions: readonly Decision[]): SentDecisionBatch[] {
  const sentAtByBatch = new Map<string, string>()
  for (const decision of decisions) {
    if (decision.batchId === null || decision.sentAt === null) {
      continue
    }
    const known = sentAtByBatch.get(decision.batchId)
    if (known === undefined || Date.parse(decision.sentAt) < Date.parse(known)) {
      sentAtByBatch.set(decision.batchId, decision.sentAt)
    }
  }
  return [...sentAtByBatch]
    .map(([batchId, sentAt]) => ({ batchId, sentAt }))
    .filter((batch) => Number.isFinite(Date.parse(batch.sentAt)))
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt))
}

/** Places one decision-batch block per sent batch among the liaison chat's blocks, at its send time. */
export function interleaveDecisionBatches(
  turns: readonly ChatTurn[],
  workstreamId: string,
  decisions: readonly Decision[],
  journalItems: readonly Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[]
): readonly ChatTurn[] {
  return interleaveTimedBlocks(
    turns,
    sentDecisionBatches(decisions).map((batch) => ({
      at: Date.parse(batch.sentAt),
      block: { type: 'workstream-decision-batch', workstreamId, batchId: batch.batchId }
    })),
    journalItems
  )
}

/** The decisions the liaison settled for you, in settlement order. */
export function liaisonSettledDecisions(decisions: readonly Decision[]): Decision[] {
  return decisions
    .flatMap((decision) => {
      const settlement = decision.settlement
      if (decision.state !== 'settled' || settlement?.by !== 'liaison') {
        return []
      }
      const at = Date.parse(settlement.at)
      return Number.isFinite(at) ? [{ decision, at }] : []
    })
    .sort((a, b) => a.at - b.at || a.decision.number - b.decision.number)
    .map(({ decision }) => decision)
}

/**
 * Places one quiet line per liaison settlement among the liaison chat's blocks, at its settlement
 * time, whether or not any batch was ever sent.
 */
export function interleaveLiaisonSettlements(
  turns: readonly ChatTurn[],
  workstreamId: string,
  decisions: readonly Decision[],
  journalItems: readonly Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[]
): readonly ChatTurn[] {
  return interleaveTimedBlocks(
    turns,
    liaisonSettledDecisions(decisions).map((decision) => ({
      at: Date.parse(decision.settlement?.at ?? decision.updatedAt),
      block: { type: 'workstream-settled-for-you', workstreamId, decisionId: decision.id }
    })),
    journalItems
  )
}
