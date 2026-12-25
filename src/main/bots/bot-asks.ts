import { randomUUID } from 'node:crypto'
import {
  isTerminalAskStatus,
  type AskAnswer
} from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import {
  BOT_OPEN_ITEM_STATUSES,
  type BotDefinition,
  type BotItem
} from '../../shared/bots/bot-types'
import type { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import type { BotRuntime } from './bot-runtime'
import { deliverBotOccurrence } from './bot-delivery-occurrence'
import { answersHeldByCap } from './bot-item-limits'

export const BOT_ASK_REQUEST_ID_PREFIX = 'bot-ask:'
const ASK_KEY_PREFIX = 'ask:'
const ITEM_ASKS_KEY_PREFIX = 'item-asks:'
const QUESTION_ID = 'answer'

type AskReason = 'cap' | 'question' | 'expired'
/** Raises a bot's question to the avatar's inbox, or to Needs you when the avatar is off. */
export type BotAskPort = {
  ask(input: {
    bot: BotDefinition
    item: BotItem
    question: string
    options: string[]
    reason: AskReason
  }): Promise<{ askId: string }>
  openAsks(itemId: string): string[]
}

/** `question` is absent on asks an older build stored. */
type PendingAsk = { botId: string; itemId: string; reason: AskReason; question?: string }

export type BotAskRegistry = Pick<AskRegistry, 'register' | 'waitChunk' | 'onAskChanged' | 'cancel'>

function answerText(answer: AskAnswer | undefined): string | null {
  if (answer === undefined) {
    return null
  }
  if ('values' in answer) {
    return answer.values.join(', ')
  }
  return String(answer.value)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isPendingAsk(value: unknown): value is PendingAsk {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'botId') === 'string' &&
    typeof Reflect.get(value, 'itemId') === 'string' &&
    ['cap', 'question', 'expired'].includes(String(Reflect.get(value, 'reason'))) &&
    ['string', 'undefined'].includes(typeof Reflect.get(value, 'question'))
  )
}

/**
 * A bot's questions through Quirky's ask registry. A registered ask is offered to the avatar's
 * inbox like any agent's ask, so the avatar settles it under a rule or batches it to you, and it
 * goes straight to Needs you when the avatar is off. The answer, from any device, comes back to the
 * chat that asked.
 */
export class BotAsks implements BotAskPort {
  private stop: (() => void) | null = null

  constructor(
    private readonly runtime: BotRuntime,
    private readonly registry: () => BotAskRegistry,
    private readonly warn: (message: string, fields?: Record<string, unknown>) => void
  ) {}

  start(): void {
    if (this.stop !== null) {
      return
    }
    this.stop = this.registry().onAskChanged((event) => {
      if (isTerminalAskStatus(event.status)) {
        this.settle(event.askId)
      }
    })
    void this.settleMissed().catch((error: unknown) =>
      this.warn('saved bot questions could not be checked', { error: errorText(error) })
    )
  }

  dispose(): void {
    this.stop?.()
    this.stop = null
  }

  async ask(input: {
    bot: BotDefinition
    item: BotItem
    question: string
    options: string[]
    reason: AskReason
  }): Promise<{ askId: string }> {
    const header = `${input.bot.name} · Item ${input.item.number}`
    const spec: AskSpec = {
      questions: [
        input.options.length > 0
          ? {
              id: QUESTION_ID,
              type: 'select',
              header,
              question: input.question,
              required: true,
              options: input.options.map((option) => ({ value: option, label: option }))
            }
          : {
              id: QUESTION_ID,
              type: 'text',
              header,
              question: input.question,
              required: true,
              multiline: true
            }
      ]
    }
    const { askId } = await this.registry().register(
      spec,
      { paneKey: null, worktreeId: null },
      { requestId: `${BOT_ASK_REQUEST_ID_PREFIX}${input.item.id}:${randomUUID()}` }
    )
    if (
      input.item.askedBy === 'outsider' &&
      this.runtime.store.getItem(input.item.id)?.chatId == null
    ) {
      this.registry().cancel(askId, 'agent')
      return { askId }
    }
    const pending: PendingAsk = {
      botId: input.bot.id,
      itemId: input.item.id,
      reason: input.reason,
      question: input.item.question ?? input.question
    }
    const { store } = this.runtime
    store.setSetting(`${ASK_KEY_PREFIX}${askId}`, pending)
    store.setSetting(`${ITEM_ASKS_KEY_PREFIX}${input.item.id}`, [
      ...this.openAsks(input.item.id),
      askId
    ])
    return { askId }
  }

  /** The ask ids still open for an item. */
  openAsks(itemId: string): string[] {
    const ids = this.runtime.store.getSetting(`${ITEM_ASKS_KEY_PREFIX}${itemId}`)
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  }

  /** Withdraws an item's open asks, so a closed or deleted item leaves Needs you and the avatar's inbox. */
  cancelForItem(itemId: string): void {
    const { store } = this.runtime
    for (const askId of this.openAsks(itemId)) {
      store.deleteSetting(`${ASK_KEY_PREFIX}${askId}`)
      try {
        this.registry().cancel(askId, 'agent')
      } catch (error) {
        this.warn('a bot question could not be withdrawn', {
          askId,
          error: errorText(error)
        })
      }
    }
    store.deleteSetting(`${ITEM_ASKS_KEY_PREFIX}${itemId}`)
  }

  private forget(askId: string, itemId: string): void {
    const { store } = this.runtime
    store.setSetting(`${ASK_KEY_PREFIX}${askId}`, null)
    store.setSetting(
      `${ITEM_ASKS_KEY_PREFIX}${itemId}`,
      this.openAsks(itemId).filter((id) => id !== askId)
    )
  }

  /** Settles questions that ended before `start` subscribed; the registry never repeats an event. */
  private async settleMissed(): Promise<void> {
    const { store } = this.runtime
    const items = store.listBots().flatMap((bot) => store.listOpenItems(bot.id))
    for (const item of items) {
      for (const askId of this.openAsks(item.id)) {
        try {
          const { status } = await this.registry().waitChunk(askId, 0, new AbortController().signal)
          if (isTerminalAskStatus(status) && !this.settle(askId)) {
            this.forget(askId, item.id)
          }
        } catch (error) {
          this.warn('a saved bot question could not be checked', { askId, error: errorText(error) })
        }
      }
    }
  }

  /** Takes an ended ask off its item and applies its answer once; false when it has no saved record. */
  private settle(askId: string): boolean {
    const pending = this.runtime.store.getSetting(`${ASK_KEY_PREFIX}${askId}`)
    if (!isPendingAsk(pending)) {
      return false
    }
    this.forget(askId, pending.itemId)
    void this.answered(askId, pending).catch((error: unknown) =>
      this.warn('a bot answer could not be delivered', { askId, error: errorText(error) })
    )
    return true
  }

  /**
   * Applies an answer while the bot exists and the item is open, whatever its status: other
   * questions may be open too, or the item may have moved on. A late answer to a closed or deleted
   * item does nothing. An answer to a capped item is held for the wake that resumes it. A question
   * that ends unanswered still wakes the bot, which ended its turn to wait for it.
   */
  private async answered(askId: string, pending: PendingAsk): Promise<void> {
    const envelope = await this.registry().waitChunk(askId, 0, new AbortController().signal)
    const { store } = this.runtime
    const bot = store.getBot(pending.botId)
    const item = store.getItem(pending.itemId)
    if (
      bot === null ||
      bot.deletedAt !== null ||
      item === null ||
      item.botId !== bot.id ||
      !BOT_OPEN_ITEM_STATUSES.includes(item.status)
    ) {
      return
    }
    const answer =
      envelope.status === 'answered' || envelope.status === 'partial'
        ? answerText(envelope.answers[QUESTION_ID])
        : null
    if (answer === null) {
      store.addActivity(item.id, 'note', `Question ${envelope.status.replace('_', ' ')}`)
    }
    if (pending.reason === 'cap') {
      if (answer === null || item.cappedAt === null) {
        return
      }
      // read before this answer is recorded, so the bot isn't told "Resume" as an answer
      const held = answersHeldByCap(store, item)
      store.addActivity(item.id, 'answered', answer)
      await (answer === 'Resume'
        ? this.runtime.resumeAndWake(item.id, held)
        : this.runtime.cancelItem(item.id, 'Canceled at its cap'))
      return
    }
    if (answer !== null) {
      store.addActivity(item.id, 'answered', answer)
    }
    if (item.cappedAt !== null) {
      return
    }
    const nextAskId = this.openAsks(item.id).at(-1)
    const nextAsk =
      nextAskId === undefined ? null : store.getSetting(`${ASK_KEY_PREFIX}${nextAskId}`)
    store.saveItem({
      ...item,
      ...(isPendingAsk(nextAsk)
        ? { status: 'needs-you', question: nextAsk.question ?? item.question }
        : { status: 'working', question: null }),
      waitingOn: null,
      waitingSince: null,
      updatedAt: Date.now()
    })
    await deliverBotOccurrence(this.runtime, {
      occurrenceKey: `answer:${askId}`,
      source: 'owner-answer',
      trigger: {
        botId: item.botId,
        kind: 'home',
        title: item.title,
        askedBy: 'owner',
        itemId: item.id,
        ...(item.chatId === null ? {} : { chatId: item.chatId }),
        text:
          answer === null
            ? `[Quirky: the question on item ${item.id} (#${item.number}) ended and no answer reached you. That is not approval. Carry on without it, ask differently, or close the item.]`
            : `[Quirky: your owner answered your question on item ${item.id} (#${item.number}).]\n${answer}`
      }
    })
  }
}
