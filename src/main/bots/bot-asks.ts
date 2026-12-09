import { randomUUID } from 'node:crypto'
import {
  isTerminalAskStatus,
  type AskAnswer
} from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type {
  AskRegistryEvent,
  AskSpec
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { BotDefinition, BotItem } from '../../shared/bots/bot-types'
import type { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import type { BotRuntime } from './bot-runtime'
import type { BotAskPort } from './bot-verb-runner'

export const BOT_ASK_REQUEST_ID_PREFIX = 'bot-ask:'
const ASK_KEY_PREFIX = 'ask:'
const QUESTION_ID = 'answer'

type AskReason = 'cap' | 'question' | 'expired'
type PendingAsk = { botId: string; itemId: string; reason: AskReason }

export type BotAskRegistry = Pick<AskRegistry, 'register' | 'waitChunk' | 'onAskChanged'>

function answerText(answer: AskAnswer | undefined): string | null {
  if (answer === undefined) {
    return null
  }
  if ('values' in answer) {
    return answer.values.join(', ')
  }
  return String(answer.value)
}

function isPendingAsk(value: unknown): value is PendingAsk {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'botId') === 'string' &&
    typeof Reflect.get(value, 'itemId') === 'string' &&
    ['cap', 'question', 'expired'].includes(String(Reflect.get(value, 'reason')))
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
    this.stop ??= this.registry().onAskChanged((event) => this.onEvent(event))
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
    const pending: PendingAsk = { botId: input.bot.id, itemId: input.item.id, reason: input.reason }
    this.runtime.store.setSetting(`${ASK_KEY_PREFIX}${askId}`, pending)
    return { askId }
  }

  private onEvent(event: AskRegistryEvent): void {
    if (!isTerminalAskStatus(event.status)) {
      return
    }
    const key = `${ASK_KEY_PREFIX}${event.askId}`
    const pending = this.runtime.store.getSetting(key)
    if (!isPendingAsk(pending)) {
      return
    }
    this.runtime.store.setSetting(key, null)
    void this.answered(event.askId, pending).catch((error: unknown) =>
      this.warn('a bot answer could not be delivered', {
        askId: event.askId,
        error: error instanceof Error ? error.message : String(error)
      })
    )
  }

  private async answered(askId: string, pending: PendingAsk): Promise<void> {
    const envelope = await this.registry().waitChunk(askId, 0, new AbortController().signal)
    const { store } = this.runtime
    const item = store.getItem(pending.itemId)
    if (item === null) {
      return
    }
    const answer =
      envelope.status === 'answered' || envelope.status === 'partial'
        ? answerText(envelope.answers[QUESTION_ID])
        : null
    if (answer === null) {
      store.addActivity(item.id, 'note', `Question ${envelope.status.replace('_', ' ')}`)
      return
    }
    store.addActivity(item.id, 'answered', answer)
    if (pending.reason === 'cap') {
      await this.answerCap(item, answer)
      return
    }
    store.saveItem({ ...item, status: 'working', question: null, updatedAt: Date.now() })
    await this.runtime.deliver({
      botId: item.botId,
      kind: 'home',
      title: item.title,
      askedBy: 'owner',
      itemId: item.id,
      ...(item.chatId === null ? {} : { chatId: item.chatId }),
      text: `[Quirky: your owner answered your question on item ${item.id} (#${item.number}).]\n${answer}`
    })
  }

  private async answerCap(item: BotItem, answer: string): Promise<void> {
    if (answer !== 'Resume') {
      const at = Date.now()
      const closed: BotItem = {
        ...item,
        status: 'canceled',
        closeNote: 'Canceled at its cap',
        closedAt: at,
        updatedAt: at
      }
      this.runtime.store.saveItem(closed)
      const bot = this.runtime.store.getBot(item.botId)
      if (bot !== null) {
        const line = await (await this.runtime.filesFor(bot)).appendJournal(closed, at)
        this.runtime.store.addActivity(item.id, 'journal', line)
      }
      return
    }
    const resumed = this.runtime.resumeItem(item.id)
    if (resumed === null) {
      return
    }
    await this.runtime.deliver({
      botId: item.botId,
      kind: 'home',
      title: item.title,
      askedBy: 'owner',
      itemId: item.id,
      ...(item.chatId === null ? {} : { chatId: item.chatId }),
      text: `[Quirky: your owner resumed item ${item.id} (#${item.number}) with fresh limits. Carry on.]`
    })
  }
}
