import { buildBotSeed } from '../../shared/bots/bot-seed'
import {
  BOT_ITEM_REWAKE_CAP,
  BOT_ITEM_TURN_CAP,
  BOT_SEED_JOURNAL_LINES
} from '../../shared/bots/bot-limits'
import type {
  BotChannelThread,
  BotChat,
  BotDefinition,
  BotItem,
  BotSessionRole
} from '../../shared/bots/bot-types'
import { BOT_OPEN_ITEM_STATUSES } from '../../shared/bots/bot-types'
import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import type { AvatarLaunchBinding, AvatarLaunchRecord } from '../avatar/avatar-launch-binding'
import type { AvatarToolProfile } from '../avatar/avatar-engine-launch'
import { verifyAvatarTools } from '../avatar/avatar-engine-launch'
import { createTimeOrderedId } from '../time-ordered-id'
import { BotHomeFiles, type BotHome } from './bot-home'
import type { BotStore } from './bot-store'
import { BotTriggerQueue, type BotTrigger } from './bot-trigger-queue'

export const PAUSE_ALL_KEY = 'pause-all'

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
  orphaned(input: { bot: BotDefinition; target: AvatarTarget }): void
  /** Whether a target a bot created still exists and runs, read as the bot's own chat session. */
  isLive(target: AvatarTarget, callerSessionId: string | null): Promise<boolean>
  /** Withdraws the open questions of these items from the avatar's inbox and Needs you. */
  cancelAsks(itemIds: string[]): void
}

export type BotRuntimeDeps = {
  store: BotStore
  launcher: BotChatLauncher
  avatar: BotAvatarPort
  toolProfile(sessionId: string): AvatarToolProfile
  toolFreeProfile(): AvatarToolProfile
  isBotHomeLocation(location: AvatarLaunchRecord['location']): boolean
  channelIsCurrent?(botId: string, thread: BotChannelThread): boolean
  purgeChannelSession?(sessionId: string): Promise<void>
  purgeChannelItemAsks?(itemId: string): void | Promise<void>
  removeBotChannels?(botId: string): Promise<void>
  /** Told when a bot is created or deleted, so cached home ids and the boundary refresh. */
  onBotsChanged?: () => void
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
  private sessions: Set<string> | null = null
  protected readonly queue: BotTriggerQueue

  constructor(protected readonly deps: BotRuntimeDeps) {
    this.queue = new BotTriggerQueue(deps.store)
  }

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
    const outsider = chat.channel?.outsider
    if ((chat.kind === 'slack' || chat.kind === 'gmail') && chat.channel?.kind !== chat.kind) {
      return null
    }
    if (
      chat.channel !== undefined &&
      this.deps.channelIsCurrent?.(bot.id, chat.channel) === false
    ) {
      return null
    }
    return outsider == null
      ? { botId: bot.id, chatId: chat.id, origin: 'owner' }
      : { botId: bot.id, chatId: chat.id, origin: 'outsider', outsider }
  }

  /** Whether a session is a bot's; answered from memory, since the RPC boundary asks per request. */
  isBotSession(sessionId: string): boolean {
    this.sessions ??= new Set([
      ...this.deps.store
        .listSessionChats()
        .flatMap((chat) => (chat.sessionId === null ? [] : [chat.sessionId])),
      ...this.deps.store.listRetiredChannelSessionIds()
    ])
    return (
      this.toolFree.has(sessionId) || this.launching.has(sessionId) || this.sessions.has(sessionId)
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
          if (
            chat.channel !== undefined &&
            this.deps.channelIsCurrent?.(chat.botId, chat.channel) === false
          ) {
            throw new Error('This bot chat is no longer bound to its channel.')
          }
          return this.deps.toolProfile(record.sessionId)
        }
        if (this.isBotSession(record.sessionId)) {
          throw new Error('This bot session was replaced; its transcript is read-only.')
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
      if (!this.queue.push(trigger)) {
        await this.queueOverflowed(trigger)
      }
      return null
    }
    const { channel } = trigger
    const chatId =
      trigger.chatId ??
      (trigger.kind === 'home'
        ? this.homeChat(bot.id)?.id
        : trigger.kind === 'pull-request' && trigger.itemId !== undefined
          ? (this.store.getItem(trigger.itemId)?.chatId ?? undefined)
          : undefined)
    let existing =
      channel === undefined
        ? chatId === undefined
          ? null
          : this.store.getChat(chatId)
        : this.store.chatByChannelThread(bot.id, channel.bindingId, channel.threadId)
    if (existing !== null && existing.botId !== bot.id) {
      return null
    }
    const sourceThread = channel ?? existing?.channel
    if (
      sourceThread !== undefined &&
      this.deps.channelIsCurrent?.(bot.id, sourceThread) === false
    ) {
      return null
    }
    const itemId = trigger.itemId ?? existing?.itemId
    const item = itemId == null ? null : this.store.getItem(itemId)
    if (item?.askedBy === 'outsider' && channel === undefined && existing?.channel === undefined) {
      return null
    }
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
    if (channel?.outsider != null && existing?.channel?.outsider === null) {
      const sessionId = existing.sessionId
      existing = this.store.retireChannelSession(existing, channel)
      if (sessionId !== null) {
        await this.deps.launcher.close(sessionId)
      }
    }
    if (
      channel?.gmailReplyTo !== undefined &&
      existing?.channel?.kind === 'gmail' &&
      existing.channel.gmailReplyTo === undefined
    ) {
      existing = {
        ...existing,
        channel: { ...existing.channel, gmailReplyTo: channel.gmailReplyTo }
      }
      this.store.saveChat(existing)
    }
    if (existing !== null && existing.sessionId !== null) {
      const sent = await this.deps.launcher.send(existing.sessionId, trigger.text)
      if (sent) {
        const touched: BotChat = {
          ...(this.store.getChat(existing.id) ?? existing),
          lastActiveAt: this.now(),
          ...(trigger.itemId === undefined ? {} : { itemId: trigger.itemId })
        }
        this.deps.store.saveChat(touched)
        return touched
      }
      if (existing.channel !== undefined) {
        existing = this.store.retireChannelSession(existing)
      } else {
        this.warn('a bot chat refused a turn; starting a new chat instead', { chatId: existing.id })
        existing = null
      }
    }
    const started = await this.startChat(bot, trigger, existing)
    if (trigger.kind === 'pull-request' && trigger.itemId !== undefined) {
      this.linkItemChat(trigger.itemId, started.id)
    }
    return started
  }

  /** Points a PR item at the chat that follows it, so its later events wake the same chat. */
  private linkItemChat(itemId: string, chatId: string): void {
    const item = this.store.getItem(itemId)
    if (item !== null && item.chatId !== chatId) {
      this.store.saveItem({ ...item, chatId, updatedAt: this.now() })
    }
  }

  private async startChat(
    bot: BotDefinition,
    trigger: BotTrigger,
    existing: BotChat | null
  ): Promise<BotChat> {
    const home = await this.deps.launcher.ensureHome(bot)
    const files = this.homeFiles(bot.id, home.folderPath)
    const at = this.now()
    const sessionId = this.deps.launcher.mintSessionId()
    const chat: BotChat = {
      id: existing?.id ?? createTimeOrderedId('bchat_', at),
      botId: bot.id,
      kind: existing?.kind ?? trigger.kind,
      title: existing?.title ?? trigger.title,
      sessionId,
      tabId: null,
      itemId: trigger.itemId ?? existing?.itemId ?? null,
      createdAt: existing?.createdAt ?? at,
      lastActiveAt: at
    }
    const channel = existing?.channel ?? trigger.channel
    if (channel !== undefined) {
      chat.channel = channel
    }
    const outsider = channel?.outsider != null
    const prompt = buildBotSeed({
      bot,
      chatKind: chat.kind,
      memory: outsider ? '' : await files.readMemory(),
      journal: outsider ? [] : await files.recentJournal(BOT_SEED_JOURNAL_LINES),
      openItems: outsider ? [] : this.deps.store.listOpenItems(bot.id),
      outsider,
      trigger: trigger.text
    })
    this.launching.add(sessionId)
    try {
      this.deps.store.saveChat(chat)
      this.sessions?.add(sessionId)
      const launched = await this.deps.launcher.launch({
        home,
        sessionId,
        prompt,
        model: bot.model,
        title: `${bot.name} · ${chat.title}`
      })
      const started = { ...(this.store.getChat(chat.id) ?? chat), tabId: launched.tabId }
      this.deps.store.saveChat(started)
      return started
    } finally {
      this.launching.delete(sessionId)
    }
  }

  /** What happens to a trigger a full queue turned away; the runtime closes its item with a note. */
  protected queueOverflowed(_trigger: BotTrigger): Promise<void> {
    return Promise.resolve()
  }

  /**
   * Delivers up to `limit` of what queued while the bot was paused or the Mac slept, oldest first.
   * The scheduler calls it each tick, so a long queue drains a few at a time.
   */
  async flushSome(botId: string, limit: number): Promise<number> {
    return this.serialized(async () => {
      let count = 0
      while (count < limit && this.isRunnable(botId)) {
        const trigger = this.queue.list(botId)[0]
        if (trigger === undefined) {
          break
        }
        await this.deliverNow(trigger)
        this.queue.take(botId, 1)
        count++
      }
      return count
    })
  }

  /** Puts a trigger whose delivery failed back at the front of the bot's queue. */
  requeue(trigger: BotTrigger): void {
    this.queue.requeue(trigger)
  }

  queuedCount(botId: string): number {
    return this.queue.count(botId)
  }

  // turns, usage and caps

  /**
   * Counts a finished turn against the bot's usage and against the turn cap of the item the chat's
   * trigger carries (or the item the chat opened), from the chat's first turn.
   */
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
      const current = this.deps.store.getChat(chat.id)
      if (current === null || current.sessionId !== sessionId) {
        return
      }
      this.deps.store.saveChat({ ...current, lastActiveAt: this.now() })
      const bot = this.deps.store.getBot(chat.botId)
      const itemId = current.itemId ?? null
      const item = itemId === null ? null : this.deps.store.getItem(itemId)
      if (
        bot === null ||
        item === null ||
        item.cappedAt !== null ||
        !BOT_OPEN_ITEM_STATUSES.includes(item.status)
      ) {
        return
      }
      const counted: BotItem = { ...item, turns: item.turns + 1, updatedAt: this.now() }
      this.deps.store.saveItem(counted)
      if (counted.turns >= BOT_ITEM_TURN_CAP) {
        await this.cap(bot, counted, 'turns')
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

  /**
   * Starts a PR item's turn and wake counts again after a new commit, the progress that earns
   * fresh limits. A capped item stays capped until you or the avatar resume it.
   */
  resetItemCounts(itemId: string, headSha: string): Promise<void> {
    return this.serialized(async () => {
      const item = this.deps.store.getItem(itemId)
      if (
        item === null ||
        item.cappedAt !== null ||
        !BOT_OPEN_ITEM_STATUSES.includes(item.status) ||
        (item.turns === 0 && item.rewakes === 0)
      ) {
        return
      }
      this.deps.store.saveItem({ ...item, turns: 0, rewakes: 0, updatedAt: this.now() })
      this.deps.store.addActivity(
        item.id,
        'status',
        `New commit ${headSha.slice(0, 7)}; turn and wake counts reset.`
      )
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
    let timer: ReturnType<typeof setTimeout> | null = null
    const done = new Promise<boolean>((resolve) => {
      this.toolFree.set(sessionId, resolve)
      timer = setTimeout(() => resolve(false), timeoutMs)
      timer.unref()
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
      if (timer !== null) {
        clearTimeout(timer)
      }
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
