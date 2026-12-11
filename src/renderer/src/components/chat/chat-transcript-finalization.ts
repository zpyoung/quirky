import { isNativeChatBetweenTurnMention } from '../../../../shared/agent-session-mention-item'
import type { AgentJournalTurnLifecycle } from '../../../../shared/agent-session-journal-types'
import { agentTurnVerdict } from '../../../../shared/agent-turn-outcome'
import type { ChatBlock, ChatTurn, ChatTurnEnd } from './chat-turns'

export function chatTurnEnd(record: AgentJournalTurnLifecycle): ChatTurnEnd | null {
  if (record.state === 'running') {
    return null
  }
  const verdict = agentTurnVerdict({ state: record.state, outcome: record.outcome ?? null })
  const start = record.startedAt ?? record.requestedAt
  const durationMs =
    record.durationMs ??
    (record.completedAt !== undefined && start !== undefined
      ? Math.max(0, record.completedAt - start)
      : undefined)
  const state: ChatTurnEnd['state'] =
    verdict === 'interruption' || verdict === 'unconfirmed'
      ? 'interrupted'
      : verdict === 'failure'
        ? 'failed'
        : verdict === 'cancellation' || verdict === 'superseded'
          ? 'stopped'
          : 'done'
  return { state, ...(durationMs === undefined ? {} : { durationMs }) }
}

type MentionBlock = Extract<ChatBlock, { type: 'mention' }>

export type ChatMentionPlacement = {
  block: MentionBlock
  draft: { turn: Pick<ChatTurn, 'key'>; completedAt?: number | null } | undefined
  first: MentionBlock['item']
  attached: boolean
}

export type ChatTranscript = {
  turns: ChatTurn[]
  /** Keyed by the preceding turn; a null key means before the first turn. */
  betweenTurns: ReadonlyMap<string | null, readonly MentionBlock[]> | undefined
}

export function placeBetweenTurnMentions(mentions: readonly ChatMentionPlacement[]): {
  betweenTurns: ChatTranscript['betweenTurns']
  detached: ReadonlySet<ChatBlock> | undefined
} {
  let betweenTurns: Map<string | null, MentionBlock[]> | undefined
  let detached: Set<ChatBlock> | undefined
  for (const { block, draft, first, attached } of mentions) {
    if (!attached || isNativeChatBetweenTurnMention(first, draft?.completedAt)) {
      betweenTurns ??= new Map()
      const key = draft?.turn.key ?? null
      const rows = betweenTurns.get(key)
      if (rows) {
        rows.push(block)
      } else {
        betweenTurns.set(key, [block])
      }
      if (attached) {
        detached ??= new Set()
        detached.add(block)
      }
    }
  }
  return { betweenTurns, detached }
}

/** Calls separated only by a detached row read as one activity run. */
export function foldTranscriptBlocks(
  blocks: ChatBlock[],
  detached: ReadonlySet<ChatBlock> | undefined
): ChatBlock[] {
  const folded: ChatBlock[] = []
  for (const block of blocks) {
    if (detached?.has(block)) {
      continue
    }
    const last = folded.at(-1)
    if (block.type === 'activity' && last?.type === 'activity') {
      folded[folded.length - 1] = { type: 'activity', calls: [...last.calls, ...block.calls] }
    } else {
      folded.push(block)
    }
  }
  return folded
}
