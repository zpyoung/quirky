import { createHash } from 'node:crypto'
import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import type {
  AgentJournalSnapshot,
  AgentJournalToolCallItem
} from '../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import type { SessionToolCallSummary } from '../../shared/plugins/session-operations'

/** What `sessions.inspect` can honestly report for a chat, from its journal alone. */
export type ChatActivity = {
  /** ISO time of the newest journal item, or null when the journal is empty. */
  lastActivityAt: string | null
  hasCompletedTurn: boolean
  /** The running turn, else the newest turn; null when no turn was recorded. */
  turnId: string | null
  toolCalls: SessionToolCallSummary[]
}

const MAX_TOOL_CALLS = 50

/** A stable failure signature: tool, exit code, ending and output digest — never the output. */
function failureSignature(item: AgentJournalToolCallItem): string {
  const material = [
    item.name,
    item.exitCode ?? '',
    item.endedAs ?? '',
    item.output?.digest ?? ''
  ].join('|')
  return createHash('sha256').update(material).digest('hex').slice(0, 16)
}

function toolCallSummary(item: AgentJournalToolCallItem): SessionToolCallSummary {
  return {
    name: item.name,
    state: item.state,
    ...(item.callId ? { callId: item.callId } : {}),
    ...(typeof item.exitCode === 'number' ? { exitCode: item.exitCode } : {}),
    ...(item.state === 'failed' ? { signature: failureSignature(item) } : {})
  }
}

/**
 * The newest turn's activity. Tool calls are the ones journaled after the newest turn item
 * (all of them when no turn item exists), capped at the last 50. Commands and outputs are
 * never copied out: a failed call contributes only its signature.
 */
export function chatActivityFromSnapshot(snapshot: AgentJournalSnapshot): ChatActivity {
  const { items } = snapshot
  let lastObservedAt: number | null = null
  for (const item of items) {
    if (
      Number.isFinite(item.observedAt) &&
      (lastObservedAt === null || item.observedAt > lastObservedAt)
    ) {
      lastObservedAt = item.observedAt
    }
  }

  let newestTurnIndex = -1
  let hasCompletedTurn = false
  let runningTurnId: string | null = null
  let newestTurnId: string | null = null
  items.forEach((item, index) => {
    if (!isRootAgentJournalItem(item)) {
      return
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      return
    }
    newestTurnIndex = index
    newestTurnId = turn.turnId
    if (turn.state === 'running') {
      runningTurnId = turn.turnId
    } else {
      hasCompletedTurn = true
    }
  })

  const toolCalls = items
    .slice(newestTurnIndex + 1)
    .flatMap((item) => (item.body.kind === 'tool-call' ? [toolCallSummary(item.body)] : []))
    .slice(-MAX_TOOL_CALLS)

  return {
    lastActivityAt: lastObservedAt === null ? null : new Date(lastObservedAt).toISOString(),
    hasCompletedTurn,
    turnId: runningTurnId ?? newestTurnId,
    toolCalls
  }
}
