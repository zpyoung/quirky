import type { BotDefinition, BotItem } from '../../shared/bots/bot-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { BotChats, errorText } from './bot-chats'

export type { BotAvatarPort, BotChatLauncher, BotRuntimeDeps, BotTrigger } from './bot-chats'

/**
 * Every bot on this desktop host: the chats, registry and caps of `BotChats`, plus the changes you
 * make to a bot's definition, schedule and memory, pause and delete.
 */
export class BotRuntime extends BotChats {
  /** Raises a question about an item to the avatar's inbox, or to Needs you when it's off. */
  raise(
    bot: BotDefinition,
    item: BotItem,
    question: string,
    reason: 'cap' | 'question' | 'expired'
  ): Promise<void> {
    return this.deps.avatar.raise({ bot, item, question, options: [], reason })
  }

  /** A quiet update in the avatar's log; it never wakes the avatar. */
  logUpdate(botId: string, body: Record<string, unknown>): void {
    this.deps.avatar.logUpdate(botId, body)
  }

  /**
   * Undoes one memory change, only while MEMORY.md is still exactly what that change left, so a
   * newer edit is never lost. Returns false when it no longer applies.
   */
  async undoMemory(botId: string, rowId: string): Promise<boolean> {
    const bot = this.deps.store.getBot(botId)
    const row = this.deps.store.listMemoryHistory(botId).find((entry) => entry.id === rowId)
    if (bot === null || row === undefined || row.undone) {
      return false
    }
    const files = await this.filesFor(bot)
    const change = await files.changeMemory((current) =>
      current === row.after ? row.before : null
    )
    if (change === null) {
      return false
    }
    this.deps.store.saveMemoryHistory({ ...row, undone: true })
    this.deps.store.addMemoryHistory({
      botId,
      kind: 'undo',
      ...change,
      summary: `Undid: ${row.summary}`
    })
    return true
  }

  /** Starts the schedule you confirmed; its next run is computed on the next scheduler pass. */
  confirmSchedule(botId: string): BotDefinition | null {
    const bot = this.deps.store.getBot(botId)
    if (bot === null || bot.deletedAt !== null || bot.schedule === null) {
      return null
    }
    const next: BotDefinition = {
      ...bot,
      schedule: { ...bot.schedule, confirmedAt: this.now(), nextRunAt: null },
      updatedAt: this.now()
    }
    this.deps.store.saveBot(next)
    this.deps.avatar.logUpdate(botId, {
      event: 'schedule-confirmed',
      summary: bot.schedule.summary
    })
    return next
  }

  clearSchedule(botId: string): BotDefinition | null {
    const bot = this.deps.store.getBot(botId)
    if (bot === null || bot.deletedAt !== null) {
      return null
    }
    const next: BotDefinition = { ...bot, schedule: null, updatedAt: this.now() }
    this.deps.store.saveBot(next)
    return next
  }

  // definition lifecycle

  /** Creates a bot you confirmed and starts its Home chat, which opens on the first screen. */
  async create(input: {
    name: string
    instructions: string
    channels: BotDefinition['channels']
    template: string | null
    schedule: BotDefinition['schedule']
    model?: string | null
  }): Promise<BotDefinition> {
    const at = this.now()
    const bot: BotDefinition = {
      id: createTimeOrderedId('bot_', at),
      name: input.name,
      instructions: input.instructions,
      channels: input.channels,
      schedule: input.schedule,
      template: input.template,
      model: input.model ?? null,
      paused: false,
      createdAt: at,
      updatedAt: at,
      deletedAt: null
    }
    this.deps.store.saveBot(bot)
    this.deps.avatar.logUpdate(bot.id, { event: 'created', name: bot.name })
    await this.deps.launcher.ensureHome(bot)
    void this.deliver({
      botId: bot.id,
      kind: 'home',
      title: 'Home',
      askedBy: 'owner',
      text: '[Quirky: you were just created. Say in two or three lines what you will do and what you need from your owner to start, then end your turn.]'
    }).catch((error: unknown) =>
      this.warn('the new bot could not start its Home chat', { error: errorText(error) })
    )
    return bot
  }

  /** Applies a change you confirmed word for word: name, instructions, channels or model. */
  async update(
    botId: string,
    patch: Partial<Pick<BotDefinition, 'name' | 'instructions' | 'channels' | 'model'>>
  ): Promise<BotDefinition | null> {
    const bot = this.deps.store.getBot(botId)
    if (bot === null || bot.deletedAt !== null) {
      return null
    }
    const next: BotDefinition = { ...bot, ...patch, updatedAt: this.now() }
    this.deps.store.saveBot(next)
    await this.deps.launcher.ensureHome(next)
    this.deps.avatar.logUpdate(bot.id, { event: 'updated', fields: Object.keys(patch) })
    return next
  }

  async setPaused(botId: string, paused: boolean): Promise<BotDefinition | null> {
    const bot = this.deps.store.getBot(botId)
    if (bot === null || bot.deletedAt !== null) {
      return null
    }
    const next = { ...bot, paused, updatedAt: this.now() }
    this.deps.store.saveBot(next)
    this.deps.avatar.logUpdate(bot.id, { event: paused ? 'paused' : 'resumed' })
    if (!paused) {
      await this.flushQueue(botId)
    }
    return next
  }

  async setAllPaused(paused: boolean): Promise<void> {
    this.deps.store.setSetting(PAUSE_ALL_KEY, paused)
    this.deps.avatar.logUpdate('*', { event: paused ? 'paused-all' : 'resumed-all' })
    if (!paused) {
      for (const bot of this.deps.store.listBots()) {
        await this.flushQueue(bot.id)
      }
    }
  }

  /**
   * Deletes a bot: its open items and waits are canceled, its chats stay readable, and the workers
   * it launched keep running, each shown in Needs you as orphaned so you decide whether to stop it.
   */
  delete(botId: string): BotDefinition | null {
    const bot = this.deps.store.getBot(botId)
    if (bot === null || bot.deletedAt !== null) {
      return null
    }
    const at = this.now()
    const deleted: BotDefinition = { ...bot, deletedAt: at, paused: true, updatedAt: at }
    this.deps.store.saveBot(deleted)
    for (const item of this.deps.store.listOpenItems(botId)) {
      this.deps.store.saveItem({
        ...item,
        status: 'canceled',
        closeNote: 'Canceled when the bot was deleted',
        closedAt: at,
        updatedAt: at
      })
      this.deps.store.addActivity(item.id, 'status', 'Canceled when the bot was deleted')
    }
    for (const wait of this.deps.store.listPendingWaits(botId)) {
      this.deps.store.settleWait(wait.id, 'canceled')
    }
    this.deps.store.setSetting(`${QUEUE_KEY_PREFIX}${botId}`, [])
    for (const target of this.deps.store.listTargets(botId)) {
      if (target.kind === 'repo') {
        continue
      }
      this.deps.avatar.orphaned({ bot: deleted, targetKind: target.kind, targetId: target.id })
    }
    this.deps.avatar.logUpdate(botId, { event: 'deleted', name: bot.name })
    return deleted
  }
}
