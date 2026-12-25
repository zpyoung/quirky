import { BOT_OPEN_ITEM_STATUSES, type BotItem } from '../../shared/bots/bot-types'
import { createTimeOrderedId } from '../time-ordered-id'
import type { BotRuntimeDeps } from './bot-chats'
import type { BotOccurrenceRuntime } from './bot-delivery-occurrence'
import { answersHeldByCap, resumedItemText } from './bot-item-limits'
import { reviewItemIsEnrolled } from './bot-review-chat-admission'
import type { BotRuntime } from './bot-runtime'

type ResumeRuntime = BotOccurrenceRuntime & Pick<BotRuntime, 'resumeItem'>
type ResumeDeps = Pick<BotRuntimeDeps, 'avatar' | 'reviewRepositoryIsCurrent' | 'store'>

/**
 * Clears an item's cap in the same write that takes in its wake as a durable delivery, so a bot
 * that can't take the wake now still gets it later. Null leaves the item as it was.
 */
export async function resumeCappedItem(
  runtime: ResumeRuntime,
  deps: ResumeDeps,
  itemId: string,
  cardAnswer?: string
): Promise<BotItem | null> {
  const { store } = deps
  const item = store.getItem(itemId)
  if (item === null || !BOT_OPEN_ITEM_STATUSES.includes(item.status)) {
    return null
  }
  const { botId, title } = item
  const review = item.reviewSource !== undefined
  if (review && !reviewItemIsEnrolled(deps, store.getBot(botId), item)) {
    return null
  }
  // read before the card's answer is recorded, so the bot isn't told "Resume" as an answer
  const text = resumedItemText(item, answersHeldByCap(store, item))
  const clearCap = (): boolean => {
    if (cardAnswer !== undefined) {
      store.addActivity(itemId, 'answered', cardAnswer)
    }
    return runtime.resumeItem(itemId) !== null
  }
  const runnable = runtime.isRunnable(botId)
  if (review && !runnable) {
    // a hosted review is never kept for a paused bot; its next transition wakes it
    clearCap()
  } else {
    const taken = runtime.deliveries.intake(
      {
        botId,
        occurrenceKey: `resume:${createTimeOrderedId('r')}`,
        source: 'owner-answer',
        trigger: {
          botId,
          kind: review ? 'review' : 'home',
          title,
          askedBy: 'owner',
          itemId,
          ...(item.chatId === null ? {} : { chatId: item.chatId }),
          text
        }
      },
      clearCap
    )
    if (taken !== 'admitted') {
      runtime.logUpdate(botId, { event: `delivery-${taken}`, title })
      return null
    }
  }
  // before the wake goes out, so a question it asks stays open
  deps.avatar.cancelAsks([itemId])
  if (runnable) {
    await runtime.flushSome(botId, 2)
  }
  return store.getItem(itemId)
}
