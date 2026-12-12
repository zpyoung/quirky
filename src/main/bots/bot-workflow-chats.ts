import {
  BOT_OPEN_ITEM_STATUSES,
  type BotChat,
  type BotDefinition,
  type BotItem
} from '../../shared/bots/bot-types'
import type { WorkflowLineage } from '../../shared/issues/workflows/workflow-run-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { BotChats } from './bot-chats'
import type { BotTrigger } from './bot-trigger-queue'

/** The bot chats plus the delivery of items a workflow hands to a bot. */
export class BotWorkflowChats extends BotChats {
  findItemsByExternalKey(externalKey: string): BotItem[] {
    return this.deps.store.workflow.findByExternalKey(externalKey)
  }

  /**
   * Hands a workflow step's work to a bot as a new item and delivers it, or returns the open item
   * the same step key already made. The bot's pause and queue apply as to any trigger.
   */
  async openItemForWorkflow(input: {
    botId: string
    title: string
    text: string
    externalKey: string
    attempt: number
    lineage: WorkflowLineage
  }): Promise<{ item: BotItem; delivered: boolean }> {
    const bot = this.deps.store.getBot(input.botId)
    if (bot === null || bot.deletedAt !== null) {
      throw new Error('This bot is not available.')
    }
    const { item } = this.deps.store.workflow.open(input)
    const outcome = await this.deliverWorkflowItem(item.id)
    return { item: this.deps.store.getItem(item.id) ?? item, delivered: outcome === 'delivered' }
  }

  /**
   * Delivers a workflow item's prompt in exactly one new chat. Each stage is recorded before and
   * after its effect, so a call after a crash either proves the launch happened or knows it did
   * not. It never sends into an existing session. Throws when it cannot tell.
   */
  deliverWorkflowItem(itemId: string): Promise<'delivered' | 'queued'> {
    return this.serialized(() => this.deliverWorkflowNow(itemId))
  }

  private async deliverWorkflowNow(itemId: string): Promise<'delivered' | 'queued'> {
    const { store } = this.deps
    const item = store.getItem(itemId)
    const info = store.workflow.info(itemId)
    const bot = item === null ? null : store.getBot(item.botId)
    if (item === null || info === null || bot === null || bot.deletedAt !== null) {
      throw new Error('This workflow item cannot be delivered.')
    }
    const { delivery } = info
    if (delivery.state === 'delivered') {
      return 'delivered'
    }
    if (!BOT_OPEN_ITEM_STATUSES.includes(item.status)) {
      return 'queued'
    }
    const trigger: BotTrigger = {
      botId: bot.id,
      kind: 'avatar',
      title: item.title,
      askedBy: 'avatar',
      itemId: item.id,
      workflow: true,
      text: `[Quirky: a workflow handed you item ${item.id} (#${item.number}).]\n${info.text}`
    }
    if (delivery.state === 'sending' && delivery.sessionId !== null && delivery.chatId !== null) {
      const ids = { sessionId: delivery.sessionId, chatId: delivery.chatId }
      if (await this.sessionExists(ids.sessionId)) {
        store.workflow.setDelivery(itemId, { state: 'delivered', ...ids })
        return 'delivered'
      }
      return this.launchWorkflowChat(bot, trigger, ids)
    }
    if (!this.isRunnable(bot.id)) {
      if (delivery.state === 'queued') {
        return 'queued'
      }
      const queued = store.workflow.atomically(() => {
        if (!this.queue.push(trigger)) {
          return false
        }
        store.workflow.setDelivery(itemId, { ...delivery, state: 'queued' })
        return true
      })
      if (!queued) {
        await this.queueOverflowed(trigger)
      }
      return 'queued'
    }
    const ids = {
      sessionId: this.deps.launcher.mintSessionId(),
      chatId: createTimeOrderedId('bchat_', this.now())
    }
    store.workflow.setDelivery(itemId, { state: 'sending', ...ids })
    return this.launchWorkflowChat(bot, trigger, ids)
  }

  private async launchWorkflowChat(
    bot: BotDefinition,
    trigger: BotTrigger,
    ids: { sessionId: string; chatId: string }
  ): Promise<'delivered'> {
    this.deps.store.addUsage(bot.id, { wakes: 1 })
    await this.startChat(bot, trigger, null, undefined, ids)
    if (trigger.itemId !== undefined) {
      this.deps.store.workflow.setDelivery(trigger.itemId, { state: 'delivered', ...ids })
    }
    return 'delivered'
  }

  private async sessionExists(sessionId: string): Promise<boolean> {
    const probe = this.deps.launcher.sessionExists
    if (probe === undefined) {
      throw new Error('This host cannot tell whether a bot chat was launched.')
    }
    return probe.call(this.deps.launcher, sessionId)
  }

  protected override deliverQueued(trigger: BotTrigger): Promise<BotChat | null> {
    if (trigger.workflow !== true || trigger.itemId === undefined) {
      return super.deliverQueued(trigger)
    }
    return this.deliverWorkflowNow(trigger.itemId).then(() => null)
  }
}
