import { buildBotSeed } from '../../shared/bots/bot-seed'
import {
  BOT_ITEM_REWAKE_CAP,
  BOT_ITEM_TURN_CAP,
  BOT_SEED_JOURNAL_LINES
} from '../../shared/bots/bot-limits'
import type {
  BotAsker,
  BotChat,
  BotChatKind,
  BotDefinition,
  BotItem,
  BotSessionRole
} from '../../shared/bots/bot-types'
import { BOT_CHAT_KIND_VALUES, BOT_OPEN_ITEM_STATUSES } from '../../shared/bots/bot-types'
import type { AvatarLaunchBinding, AvatarLaunchRecord } from '../avatar/avatar-launch-binding'
import type { AvatarToolProfile } from '../avatar/avatar-engine-launch'
import { verifyAvatarTools } from '../avatar/avatar-engine-launch'
import { createTimeOrderedId } from '../time-ordered-id'
import { BotHomeFiles, type BotHome } from './bot-home'
import type { BotStore } from './bot-store'

const PAUSE_ALL_KEY = 'pause-all'
const QUEUE_KEY_PREFIX = 'queue:'

/** What starts work in a bot: your Home chat message, the avatar's message, or a timer. */
export type BotTrigger = {
  botId: string
  kind: BotChatKind
  /** The words the chat reads first, after the seed for a new chat. */
  text: string
  title: string
  askedBy: BotAsker
  /** The item a timer or answer is for; its caps are checked before the chat wakes. */
  itemId?: string
  /** Send into this chat instead of starting a new one (answers, the Home chat). */
  chatId?: string
  /** A timer wake, which counts against the item's re-wake cap. */
  rewake?: boolean
}

/** How bot chats are made and reached; startup wires it to the host chat launch and turn send. */
export type BotChatLauncher = {
  ensureHome(bot: BotDefinition): Promise<BotHome>
  mintSessionId(): string
  launch(args: {
    home: BotHome
    sessionId: string
    prompt: string
    model: string | null
    title: string
  }): Promise<{ tabId: string | null }>
  /** A host turn into a running or idle chat, queued behind its current turn. */
  send(sessionId: string, text: string): Promise<boolean>
  close(sessionId: string): Promise<void>
  /** The text of the chat's newest assistant message, or null. */
  lastReply(sessionId: string): Promise<string | null>
}

/** What a bot reports to the avatar: quiet log updates, and items that wake it. */
export type BotAvatarPort = {
  logUpdate(botId: string, body: Record<string, unknown>): void
  /** A failure or cap: an ask the avatar settles or passes to you, or Needs you when it's down. */
  raise(input: {
    bot: BotDefinition
    item: BotItem
    question: string
    options: string[]
    reason: 'cap' | 'question' | 'expired'
  }): Promise<void>
  /** Shows a worker a deleted bot left running, so you decide whether to stop it. */
  orphaned(input: { bot: BotDefinition; targetKind: string; targetId: string }): void
}

export type BotRuntimeDeps = {
  store: BotStore
  launcher: BotChatLauncher
  avatar: BotAvatarPort
  toolProfile(sessionId: string): AvatarToolProfile
  toolFreeProfile(): AvatarToolProfile
  isBotHomeLocation(location: AvatarLaunchRecord['location']): boolean
  now?: () => number
  warn?: (message: string, fields?: Record<string, unknown>) => void
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The running half of bots on this desktop host: the gate's registry of bot sessions, one chat per trigger,
 * per-item caps, usage, pause and delete. Each chat is a session on the shared chat engine, started
 * from the bot's home and bound to the bot's one-tool profile.
 */
export class BotChats {
  private readonly homes = new Map<string, BotHomeFiles>()
  private readonly launching = new Set<string>()
  private readonly rejected = new Set<string>()
  private readonly toolFree = new Map<string, (finished: boolean) => void>()
  private chain: Promise<unknown> = Promise.resolve()

  constructor(protected readonly deps: BotRuntimeDeps) {}

  protected now(): number {
    return (this.deps.now ?? Date.now)()
  }

  protected warn(message: string, fields?: Record<string, unknown>): void {
    ;(this.deps.warn ?? ((text, extra) => console.warn(`[bots] ${text}`, extra ?? {})))(
      message,
      fields
    )
  }

  /** Runs `body` after every earlier delivery, so chats and counters change one at a time. */
  protected serialized<T>(body: () => Promise<T>): Promise<T> {
    const next = this.chain.then(body, body)
    this.chain = next.catch(() => undefined)
    return next
  }

  get store(): BotStore {
    return this.deps.store
  }

  // registry

  /** The bot role of a live bot session, or null. A deleted bot's chats keep no role. */
  roleOf(sessionId: string): BotSessionRole | null {
    if (this.rejected.has(sessionId)) {
      return null
    }
    const chat = this.deps.store.chatBySession(sessionId)
    if (chat === null) {
      return null
    }
    const bot = this.deps.store.getBot(chat.botId)
    if (bot === null || bot.deletedAt !== null) {
      return null
    }
    return { botId: bot.id, chatId: chat.id, origin: 'owner' }
  }

  isBotSession(sessionId: string): boolean {
    return (
      this.toolFree.has(sessionId) ||
      this.launching.has(sessionId) ||
      this.deps.store.chatBySession(sessionId) !== null
    )
  }

  /** Whether the bot may run now: it exists, isn't deleted, and neither it nor all bots are paused. */
  isRunnable(botId: string): boolean {
    const bot = this.deps.store.getBot(botId)
    return bot !== null && bot.deletedAt === null && !bot.paused && !this.allPaused()
  }

  allPaused(): boolean {
    return this.deps.store.getSetting(PAUSE_ALL_KEY) === true
  }

  /**
   * The launch binding for bot sessions. A bot chat gets its one-tool profile; any other chat in a
   * bot home refuses to launch, and so does a deleted bot's chat.
   */
  launchBinding(): AvatarLaunchBinding {
    return {
      profileFor: (record) => {
        if (this.toolFree.has(record.sessionId)) {
          return this.deps.toolFreeProfile()
        }
        if (this.launching.has(record.sessionId)) {
          return this.deps.toolProfile(record.sessionId)
        }
        const chat = this.deps.store.chatBySession(record.sessionId)
        if (chat !== null) {
          const bot = this.deps.store.getBot(chat.botId)
          if (bot === null || bot.deletedAt !== null) {
            throw new Error('This bot was deleted; its chats stay readable but never run again.')
          }
          return this.deps.toolProfile(record.sessionId)
        }
        if (this.deps.isBotHomeLocation(record.location)) {
          throw new Error("This chat is in a bot's home, where only that bot runs.")
        }
        return null
      },
      isAvatarSession: (sessionId) => this.isBotSession(sessionId),
      observeInit: (sessionId, reportedTools) => this.observeInit(sessionId, reportedTools)
    }
  }

  private observeInit(sessionId: string, reportedTools: unknown): void {
    if (this.toolFree.has(sessionId)) {
      if (!Array.isArray(reportedTools) || reportedTools.length > 0) {
        this.warn('a tool-free bot run reported tools; stopping it', { sessionId })
        this.toolFree.get(sessionId)?.(false)
      }
      return
    }
    const verdict = verifyAvatarTools(reportedTools)
    if (verdict.ok) {
      return
    }
    this.rejected.add(sessionId)
    this.warn('a bot chat reported tools beyond its one tool; closing it', {
      sessionId,
      extra: verdict.extra,
      missing: verdict.missing
    })
    void this.deps.launcher
      .close(sessionId)
      .catch((error: unknown) =>
        this.warn('the rejected bot chat could not close', { error: errorText(error) })
      )
  }

  // homes

  homeFiles(botId: string, folderPath: string): BotHomeFiles {
    let files = this.homes.get(botId)
    if (files === undefined || files.folderPath !== folderPath) {
      files = new BotHomeFiles(folderPath)
      this.homes.set(botId, files)
    }
    return files
  }

  home(bot: BotDefinition): Promise<BotHome> {
    return this.deps.launcher.ensureHome(bot)
  }

  async filesFor(bot: BotDefinition): Promise<BotHomeFiles> {
    const home = await this.deps.launcher.ensureHome(bot)
    return this.homeFiles(bot.id, home.folderPath)
  }

  // triggers

  /**
   * Delivers a trigger: queued while the bot or all bots are paused, refused for a capped item,
   * and otherwise sent into its chat or a new one started from the home.
   */
  deliver(trigger: BotTrigger): Promise<BotChat | null> {
    return this.serialized(() => this.deliverNow(trigger))
  }

  private async deliverNow(trigger: BotTrigger): Promise<BotChat | null> {
    const bot = this.deps.store.getBot(trigger.botId)
    if (bot === null || bot.deletedAt !== null) {
      return null
    }
    if (!this.isRunnable(bot.id)) {
      this.enqueue(trigger)
      return null
    }
    const item = trigger.itemId === undefined ? null : this.deps.store.getItem(trigger.itemId)
    if (item !== null && trigger.rewake === true) {
      const counted: BotItem = { ...item, rewakes: item.rewakes + 1, updatedAt: this.now() }
      this.deps.store.saveItem(counted)
      if (counted.rewakes > BOT_ITEM_REWAKE_CAP) {
        await this.cap(bot, counted, 'rewakes')
        return null
      }
    }
    if (item !== null && item.cappedAt !== null) {
      return null
    }
    this.deps.store.addUsage(bot.id, { wakes: 1 })
    const chatId =
      trigger.chatId ?? (trigger.kind === 'home' ? this.homeChat(bot.id)?.id : undefined)
    const existing = chatId === undefined ? null : this.deps.store.getChat(chatId)
    if (existing !== null && existing.sessionId !== null) {
      const sent = await this.deps.launcher.send(existing.sessionId, trigger.text)
      if (sent) {
        this.deps.store.saveChat({ ...existing, lastActiveAt: this.now() })
        return existing
      }
      this.warn('a bot chat refused a turn; starting a new chat instead', { chatId: existing.id })
    }
    return this.startChat(bot, trigger)
  }

  private async startChat(bot: BotDefinition, trigger: BotTrigger): Promise<BotChat> {
    const home = await this.deps.launcher.ensureHome(bot)
    const files = this.homeFiles(bot.id, home.folderPath)
    const at = this.now()
    const sessionId = this.deps.launcher.mintSessionId()
    const chat: BotChat = {
      id: createTimeOrderedId('bchat_', at),
      botId: bot.id,
      kind: trigger.kind,
      title: trigger.title,
      sessionId,
      tabId: null,
      createdAt: at,
      lastActiveAt: at
    }
    const prompt = buildBotSeed({
      bot,
      chatKind: trigger.kind,
      memory: await files.readMemory(),
      journal: await files.recentJournal(BOT_SEED_JOURNAL_LINES),
      openItems: this.deps.store.listOpenItems(bot.id),
      trigger: trigger.text
    })
    this.launching.add(sessionId)
    try {
      this.deps.store.saveChat(chat)
      const launched = await this.deps.launcher.launch({
        home,
        sessionId,
        prompt,
        model: bot.model,
        title: `${bot.name} · ${trigger.title}`
      })
      const started = { ...chat, tabId: launched.tabId }
      this.deps.store.saveChat(started)
      return started
    } finally {
      this.launching.delete(sessionId)
    }
  }

  private enqueue(trigger: BotTrigger): void {
    const key = `${QUEUE_KEY_PREFIX}${trigger.botId}`
    const queued = this.deps.store.getSetting(key)
    const list = Array.isArray(queued) ? queued : []
    this.deps.store.setSetting(key, [...list, trigger])
  }

  /** Delivers what queued while the bot was paused or the Mac slept, oldest first. */
  async flushQueue(botId: string): Promise<void> {
    if (!this.isRunnable(botId)) {
      return
    }
    const key = `${QUEUE_KEY_PREFIX}${botId}`
    const queued = this.deps.store.getSetting(key)
    this.deps.store.setSetting(key, [])
    for (const entry of Array.isArray(queued) ? queued : []) {
      if (isTrigger(entry) && entry.botId === botId) {
        await this.deliver(entry)
      }
    }
  }

  queuedCount(botId: string): number {
    const queued = this.deps.store.getSetting(`${QUEUE_KEY_PREFIX}${botId}`)
    return Array.isArray(queued) ? queued.length : 0
  }

  // turns, usage and caps

  /** Counts a finished turn of a bot chat against the bot's usage and its open items' turn caps. */
  onTurnCompleted(sessionId: string): void {
    const finished = this.toolFree.get(sessionId)
    if (finished !== undefined) {
      finished(true)
      return
    }
    const chat = this.deps.store.chatBySession(sessionId)
    if (chat === null) {
      return
    }
    void this.serialized(async () => {
      this.deps.store.addUsage(chat.botId, { turns: 1 })
      this.deps.store.saveChat({ ...chat, lastActiveAt: this.now() })
      const bot = this.deps.store.getBot(chat.botId)
      if (bot === null) {
        return
      }
      for (const item of this.deps.store.listOpenItems(chat.botId)) {
        if (item.chatId !== chat.id || item.cappedAt !== null) {
          continue
        }
        const counted: BotItem = { ...item, turns: item.turns + 1, updatedAt: this.now() }
        this.deps.store.saveItem(counted)
        if (counted.turns >= BOT_ITEM_TURN_CAP) {
          await this.cap(bot, counted, 'turns')
        }
      }
    }).catch((error: unknown) =>
      this.warn('a bot turn could not be counted', { error: errorText(error) })
    )
  }

  /** Pauses an item at a cap and tells the avatar; the bot never retries on its own. */
  protected async cap(
    bot: BotDefinition,
    item: BotItem,
    which: 'turns' | 'rewakes'
  ): Promise<void> {
    const limit = which === 'turns' ? BOT_ITEM_TURN_CAP : BOT_ITEM_REWAKE_CAP
    const reason =
      which === 'turns'
        ? `Item #${item.number} used ${limit} turns and paused.`
        : `Item #${item.number} was woken ${limit} times and paused.`
    const capped: BotItem = {
      ...item,
      status: 'needs-you',
      cappedAt: this.now(),
      question: reason,
      updatedAt: this.now()
    }
    this.deps.store.saveItem(capped)
    this.deps.store.addActivity(item.id, 'capped', reason)
    await this.deps.avatar.raise({
      bot,
      item: capped,
      question: `${bot.name} · Item ${item.number}: ${reason} Resume it with fresh limits, or cancel it?`,
      options: ['Resume', 'Cancel'],
      reason: 'cap'
    })
  }

  /** Clears an item's cap and counters, so it may run again. */
  resumeItem(itemId: string): BotItem | null {
    const item = this.deps.store.getItem(itemId)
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
      updatedAt: this.now()
    }
    this.deps.store.saveItem(resumed)
    this.deps.store.addActivity(item.id, 'status', 'Resumed with fresh limits')
    return resumed
  }

  /**
   * One tool-free model turn in the bot's home, for its tidy-up: no tools, no MCP server, and the
   * reply read back as text. The chat closes afterwards. Resolves null on a timeout or rejection.
   */
  async runToolFree(bot: BotDefinition, prompt: string, timeoutMs: number): Promise<string | null> {
    const home = await this.deps.launcher.ensureHome(bot)
    const sessionId = this.deps.launcher.mintSessionId()
    const done = new Promise<boolean>((resolve) => {
      this.toolFree.set(sessionId, resolve)
      setTimeout(() => resolve(false), timeoutMs).unref()
    })
    try {
      await this.deps.launcher.launch({
        home,
        sessionId,
        prompt,
        model: bot.model,
        title: `${bot.name} · Tidy-up`
      })
      return (await done) ? await this.deps.launcher.lastReply(sessionId) : null
    } finally {
      this.toolFree.delete(sessionId)
      await this.deps.launcher
        .close(sessionId)
        .catch((error: unknown) =>
          this.warn('a tidy-up chat could not close', { error: errorText(error) })
        )
    }
  }

  /** The bot's Home chat, where your messages count as your instructions. */
  homeChat(botId: string): BotChat | null {
    return this.deps.store.listChats(botId).find((chat) => chat.kind === 'home') ?? null
  }
}

function isTrigger(value: unknown): value is BotTrigger {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'botId') === 'string' &&
    typeof Reflect.get(value, 'text') === 'string' &&
    BOT_CHAT_KIND_VALUES.some((kind) => kind === Reflect.get(value, 'kind')) &&
    typeof Reflect.get(value, 'title') === 'string'
  )
}
