import { isAgentSessionContextClear } from '../../../../../shared/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AvatarLogEntry } from '../../../../../shared/avatar/avatar-types'
import type { BotDraft } from '../../../../../shared/bots/bot-types'
import type {
  AvatarRulesResult,
  AvatarStateResult
} from '../../../../../shared/rpc-contract/avatar-params'
import type { AvatarDayRecap, ChatBlock, ChatTurn } from '../../chat/chat-turns'
import {
  interleaveTimedBlocks,
  type TimedBlock
} from '../../fork-workstreams/workstream-activity-interleave'

/** What the avatar pane reads from the avatar host, and how to read it again. */
export type AvatarFeed = {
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

/**
 * The avatar's chat with Quirky's own rows in it: context-clear rows become "Avatar refreshed"
 * dividers, log and rule rows land by time, and the first turn of each local day opens with a day
 * divider whose recap counts the log since the turn before it. Rows older than the first turn have
 * no turn to sit in and are left out.
 */
export function interleaveAvatarFeed(
  turns: readonly ChatTurn[],
  feed: Pick<AvatarFeed, 'state' | 'rules' | 'log' | 'botDrafts'>,
  journalItems: readonly Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[]
): readonly ChatTurn[] {
  const first = turns[0]
  if (first === undefined) {
    return turns
  }
  const timed = avatarTimedBlocks(feed).filter(({ at }) => at >= first.at)
  const placed = interleaveTimedBlocks(turns.map(withRefreshedRows), timed, journalItems)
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
