import type { BotChat } from '../../shared/bots/bot-types'
import { verifyAvatarTools } from '../avatar/avatar-engine-launch'
import type { AvatarLaunchBinding } from '../avatar/avatar-launch-binding'
import type { BotRuntimeDeps } from './bot-chats'
import { reviewItemIsEnrolled } from './bot-review-chat-admission'

type BotChatLaunchState = {
  launching: ReadonlyMap<string, BotChat['kind']>
  toolFree: ReadonlyMap<string, (finished: boolean) => void>
  rejected: Set<string>
  isBotSession(sessionId: string): boolean
  warn(message: string, fields?: Record<string, unknown>): void
}

export function createBotChatLaunchBinding(
  deps: BotRuntimeDeps,
  { launching, toolFree, rejected, isBotSession, warn }: BotChatLaunchState
): AvatarLaunchBinding {
  const { store, launcher } = deps
  return {
    profileFor: (record) => {
      const { sessionId } = record
      const starting = launching.get(sessionId)
      if (toolFree.has(sessionId)) {
        return deps.toolFreeProfile()
      }
      if (starting !== undefined && starting !== 'review') {
        return deps.toolProfile(sessionId)
      }
      const chat = store.chatBySession(sessionId)
      if (chat !== null) {
        const bot = store.getBot(chat.botId)
        if (bot === null || bot.deletedAt !== null) {
          throw new Error('This bot was deleted; its chats stay readable but never run again.')
        }
        if (
          chat.channel !== undefined &&
          deps.channelIsCurrent?.(chat.botId, chat.channel) === false
        ) {
          throw new Error('This bot chat is no longer bound to its channel.')
        }
        if (chat.kind === 'review') {
          const item = chat.itemId == null ? null : store.getItem(chat.itemId)
          if (!reviewItemIsEnrolled(deps, bot, item)) {
            throw new Error('This review chat is no longer configured.')
          }
          return deps.toolFreeProfile()
        }
        return deps.toolProfile(sessionId)
      }
      if (isBotSession(sessionId)) {
        throw new Error('This bot session was replaced; its transcript is read-only.')
      }
      if (deps.isBotHomeLocation(record.location)) {
        throw new Error("This chat is in a bot's home, where only that bot runs.")
      }
      return null
    },
    reviewHandoverFence: (sessionId) => {
      if (!isBotSession(sessionId)) {
        return undefined
      }
      const chat = store.chatBySession(sessionId)
      if (chat?.kind !== 'review') {
        return undefined
      }
      const { itemId } = chat
      return () => {
        const current = store.getChat(chat.id)
        return (
          itemId != null &&
          current?.sessionId === sessionId &&
          current.itemId === itemId &&
          reviewItemIsEnrolled(deps, store.getBot(chat.botId), store.getItem(itemId))
        )
      }
    },
    isAvatarSession: isBotSession,
    observeInit: (sessionId, reportedTools) => {
      const finish = toolFree.get(sessionId)
      if (finish !== undefined) {
        if (!Array.isArray(reportedTools) || reportedTools.length > 0) {
          warn('a tool-free bot run reported tools; stopping it', { sessionId })
          finish(false)
        }
        return
      }
      const review = (launching.get(sessionId) ?? store.chatBySession(sessionId)?.kind) === 'review'
      if (review) {
        if (Array.isArray(reportedTools) && reportedTools.length === 0) {
          return
        }
        warn('a review chat reported tools; closing it', { sessionId })
      } else {
        const verdict = verifyAvatarTools(reportedTools)
        if (verdict.ok) {
          return
        }
        warn('a bot chat reported tools beyond its one tool; closing it', {
          sessionId,
          extra: verdict.extra,
          missing: verdict.missing
        })
      }
      rejected.add(sessionId)
      void launcher.close(sessionId).catch((error: unknown) =>
        warn('the rejected bot chat could not close', {
          error: error instanceof Error ? error.message : String(error)
        })
      )
    }
  }
}
