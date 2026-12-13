import type { BotReviewSource } from '../../shared/bots/bot-review'
import { BOT_ITEM_REWAKE_CAP } from '../../shared/bots/bot-limits'
import type {
  BotChannelThread,
  BotChat,
  BotDefinition,
  BotItem,
  BotSessionRole
} from '../../shared/bots/bot-types'
import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import type { AvatarLaunchBinding, AvatarLaunchRecord } from '../avatar/avatar-launch-binding'
import type { AvatarToolProfile } from '../avatar/avatar-engine-launch'
import { createBotChatLaunchBinding } from './bot-chat-launch-binding'
import { capBotItem, countBotItemTurn, resetBotItemCounts, resumeBotItem } from './bot-item-limits'
import { createTimeOrderedId } from '../time-ordered-id'
import { BotHomeFiles, type BotHome } from './bot-home'
import { reviewWakeFence, type ReviewWakeFence } from './bot-review-chat-admission'
import type { BotStore } from './bot-store'
import type { BotTrigger } from './bot-trigger-queue'
import type { BotDeliveryRow } from './bot-delivery-rows'
import { BotDeliveryStore } from './bot-delivery-store'
import type {
  BotDeliverOutcome,
  BotDeliveryAttempt,
  BotReceiptLookup
} from './bot-delivery-attempt'
import {
  botChatAgent,
  mercuryBlocksToolFree,
  type BotChatAgent,
  type BotMercuryPort
} from './bot-mercury-admission'
import {
  admitBotTrigger,
  botTriggerNeedsMetering,
  chargeBotWake,
  chargeRecoveredBotWake
} from './bot-delivery-charge'
import { runBotToolFree } from './bot-tool-free-run'
import { newBotChatSeed } from './bot-chat-seed'
import { prepareTriggerChat, triggerChat } from './bot-chat-routing'
import { botSessionRole } from './bot-session-role'
import { BotDeliveryDrain, type BotDeliveryBudget } from './bot-delivery-drain'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'

export const PAUSE_ALL_KEY = 'pause-all'

/** How bot chats are made and reached; startup wires it to the host chat launch and turn send. */
export type BotChatLauncher = {
  ensureHome(bot: BotDefinition): Promise<BotHome>
  mintSessionId(agent?: BotChatAgent): string
  launch(args: {
    home: BotHome
    sessionId: string
    prompt: string
    model: string | null
    title: string
    beforePrompt?: () => void
    agent?: BotChatAgent
    /** The host operation id a Mercury chat's first prompt goes out under. */
    operationId?: string
    /** Who the first prompt is from; a Mercury chat refuses a prompt without one. */
    origin?: MercuryDispatchOrigin
  }): Promise<{ tabId: string | null }>
  /** A host turn into a running or idle chat, queued behind its current turn. A retry under the
   *  same `operationId` is answered from the host's record instead of being sent again. `busy`:
   *  the Mercury profile's one-turn gate refused it before anything was submitted. */
  send(
    sessionId: string,
    text: string,
    beforeRun?: () => void,
    operationId?: string,
    origin?: MercuryDispatchOrigin
  ): Promise<boolean | 'busy'>
  /** What the host, and Mercury for a Mercury chat, can prove about one send; null asks about the
   *  chat's first prompt. Absent, every interrupted send is held as unknown. */
  receipt?(
    sessionId: string,
    clientMessageId: string | null,
    receiver: 'claude' | 'mercury'
  ): Promise<BotReceiptLookup>
  close(sessionId: string): Promise<void>
  /** Commits retirement only while the native chat cannot have a live or queued turn. */
  retireIdle(sessionId: string, retire: () => boolean): Promise<void>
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
  reviewRepositoryIsCurrent?(source: BotReviewSource): boolean
  purgeChannelSession?(sessionId: string): Promise<void>
  purgeChannelItemAsks?(itemId: string): void | Promise<void>
  removeBotChannels?(botId: string): Promise<void>
  /** Told when a bot is created or deleted, so cached home ids and the boundary refresh. */
  onBotsChanged?: () => void
  /** Each bot's Mercury profile; absent, every bot runs on Claude as before. */
  mercury?: BotMercuryPort
  /** The spending gate a delivery passes before it is sent; absent, nothing is metered here. */
  deliveryBudget?: BotDeliveryBudget
  deliveryTurnTimeoutMs?: number
  deliveryReceiptTimeoutMs?: number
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
  private readonly launching = new Map<string, BotChat['kind']>()
  private readonly rejected = new Set<string>()
  private readonly toolFree = new Map<string, (finished: boolean) => void>()
  private readonly chains = new Map<string, Promise<unknown>>()
  private sessions: Set<string> | null = null
  private deliveryListener: (() => void) | null = null
  readonly deliveries: BotDeliveryStore
  readonly drain: BotDeliveryDrain

  constructor(protected readonly deps: BotRuntimeDeps) {
    this.deliveries = new BotDeliveryStore(deps.store.database, () => this.now())
    this.drain = new BotDeliveryDrain({
      runtime: this,
      now: () => this.now(),
      warn: (message, fields) => this.warn(message, fields),
      ...(deps.deliveryBudget ? { budget: deps.deliveryBudget } : {}),
      ...(deps.deliveryTurnTimeoutMs === undefined
        ? {}
        : { turnTimeoutMs: deps.deliveryTurnTimeoutMs }),
      ...(deps.deliveryReceiptTimeoutMs === undefined
        ? {}
        : { receiptTimeoutMs: deps.deliveryReceiptTimeoutMs })
    })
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

  /** Runs `body` after the bot's earlier work, so its chats and counters change one at a time; a
   *  bot whose provider stalls holds up only itself. */
  protected serialized<T>(botId: string, body: () => Promise<T>): Promise<T> {
    const next = (this.chains.get(botId) ?? Promise.resolve()).then(body, body)
    const tail = next.then(
      () => undefined,
      () => undefined
    )
    this.chains.set(botId, tail)
    void tail.then(() => {
      if (this.chains.get(botId) === tail) {
        this.chains.delete(botId)
      }
    })
    return next
  }

  /** Whether the bot has work in flight, so upkeep can pass it by instead of waiting behind it. */
  isBusy(botId: string): boolean {
    return this.chains.has(botId)
  }

  get store(): BotStore {
    return this.deps.store
  }

  // registry

  /** The bot role of a live bot session, or null. A deleted bot's chats keep no role. */
  roleOf(sessionId: string): BotSessionRole | null {
    return this.rejected.has(sessionId) ? null : botSessionRole(this.deps, sessionId)
  }

  /** Whether a session is a bot's; answered from memory, since the RPC boundary asks per request. */
  isBotSession(sessionId: string): boolean {
    this.sessions ??= new Set([
      ...this.deps.store
        .listSessionChats()
        .flatMap((chat) => (chat.sessionId === null ? [] : [chat.sessionId])),
      ...this.deps.store.listRetiredSessionIds()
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

  launchBinding(): AvatarLaunchBinding {
    return createBotChatLaunchBinding(this.deps, {
      launching: this.launching,
      toolFree: this.toolFree,
      rejected: this.rejected,
      isBotSession: (sessionId) => this.isBotSession(sessionId),
      warn: (message, fields) => this.warn(message, fields)
    })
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
  async deliver(trigger: BotTrigger): Promise<BotChat | null> {
    const outcome = await this.serialized(trigger.botId, () => this.deliverNow(trigger))
    if (outcome.kind !== 'delivered') {
      return null
    }
    outcome.charge()
    return outcome.chat
  }

  /** One durable attempt, already admitted; the caller records its receipt and charge. */
  deliverAttempt(trigger: BotTrigger, attempt: BotDeliveryAttempt): Promise<BotDeliverOutcome> {
    return this.serialized(trigger.botId, () => this.deliverNow(trigger, attempt))
  }

  /** Main's admission for a trigger; `notify` false keeps a repeated refusal out of the log. */
  admits(trigger: BotTrigger, notify: boolean): { ok: true } | { ok: false; reason: string } {
    return admitBotTrigger(this.deps.mercury, trigger, notify)
  }

  meteringRequired(trigger: BotTrigger): boolean {
    return botTriggerNeedsMetering(this.deps.mercury, trigger)
  }

  private chargeWake(botId: string, rewakeItemId: string | null): void {
    chargeBotWake(this.deps.store, botId, rewakeItemId, () => this.now())
  }

  /** The wake of a delivery a receipt proved only after its attempt was lost. */
  chargeRecovered(row: BotDeliveryRow): void {
    chargeRecoveredBotWake(this.deps.store, row, () => this.now())
  }

  /** What the host can prove about one send, or null when this host can't be asked. */
  receipt(
    sessionId: string,
    clientMessageId: string | null,
    receiver: 'claude' | 'mercury'
  ): Promise<BotReceiptLookup> | null {
    return this.deps.launcher.receipt?.(sessionId, clientMessageId, receiver) ?? null
  }

  /** Told when new work waits to be delivered, so the scheduler runs a pass soon. */
  onDeliveryQueued(listener: () => void): void {
    this.deliveryListener = listener
  }

  protected deliveryQueued(): void {
    this.deliveryListener?.()
  }

  /** Keeps a trigger for a bot that can't run now as a durable delivery, in arrival order. */
  protected async deferTrigger(trigger: BotTrigger): Promise<void> {
    const result = this.deliveries.intake({
      botId: trigger.botId,
      occurrenceKey: `deferred:${createTimeOrderedId('d', this.now())}`,
      source: 'deferred',
      trigger
    })
    if (result === 'full') {
      await this.queueOverflowed(trigger)
    }
  }

  private async deliverNow(
    trigger: BotTrigger,
    attempt?: BotDeliveryAttempt
  ): Promise<BotDeliverOutcome> {
    const dropped = (reason: string): BotDeliverOutcome => ({ kind: 'dropped', reason })
    const bot = this.deps.store.getBot(trigger.botId)
    if (bot === null || bot.deletedAt !== null) {
      return dropped('bot-deleted')
    }
    if (!this.isRunnable(bot.id)) {
      if (trigger.kind === 'review') {
        return dropped('review-paused')
      }
      if (attempt === undefined) {
        await this.deferTrigger(trigger)
      }
      return { kind: 'deferred' }
    }
    if (attempt === undefined) {
      const admitted = this.admits(trigger, true)
      if (!admitted.ok) {
        return { kind: 'refused', reason: admitted.reason }
      }
    }
    const { channel } = trigger
    let existing = triggerChat(this.store, trigger, () => this.homeChat(bot.id))
    if (existing !== null && existing.botId !== bot.id) {
      return dropped('chat-moved')
    }
    const sourceThread = channel ?? existing?.channel
    if (
      sourceThread !== undefined &&
      this.deps.channelIsCurrent?.(bot.id, sourceThread) === false
    ) {
      return dropped('channel-gone')
    }
    const itemId = trigger.itemId ?? existing?.itemId
    const item = itemId == null ? null : this.store.getItem(itemId)
    const fence =
      trigger.kind === 'review'
        ? reviewWakeFence(this.deps, bot.id, itemId, () => this.isRunnable(bot.id))
        : undefined
    if (fence && (!fence.isCurrent() || (existing !== null && existing.itemId !== itemId))) {
      return dropped('review-fence')
    }
    if (existing !== null && (existing.kind === 'review') !== (trigger.kind === 'review')) {
      return dropped('chat-kind')
    }
    if (item?.askedBy === 'outsider' && channel === undefined && existing?.channel === undefined) {
      return dropped('outsider-item')
    }
    if (item !== null) {
      if (item.cappedAt !== null) {
        return dropped('item-capped')
      }
      if (trigger.rewake === true && item.rewakes >= BOT_ITEM_REWAKE_CAP) {
        await this.cap(bot, item, 'rewakes')
        return dropped('item-capped')
      }
    }
    const charge = (): void =>
      this.chargeWake(bot.id, trigger.rewake === true ? (item?.id ?? null) : null)
    existing &&= await prepareTriggerChat(this.deps, existing, channel, this.now())
    if (fence?.isCurrent() === false) {
      return dropped('review-fence')
    }
    if (existing !== null && existing.sessionId !== null) {
      const sessionId = existing.sessionId
      const operationId = attempt?.operationId
      const receiver = botChatAgent(this.deps.mercury, bot.id) === 'claude' ? 'claude' : 'mercury'
      if (attempt !== undefined && !attempt.dispatching(sessionId, operationId ?? null, receiver)) {
        return dropped('superseded')
      }
      const sent = await this.deps.launcher.send(
        sessionId,
        trigger.text,
        fence?.beforeRun,
        operationId,
        botDispatchOrigin(trigger)
      )
      if (fence?.isCurrent() === false) {
        return dropped('review-fence')
      }
      if (sent === 'busy') {
        return { kind: 'refused', reason: 'mercury-turn-busy' }
      }
      if (sent) {
        const touched: BotChat = {
          ...(this.store.getChat(existing.id) ?? existing),
          lastActiveAt: this.now(),
          ...(trigger.itemId === undefined ? {} : { itemId: trigger.itemId })
        }
        this.deps.store.saveChat(touched)
        return {
          kind: 'delivered',
          chat: touched,
          sessionId,
          clientMessageId: operationId ?? null,
          charge
        }
      }
      if (existing.channel !== undefined) {
        existing = this.store.retireSession(existing)
      } else {
        this.warn('a bot chat refused a turn; starting a new chat instead', { chatId: existing.id })
        existing = null
      }
    }
    const started = await this.startChat(bot, trigger, existing, fence, attempt)
    if (started === null) {
      return dropped(fence?.isCurrent() === false ? 'review-fence' : 'superseded')
    }
    if (trigger.kind === 'pull-request' && trigger.itemId !== undefined) {
      this.linkItemChat(trigger.itemId, started.id)
    }
    return {
      kind: 'delivered',
      chat: started,
      sessionId: started.sessionId ?? '',
      clientMessageId:
        botChatAgent(this.deps.mercury, bot.id) === 'claude'
          ? null
          : (attempt?.operationId ?? null),
      charge
    }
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
    existing: BotChat | null,
    fence: ReviewWakeFence | undefined,
    attempt: BotDeliveryAttempt | undefined
  ): Promise<BotChat | null> {
    const home = await this.deps.launcher.ensureHome(bot)
    const review = fence !== undefined
    if (fence?.isCurrent() === false) {
      return null
    }
    const agent = botChatAgent(this.deps.mercury, bot.id)
    const sessionId = this.deps.launcher.mintSessionId(agent)
    const { chat, prompt } = await newBotChatSeed({
      files: this.homeFiles(bot.id, home.folderPath),
      openItems: () => this.deps.store.listOpenItems(bot.id),
      bot,
      trigger,
      existing,
      review,
      sessionId,
      at: this.now()
    })
    const seedId = agent === 'claude' ? null : (attempt?.operationId ?? null)
    const receiver = agent === 'claude' ? 'claude' : 'mercury'
    if (attempt !== undefined && !attempt.dispatching(sessionId, seedId, receiver)) {
      return null
    }
    this.launching.set(sessionId, chat.kind)
    try {
      this.deps.store.saveChat(chat)
      this.sessions?.add(sessionId)
      const launched = await this.deps.launcher.launch({
        home,
        sessionId,
        prompt,
        model: agent === 'claude' ? bot.model : null,
        title: `${bot.name} · ${chat.title}`,
        ...(fence ? { beforePrompt: fence.beforeRun } : {}),
        ...(seedId === null ? {} : { operationId: seedId }),
        origin: botDispatchOrigin(trigger),
        agent
      })
      if (fence?.isCurrent() === false) {
        return null
      }
      const started = { ...(this.store.getChat(chat.id) ?? chat), tabId: launched.tabId }
      this.deps.store.saveChat(started)
      if (review && chat.itemId != null) {
        const item = this.store.getItem(chat.itemId)
        if (item !== null) {
          this.store.saveItem({ ...item, chatId: chat.id })
        }
      }
      return started
    } finally {
      this.launching.delete(sessionId)
    }
  }

  /** What happens to a trigger a full queue turned away; the runtime closes its item with a note. */
  protected queueOverflowed(_trigger: BotTrigger): Promise<void> {
    return Promise.resolve()
  }

  /** Sends up to `limit` of the bot's waiting deliveries after its current work; returns how many
   *  were tried. */
  async flushSome(botId: string, limit: number): Promise<number> {
    await this.serialized(botId, async () => {})
    return this.drain.runBot(botId, limit)
  }

  queuedCount(botId: string): number {
    return this.deliveries.pendingCount(botId)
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
    void this.serialized(chat.botId, () =>
      countBotItemTurn(this.deps, chat, sessionId, () => this.now())
    ).catch((error: unknown) =>
      this.warn('a bot turn could not be counted', { error: errorText(error) })
    )
  }

  /** Pauses an item at a cap and tells the avatar; the bot never retries on its own. */
  protected async cap(
    bot: BotDefinition,
    item: BotItem,
    which: 'turns' | 'rewakes'
  ): Promise<void> {
    await capBotItem(this.deps, bot, item, which, () => this.now())
  }

  /**
   * Starts a PR item's turn and wake counts again after a new commit, the progress that earns
   * fresh limits. A capped item stays capped until you or the avatar resume it.
   */
  resetItemCounts(itemId: string, headSha: string): Promise<void> {
    return this.serialized(this.store.getItem(itemId)?.botId ?? `item:${itemId}`, async () => {
      resetBotItemCounts(this.deps.store, itemId, headSha, () => this.now())
    })
  }

  /** Clears an item's cap and counters, so it may run again. */
  resumeItem(itemId: string): BotItem | null {
    return resumeBotItem(this.deps.store, itemId, () => this.now())
  }

  /** Why the bot's tool-free tidy-up can't run now, or null when it can. */
  toolFreeBlocked(botId: string): string | null {
    return mercuryBlocksToolFree(this.deps.mercury, botId)
  }

  /**
   * One tool-free model turn in the bot's home, for its tidy-up: no tools, no MCP server, and the
   * reply read back as text. The chat closes afterwards. Resolves null on a timeout or rejection.
   */
  runToolFree(bot: BotDefinition, prompt: string, timeoutMs: number): Promise<string | null> {
    const agent = botChatAgent(this.deps.mercury, bot.id)
    return runBotToolFree(
      this.deps.launcher,
      this.toolFree,
      { bot, prompt, timeoutMs, agent },
      (error) => this.warn('a tidy-up chat could not close', { error: errorText(error) })
    )
  }

  /** The bot's Home chat, where your messages count as your instructions. */
  homeChat(botId: string): BotChat | null {
    return this.store.getHomeChat(botId)
  }
}
