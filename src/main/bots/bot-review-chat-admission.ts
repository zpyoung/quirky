import { isSameBotReviewSource } from '../../shared/bots/bot-review'
import {
  BOT_OPEN_ITEM_STATUSES,
  type BotDefinition,
  type BotItem
} from '../../shared/bots/bot-types'
import type { BotRuntimeDeps } from './bot-chats'

type ReviewDeps = Pick<BotRuntimeDeps, 'store' | 'reviewRepositoryIsCurrent'>

export function reviewItemIsEnrolled(
  deps: ReviewDeps,
  bot: BotDefinition | null,
  item: BotItem | null
): boolean {
  return (
    bot?.deletedAt === null &&
    item?.reviewSource !== undefined &&
    item.botId === bot.id &&
    isSameBotReviewSource(bot.reviewSource, item.reviewSource) &&
    deps.reviewRepositoryIsCurrent?.(item.reviewSource) !== false
  )
}

export type ReviewWakeFence = { isCurrent(): boolean; beforeRun(): void }

export function reviewWakeFence(
  deps: ReviewDeps,
  botId: string,
  itemId: string | null | undefined,
  isRunnable: () => boolean
): ReviewWakeFence {
  const isCurrent = (): boolean => {
    const item = itemId == null ? null : deps.store.getItem(itemId)
    return (
      item !== null &&
      BOT_OPEN_ITEM_STATUSES.includes(item.status) &&
      isRunnable() &&
      reviewItemIsEnrolled(deps, deps.store.getBot(botId), item)
    )
  }
  return {
    isCurrent,
    beforeRun: () => {
      if (!isCurrent()) {
        throw new Error('This review chat is no longer configured.')
      }
    }
  }
}
