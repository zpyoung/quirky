import { isAgentSessionContextClear } from '../../../../../shared/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AvatarLogEntry } from '../../../../../shared/avatar/avatar-types'
import type { BotDraft } from '../../../../../shared/bots/bot-types'
import type {
  AvatarRulesResult,
  AvatarStateResult
} from '../../../../../shared/rpc-contract/avatar-params'
import type { AvatarDayRecap, ChatBlock, ChatTurn } from '../../chat/chat-turns'

type TimedBlock = { at: number; block: ChatBlock }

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
    case 'plugin-workflow':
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

function interleaveTimedBlocks(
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

/** What the avatar pane reads from the avatar host, and how to read it again. */
export type AvatarFeed = {
  /** Downtime keeps rows readable without offering avatar mutations. */
  readOnly?: boolean
  /** `avatar.state`, or null before the first read. */
  state: AvatarStateResult | null
  /** `avatar.rules`, or null before the first read. */
  rules: AvatarRulesResult | null
  /** `avatar.log` entries, oldest first. */
  log: readonly AvatarLogEntry[]
  botDrafts?: readonly BotDraft[]
  /** Reads all three again, after a block ran one of your verbs. */
  refresh(): void
}

const RULE_VERBS: ReadonlySet<string> = new Set(['avatar_rule_add', 'avatar_rule_remove'])

function bodyString(entry: AvatarLogEntry, key: string): string | null {
  const value = entry.body[key]
  return typeof value === 'string' ? value : null
}

function bodyStrings(entry: AvatarLogEntry, key: string): string[] {
  const value = entry.body[key]
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
}

/** Whether a log entry is a mutation the avatar made, as its action rows show it. */
export function isAvatarActionEntry(entry: AvatarLogEntry): boolean {
  return entry.kind === 'action' && !RULE_VERBS.has(bodyString(entry, 'verb') ?? '')
}

/** Midnight of the local day `at` falls in. */
export function localDayStart(at: number): number {
  const day = new Date(at)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

/** Counts of the log entries after `since` (exclusive) up to `until` (inclusive). */
export function avatarDayRecap(
  log: readonly AvatarLogEntry[],
  since: number | null,
  until: number
): AvatarDayRecap {
  const recap: AvatarDayRecap = {
    since,
    actions: 0,
    passed: 0,
    settled: 0,
    refused: 0,
    youActed: 0
  }
  for (const entry of log) {
    if ((since !== null && entry.at <= since) || entry.at > until) {
      continue
    }
    if (isAvatarActionEntry(entry)) {
      recap.actions += 1
    } else if (entry.kind === 'passed') {
      recap.passed += bodyStrings(entry, 'itemIds').length
    } else if (entry.kind === 'settled-for-you') {
      recap.settled += 1
    } else if (entry.kind === 'refused') {
      recap.refused += 1
    } else if (entry.kind === 'user-acted') {
      recap.youActed += 1
    }
  }
  return recap
}

/** The rows Quirky draws from the avatar's log and rules, each at the time it happened. */
export function avatarTimedBlocks(
  feed: Pick<AvatarFeed, 'state' | 'rules' | 'log' | 'botDrafts'>
): TimedBlock[] {
  const items = feed.state?.items ?? []
  const reopenedIds = new Set(
    feed.log.flatMap((entry) => {
      const reopened = entry.kind === 'user-acted' ? bodyString(entry, 'reopenedItemId') : null
      return reopened === null ? [] : [reopened]
    })
  )
  const timed: TimedBlock[] = []
  for (const entry of feed.log) {
    if (isAvatarActionEntry(entry)) {
      timed.push({ at: entry.at, block: { type: 'avatar-action', entry } })
    } else if (entry.kind === 'passed') {
      const batchId = bodyString(entry, 'batchId')
      if (batchId === null) {
        continue
      }
      const itemIds = bodyStrings(entry, 'itemIds')
      timed.push({
        at: entry.at,
        block: {
          type: 'avatar-batch',
          batchId,
          at: entry.at,
          itemIds,
          items: items.filter((item) => itemIds.includes(item.id))
        }
      })
    } else if (entry.kind === 'settled-for-you') {
      const itemId = bodyString(entry, 'itemId')
      timed.push({
        at: entry.at,
        block: {
          type: 'avatar-settled',
          entry,
          reopened: itemId !== null && reopenedIds.has(itemId)
        }
      })
    }
  }
  for (const rule of feed.rules?.rules ?? []) {
    if (rule.state === 'proposed') {
      timed.push({ at: rule.createdAt, block: { type: 'avatar-rule-suggestion', rule } })
    } else if (rule.state === 'active') {
      timed.push({
        at: rule.confirmedAt ?? rule.createdAt,
        block: { type: 'avatar-rule-confirm', rule }
      })
    }
  }
  for (const draft of feed.botDrafts ?? []) {
    if (draft.state === 'pending') {
      timed.push({ at: draft.createdAt, block: { type: 'avatar-bot-draft', draft } })
    }
  }
  return timed
}

function withRefreshedRows(turn: ChatTurn): ChatTurn {
  if (!turn.blocks.some((block) => block.type === 'status')) {
    return turn
  }
  return {
    ...turn,
    blocks: turn.blocks.map((block): ChatBlock =>
      block.type === 'status' && isAgentSessionContextClear(block.item.body)
        ? { type: 'avatar-refreshed', itemId: block.item.itemId, at: block.item.observedAt }
        : block
    )
  }
}

function avatarConversationTurns(turns: readonly ChatTurn[]): ChatTurn[] {
  const conversation: ChatTurn[] = []
  const pending: ChatBlock[] = []
  for (const original of turns) {
    const turn = withRefreshedRows(original)
    const user = turn.user?.body
    const seed =
      user?.kind === 'message' &&
      user.role === 'user' &&
      user.blocks.some(
        (block) => block.type === 'text' && block.text.startsWith("You are the user's avatar:")
      )
    const blocks = turn.blocks
    const maintenance =
      (seed && blocks.length === 0) ||
      (turn.user === null &&
        blocks.length > 0 &&
        blocks.every((block) => block.type === 'avatar-refreshed'))
    if (maintenance) {
      const previous = conversation.at(-1)
      if (previous) {
        conversation[conversation.length - 1] = {
          ...previous,
          blocks: [...previous.blocks, ...blocks]
        }
      } else {
        pending.push(...blocks)
      }
      continue
    }
    conversation.push({
      ...turn,
      user: seed ? null : turn.user,
      blocks: [...pending.splice(0), ...blocks]
    })
  }
  if (pending.some((block) => block.type !== 'avatar-refreshed')) {
    const first = turns[0]
    if (first) {
      conversation.push({ ...first, user: null, blocks: pending })
    }
  }
  return conversation
}

/**
 * The avatar's chat with Quirky's own rows in it: context-clear rows become "Avatar refreshed"
 * dividers, log and confirmed rule rows land by time, and pending rules stay at the end so the user
 * can confirm without finding their original proposal. Each local day opens with a recap. Historical
 * rows older than the first turn have no turn to sit in and are left out. Seed instructions never
 * appear as the user's message; their replies and activity remain below the refresh divider.
 */
export function interleaveAvatarFeed(
  turns: readonly ChatTurn[],
  feed: Pick<AvatarFeed, 'state' | 'rules' | 'log' | 'botDrafts'>,
  journalItems: readonly Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[]
): readonly ChatTurn[] {
  const conversation = avatarConversationTurns(turns)
  const first = conversation[0]
  if (first === undefined) {
    return conversation
  }
  const timed = avatarTimedBlocks(feed)
  const suggestions = timed.filter(({ block }) => block.type === 'avatar-rule-suggestion')
  const history = timed.filter(
    ({ at, block }) => block.type !== 'avatar-rule-suggestion' && at >= first.at
  )
  const placed = interleaveTimedBlocks(conversation, history, journalItems).map((turn, index) =>
    index === conversation.length - 1
      ? { ...turn, blocks: [...turn.blocks, ...suggestions.map(({ block }) => block)] }
      : turn
  )
  return placed.map((turn, index) => {
    const previous = index === 0 ? null : placed[index - 1]
    const dayStart = localDayStart(turn.at)
    if (previous !== null && localDayStart(previous.at) === dayStart) {
      return turn
    }
    const recap = avatarDayRecap(feed.log, previous?.at ?? null, turn.at)
    return { ...turn, blocks: [{ type: 'avatar-day', dayStart, recap }, ...turn.blocks] }
  })
}
