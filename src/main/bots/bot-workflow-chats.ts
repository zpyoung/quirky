import {
  BOT_OPEN_ITEM_STATUSES,
  type BotChat,
  type BotDefinition,
  type BotItem
} from '../../shared/bots/bot-types'
import type { WorkflowLineage } from '../../shared/issues/workflows/workflow-run-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { BotChats, errorText } from './bot-chats'
import {
  BotLaunchNotStartedError,
  type BotDeliverOutcome,
  type BotDeliveryAttempt
} from './bot-delivery-attempt'
import { newBotChatSeed } from './bot-chat-seed'
import type { BotDeliveryRow } from './bot-delivery-rows'
import { botChatAgent, botDispatchOrigin } from './bot-mercury-admission'
import type { BotTrigger } from './bot-trigger-queue'

const ALREADY_DELIVERED = 'workflow-delivered'

/** The bot chats plus the delivery of items a workflow hands to a bot. */
export class BotWorkflowChats extends BotChats {
  private readonly closeListeners = new Set<(item: BotItem) => void>()

  /** Told once for each item `closeItem` closes. */
  onItemClosed(listener: (item: BotItem) => void): () => void {
    this.closeListeners.add(listener)
    return () => {
      this.closeListeners.delete(listener)
    }
  }

  protected itemClosed(closed: BotItem): void {
    for (const listener of this.closeListeners) {
      try {
        listener(closed)
      } catch (error) {
        this.warn('an item-closed listener failed', { error: errorText(error) })
      }
    }
  }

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
   * not. It never sends into an existing session. A bot that can't take it now, or whose turns
   * are metered, gets it as a durable delivery, admitted and settled by the drain; it counts as
   * delivered only once the drain accepts its receipt. Throws when it cannot tell.
   */
  deliverWorkflowItem(itemId: string): Promise<'delivered' | 'queued'> {
    const botId = this.deps.store.getItem(itemId)?.botId ?? `item:${itemId}`
    return this.serialized(botId, async () => {
      const outcome = await this.deliverWorkflowNow(itemId, undefined)
      switch (outcome.kind) {
        case 'delivered':
          outcome.charge()
          return 'delivered'
        case 'dropped':
          return outcome.reason === ALREADY_DELIVERED ? 'delivered' : 'queued'
        case 'deferred':
          return 'queued'
        case 'refused':
          throw new Error(outcome.reason)
      }
    })
  }

  protected override deliverQueued(
    trigger: BotTrigger,
    attempt: BotDeliveryAttempt
  ): Promise<BotDeliverOutcome> {
    if (trigger.workflow !== true || trigger.itemId === undefined) {
      return super.deliverQueued(trigger, attempt)
    }
    return this.deliverWorkflowNow(trigger.itemId, attempt)
  }

  /** One workflow delivery; `attempt` is the drain's, already admitted and metered. */
  private async deliverWorkflowNow(
    itemId: string,
    attempt: BotDeliveryAttempt | undefined
  ): Promise<BotDeliverOutcome> {
    const { store } = this.deps
    const item = store.getItem(itemId)
    const info = store.workflow.info(itemId)
    const bot = item === null ? null : store.getBot(item.botId)
    if (item === null || info === null || bot === null || bot.deletedAt !== null) {
      if (attempt !== undefined) {
        return { kind: 'dropped', reason: 'workflow-item-gone' }
      }
      throw new Error('This workflow item cannot be delivered.')
    }
    const { delivery } = info
    if (delivery.state === 'delivered') {
      return { kind: 'dropped', reason: ALREADY_DELIVERED }
    }
    if (!BOT_OPEN_ITEM_STATUSES.includes(item.status)) {
      return { kind: 'dropped', reason: 'item-closed' }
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
    const metered = this.meteringRequired(trigger)
    if (attempt === undefined && (metered || !this.isRunnable(bot.id))) {
      await this.queueWorkflowItem(trigger, itemId)
      return { kind: 'deferred' }
    }
    if (!this.isRunnable(bot.id)) {
      return { kind: 'deferred' }
    }
    if (delivery.state === 'sending' && delivery.sessionId !== null && delivery.chatId !== null) {
      const ids = { sessionId: delivery.sessionId, chatId: delivery.chatId }
      if (await this.sessionExists(ids.sessionId)) {
        if (metered && attempt !== undefined) {
          return this.reconcileWorkflowLaunch(bot, trigger, ids, attempt)
        }
        store.workflow.setDelivery(itemId, { state: 'delivered', ...ids })
        return { kind: 'dropped', reason: ALREADY_DELIVERED }
      }
      return this.launchWorkflowChat(bot, trigger, ids, attempt)
    }
    const ids = {
      sessionId: this.deps.launcher.mintSessionId(botChatAgent(this.deps.mercury, bot.id)),
      chatId: createTimeOrderedId('bchat_', this.now())
    }
    store.workflow.setDelivery(itemId, { state: 'sending', ...ids })
    return this.launchWorkflowChat(bot, trigger, ids, attempt)
  }

  /** Keeps the item as one durable delivery, keyed by the item so a repeat finds it waiting. */
  private async queueWorkflowItem(trigger: BotTrigger, itemId: string): Promise<void> {
    const { store } = this.deps
    const info = store.workflow.info(itemId)
    if (info === null || info.delivery.state !== 'pending') {
      // a sending item keeps its minted ids; its row, already taken in, finds them
      if (info?.delivery.state === 'sending') {
        this.deliveries.intake({
          botId: trigger.botId,
          occurrenceKey: `workflow:${itemId}`,
          source: 'deferred',
          trigger
        })
      }
      return
    }
    const { delivery } = info
    const result = this.deliveries.intake(
      {
        botId: trigger.botId,
        occurrenceKey: `workflow:${itemId}`,
        source: 'deferred',
        trigger
      },
      () => {
        store.workflow.setDelivery(itemId, { ...delivery, state: 'queued' })
        return true
      }
    )
    if (result === 'full') {
      await this.queueOverflowed(trigger)
    } else if (result === 'admitted') {
      this.deliveryQueued()
    }
  }

  private async launchWorkflowChat(
    bot: BotDefinition,
    trigger: BotTrigger,
    ids: { sessionId: string; chatId: string },
    attempt: BotDeliveryAttempt | undefined
  ): Promise<BotDeliverOutcome> {
    const started = await this.startChat(bot, trigger, null, undefined, attempt, undefined, ids)
    if (started === null) {
      return { kind: 'dropped', reason: 'superseded' }
    }
    const clientMessageId =
      botChatAgent(this.deps.mercury, bot.id) === 'claude' ? null : (attempt?.operationId ?? null)
    return this.workflowDelivered(bot, trigger, ids, started, clientMessageId)
  }

  /** The outcome the drain settles by receipt; its charge runs once, when the receipt is accepted,
   *  and only then has the item reached the bot. */
  private workflowDelivered(
    bot: BotDefinition,
    trigger: BotTrigger,
    ids: { sessionId: string; chatId: string },
    chat: BotChat,
    clientMessageId: string | null
  ): BotDeliverOutcome {
    const { itemId } = trigger
    return {
      kind: 'delivered',
      chat,
      sessionId: ids.sessionId,
      clientMessageId,
      charge: () => {
        if (itemId !== undefined) {
          this.deps.store.workflow.setDelivery(itemId, { state: 'delivered', ...ids })
        }
        this.chargeWake(bot.id, null)
      }
    }
  }

  /**
   * A Mercury chat an earlier attempt launched. Its record proves the launch, not that its first
   * prompt was admitted, so only the receipt for that prompt's own identity settles it. Nothing is
   * sent again unless that receipt proves the owner never admitted it, and then only under the same
   * identity, by this attempt, which admission and the budget let through again. Anything Quirky
   * can't prove stays held, visible and reconciled by receipt later.
   */
  private async reconcileWorkflowLaunch(
    bot: BotDefinition,
    trigger: BotTrigger,
    ids: { sessionId: string; chatId: string },
    attempt: BotDeliveryAttempt
  ): Promise<BotDeliverOutcome> {
    const held: BotDeliverOutcome = { kind: 'refused', reason: 'workflow-launch-unproven' }
    const prior = attempt.prior
    const chat = this.store.getChat(ids.chatId)
    if (
      chat === null ||
      chat.sessionId !== ids.sessionId ||
      prior?.sessionId !== ids.sessionId ||
      prior.receiver !== 'mercury' ||
      prior.clientMessageId === null
    ) {
      return held
    }
    const identity = prior.clientMessageId
    const pending = this.receipt(ids.sessionId, identity, 'mercury')
    if (pending === null) {
      return held
    }
    const proof = await pending.then(
      (lookup) => lookup.state,
      () => 'unknown' as const
    )
    if (!attempt.dispatching(ids.sessionId, identity, 'mercury')) {
      return { kind: 'dropped', reason: 'superseded' }
    }
    if (proof === 'absent') {
      const home = await this.deps.launcher.ensureHome(bot)
      const { prompt } = await newBotChatSeed({
        files: this.homeFiles(bot.id, home.folderPath),
        openItems: () => this.deps.store.listOpenItems(bot.id),
        bot,
        trigger,
        existing: chat,
        review: false,
        sessionId: ids.sessionId,
        chatId: ids.chatId,
        at: this.now()
      })
      const sent = await this.deps.launcher.send(
        ids.sessionId,
        prompt,
        undefined,
        identity,
        botDispatchOrigin(trigger)
      )
      if (!sent) {
        throw new BotLaunchNotStartedError(new Error('the chat refused the first prompt again'))
      }
    }
    // accepted or unknown: the drain asks the same receipt and accepts it once or keeps it held
    return this.workflowDelivered(bot, trigger, ids, chat, identity)
  }

  /** A workflow item whose lost acknowledgement a late receipt proved is delivered after all. */
  override chargeRecovered(row: BotDeliveryRow): void {
    super.chargeRecovered(row)
    const itemId = row.trigger?.workflow === true ? row.trigger.itemId : undefined
    const delivery = itemId === undefined ? null : this.deps.store.workflow.info(itemId)?.delivery
    if (
      itemId !== undefined &&
      delivery?.state === 'sending' &&
      delivery.sessionId !== null &&
      delivery.sessionId === row.sessionId &&
      delivery.chatId !== null
    ) {
      this.deps.store.workflow.setDelivery(itemId, {
        state: 'delivered',
        sessionId: delivery.sessionId,
        chatId: delivery.chatId
      })
    }
  }

  private async sessionExists(sessionId: string): Promise<boolean> {
    const probe = this.deps.launcher.sessionExists
    if (probe === undefined) {
      throw new Error('This host cannot tell whether a bot chat was launched.')
    }
    return probe.call(this.deps.launcher, sessionId)
  }
}
