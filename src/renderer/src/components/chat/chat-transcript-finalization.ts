import type { ChatBlock, ChatTurn } from './chat-turns'

type MentionBlock = Extract<ChatBlock, { type: 'mention' }>

export type ChatMentionPlacement = {
  block: MentionBlock
  draft: { turn: Pick<ChatTurn, 'key'>; completedAt?: number | null } | undefined
  observedAt: number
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
  for (const { block, draft, observedAt } of mentions) {
    const scope = block.item.turnScope
    const legacyBetweenTurns =
      scope === undefined && draft?.completedAt != null && observedAt >= draft.completedAt
    if (!draft || scope?.kind === 'thread' || legacyBetweenTurns) {
      betweenTurns ??= new Map()
      const key = draft?.turn.key ?? null
      const rows = betweenTurns.get(key)
      if (rows) {
        rows.push(block)
      } else {
        betweenTurns.set(key, [block])
      }
      if (legacyBetweenTurns) {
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
