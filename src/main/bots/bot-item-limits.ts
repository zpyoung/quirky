import { BOT_ITEM_REWAKE_CAP, BOT_ITEM_TURN_CAP } from '../../shared/bots/bot-limits'
import {
  BOT_OPEN_ITEM_STATUSES,
  type BotDefinition,
  type BotItem
} from '../../shared/bots/bot-types'
import type { BotChat } from '../../shared/bots/bot-types'
import type { BotRuntimeDeps } from './bot-chats'
import { reviewItemIsEnrolled } from './bot-review-chat-admission'
import type { BotStore } from './bot-store'

/**
 * Pauses an item at its turn or wake cap and raises it to the avatar; nothing resumes it on its
 * own.
 */
async function capBotItem(
  deps: Pick<BotRuntimeDeps, 'store' | 'avatar'>,
  bot: BotDefinition,
  item: BotItem,
  which: 'turns' | 'rewakes',
  now: () => number
): Promise<void> {
  const limit = which === 'turns' ? BOT_ITEM_TURN_CAP : BOT_ITEM_REWAKE_CAP
  const reason =
    which === 'turns'
      ? `Item #${item.number} used ${limit} turns and paused.`
      : `Item #${item.number} was woken ${limit} times and paused.`
  const capped: BotItem = {
    ...item,
    status: 'needs-you',
    cappedAt: now(),
    question: reason,
    updatedAt: now()
  }
  deps.store.saveItem(capped)
  deps.store.addActivity(item.id, 'capped', reason)
  await deps.avatar.raise({
    bot,
    item: capped,
    question: `${bot.name} · Item ${item.number}: ${reason} Resume it with fresh limits, or cancel it?`,
    options: ['Resume', 'Cancel'],
    reason: 'cap'
  })
}

/** Your answers to a capped item's other questions, which no chat has seen since it paused. */
export function answersHeldByCap(store: BotStore, item: BotItem | null): string[] {
  if (item === null || item.cappedAt === null) {
    return []
  }
  const activity = store.listActivity(item.id)
  return activity
    .slice(activity.findLastIndex(({ kind }) => kind === 'capped') + 1)
    .flatMap(({ kind, text }) => (kind === 'answered' ? [text] : []))
}

/**
 * Whether an item's cap stops a trigger, pausing the item when a rewake finds it at the wake cap.
 * A closed item no longer limits its chat, even if it closed while capped.
 */
export async function botItemCapStops(
  deps: Pick<BotRuntimeDeps, 'store' | 'avatar'>,
  bot: BotDefinition,
  item: BotItem,
  rewake: boolean,
  now: () => number
): Promise<boolean> {
  if (!BOT_OPEN_ITEM_STATUSES.includes(item.status)) {
    return false
  }
  if (item.cappedAt !== null) {
    return true
  }
  if (!rewake || item.rewakes < BOT_ITEM_REWAKE_CAP) {
    return false
  }
  await capBotItem(deps, bot, item, 'rewakes', now)
  return true
}

/**
 * Zeroes an open, uncapped item's turn and wake counts after a new commit; a capped item stays
 * capped.
 */
export function resetBotItemCounts(
  store: BotStore,
  itemId: string,
  headSha: string,
  now: () => number
): void {
  const item = store.getItem(itemId)
  if (
    item === null ||
    item.cappedAt !== null ||
    !BOT_OPEN_ITEM_STATUSES.includes(item.status) ||
    (item.turns === 0 && item.rewakes === 0)
  ) {
    return
  }
  store.saveItem({ ...item, turns: 0, rewakes: 0, updatedAt: now() })
  store.addActivity(
    item.id,
    'status',
    `New commit ${headSha.slice(0, 7)}; turn and wake counts reset.`
  )
}

/**
 * Clears an open item's cap and counters so it may run again; null when the item is gone or closed.
 */
export function resumeBotItem(store: BotStore, itemId: string, now: () => number): BotItem | null {
  const item = store.getItem(itemId)
  if (item === null || !BOT_OPEN_ITEM_STATUSES.includes(item.status)) {
    return null
  }
  const resumed: BotItem = {
    ...item,
    status: 'working',
    cappedAt: null,
    question: null,
    turns: 0,
    rewakes: 0,
    updatedAt: now()
  }
  store.saveItem(resumed)
  store.addActivity(item.id, 'status', 'Resumed with fresh limits')
  return resumed
}

/** What a bot is told when its item resumes, with any answers its cap held back. */
export function resumedItemText(item: BotItem, heldAnswers: readonly string[]): string {
  const resumed = `[Quirky: your owner resumed item ${item.id} (#${item.number}) with fresh limits. Carry on.]`
  return heldAnswers.length === 0
    ? resumed
    : [
        resumed,
        '[Quirky: while it was paused, your owner answered your questions on it.]',
        ...heldAnswers
      ].join('\n')
}

/**
 * Counts a finished turn against the bot's usage and against the turn cap of the item the chat
 * carries, pausing the item at the cap. A chat whose session moved on counts only usage.
 */
export async function countBotItemTurn(
  deps: BotRuntimeDeps,
  chat: BotChat,
  sessionId: string,
  now: () => number
): Promise<void> {
  deps.store.addUsage(chat.botId, { turns: 1 })
  const current = deps.store.getChat(chat.id)
  if (current === null || current.sessionId !== sessionId) {
    return
  }
  deps.store.saveChat({ ...current, lastActiveAt: now() })
  const bot = deps.store.getBot(chat.botId)
  const itemId = current.itemId ?? null
  const item = itemId === null ? null : deps.store.getItem(itemId)
  if (
    bot === null ||
    item === null ||
    item.cappedAt !== null ||
    !BOT_OPEN_ITEM_STATUSES.includes(item.status) ||
    (current.kind === 'review' && !reviewItemIsEnrolled(deps, bot, item))
  ) {
    return
  }
  const counted: BotItem = { ...item, turns: item.turns + 1, updatedAt: now() }
  deps.store.saveItem(counted)
  if (counted.turns >= BOT_ITEM_TURN_CAP) {
    await capBotItem(deps, bot, counted, 'turns', now)
  }
}
