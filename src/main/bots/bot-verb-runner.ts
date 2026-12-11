import { isRunnableAutomationSchedule } from '../../shared/automation-schedule-parsing'
import {
  BOT_MAX_OPEN_WAITS,
  BOT_WAIT_EXPIRY_MS,
  BOT_WAIT_MAX_DEADLINE_MS
} from '../../shared/bots/bot-limits'
import {
  looksSecret,
  memoryLine,
  withMemoryLine,
  withoutMemoryFact
} from '../../shared/bots/bot-memory-lines'
import { botTemplate, templateSchedule } from '../../shared/bots/bot-templates'
import {
  BOT_OPEN_ITEM_STATUSES,
  type BotAsker,
  type BotChatKind,
  type BotDefinition,
  type BotDraft,
  type BotItem,
  type BotSessionRole,
  type BotWait
} from '../../shared/bots/bot-types'
import { AVATAR_BOT_VERB_ARGS } from '../../shared/avatar/avatar-bot-verbs'
import { BOT_VERB_ARGS } from '../../shared/bots/bot-verbs'
import { AvatarGateError } from '../avatar/avatar-gate-contract'
import type { AvatarBotVerbPort, BotGmailSendPlan, GateBotPort } from '../avatar/avatar-gate-bots'
import { createTimeOrderedId } from '../time-ordered-id'
import type { BotRuntime } from './bot-runtime'
import { recordBotWorkerLaunch } from './bot-worker-launch'
import type { BotWorkerAsks } from './bot-worker-asks'
import type { BotPRAccess } from './pr/bot-pr-access'

const ASKER_BY_CHAT: Record<BotChatKind, BotAsker> = {
  home: 'owner',
  avatar: 'avatar',
  timer: 'timer',
  review: 'review',
  'pull-request': 'pull-request',
  slack: 'owner',
  gmail: 'owner'
}

/** Raises a bot's question to the avatar's inbox, or to Needs you when the avatar is off. */
export type BotAskPort = {
  ask(input: {
    bot: BotDefinition
    item: BotItem
    question: string
    options: string[]
    reason: 'cap' | 'question' | 'expired'
  }): Promise<{ askId: string }>
  openAsks(itemId: string): string[]
}

type BotChannelVerbs = {
  slackReply(role: BotSessionRole & { sessionId: string }, text: string): Promise<void>
  gmailDraft(role: BotSessionRole & { sessionId: string }, text: string): Promise<unknown>
  prepareGmailSend(role: BotSessionRole & { sessionId: string }, id: string): BotGmailSendPlan
}

function refuse(message: string): AvatarGateError {
  return new AvatarGateError('avatar_verb_refused', message)
}

/**
 * Runs the verbs that are a bot's own (items, waits, memory, questions, reports) and the avatar's
 * verbs for bots (draft, message, list). The gate has already checked the caller and the floor;
 * these check that the item or wait belongs to the calling bot.
 */
export class BotVerbRunner {
  constructor(
    private readonly runtime: BotRuntime,
    private readonly asks: BotAskPort,
    private readonly logUpdate: (botId: string, body: Record<string, unknown>) => void,
    private readonly channels?: BotChannelVerbs,
    private readonly now: () => number = Date.now,
    private readonly workerAsks?: BotWorkerAsks,
    private readonly prs?: BotPRAccess
  ) {}

  /** The gate's view of bots: the registry and the runner for `bot_*` verbs. */
  gatePort(): GateBotPort {
    const { store } = this.runtime
    return {
      roleOf: (sessionId) => this.runtime.roleOf(sessionId),
      isRunnable: (botId) => this.runtime.isRunnable(botId),
      botName: (botId) => store.getBot(botId)?.name ?? 'A bot',
      ownsTarget: (botId, target) => store.ownsTarget(botId, target),
      touchTarget: (botId, target) => store.touchTarget(botId, target),
      recordWorker: (sessionId, hostId, params, result) =>
        recordBotWorkerLaunch(this.runtime, sessionId, hostId, params, result, this.now()),
      ...(this.channels === undefined ? {} : { prepareGmailSend: this.channels.prepareGmailSend }),
      ...(this.prs === undefined ? {} : { prs: this.prs }),
      run: (verb, args, role) => this.runBotVerb(verb, args, role)
    }
  }

  avatarPort(): AvatarBotVerbPort {
    return { run: (verb, args) => this.runAvatarVerb(verb, args) }
  }

  private bot(botId: string): BotDefinition {
    const bot = this.runtime.store.getBot(botId)
    if (bot === null || bot.deletedAt !== null) {
      throw refuse('That bot no longer exists.')
    }
    return bot
  }

  private ownItem(role: BotSessionRole, itemId: string, open = true): BotItem {
    const item = this.runtime.store.getItem(itemId)
    if (
      item === null ||
      item.botId !== role.botId ||
      (role.origin === 'outsider' && (item.chatId !== role.chatId || item.askedBy !== 'outsider'))
    ) {
      throw refuse(`Item ${itemId} is not one of yours.`)
    }
    if (open && !BOT_OPEN_ITEM_STATUSES.includes(item.status)) {
      throw refuse(`Item ${itemId} is closed.`)
    }
    return item
  }

  private dueAt(at: string | undefined): { dueAt: number; expiryOnly: boolean } {
    const now = this.now()
    if (at === undefined) {
      return { dueAt: now + BOT_WAIT_EXPIRY_MS, expiryOnly: true }
    }
    const due = Date.parse(at)
    if (!Number.isFinite(due) || due <= now) {
      throw refuse('A wait needs a time in the future.')
    }
    if (due > now + BOT_WAIT_MAX_DEADLINE_MS) {
      throw refuse('A wait can be at most 360 days away.')
    }
    return { dueAt: due, expiryOnly: false }
  }

  private addWait(input: Omit<BotWait, 'id' | 'state' | 'createdAt' | 'firedAt'>): BotWait {
    const { store } = this.runtime
    if (store.listPendingWaits(input.botId).length >= BOT_MAX_OPEN_WAITS) {
      throw refuse(`You already hold ${BOT_MAX_OPEN_WAITS} waits; close or cancel one first.`)
    }
    const at = this.now()
    const wait: BotWait = {
      ...input,
      id: createTimeOrderedId('bwait_', at),
      state: 'pending',
      createdAt: at,
      firedAt: null
    }
    store.saveWait(wait)
    return wait
  }

  private moveItem(item: BotItem, patch: Partial<BotItem>, activity?: string): BotItem {
    const next: BotItem = { ...item, ...patch, updatedAt: this.now() }
    this.runtime.store.saveItem(next)
    if (activity !== undefined) {
      this.runtime.store.addActivity(item.id, 'status', activity)
    }
    return next
  }

  private async runBotVerb(
    verb: string,
    args: unknown,
    role: BotSessionRole & { sessionId: string }
  ): Promise<unknown> {
    const { store } = this.runtime
    switch (verb) {
      case 'bot_pr_read':
      case 'bot_pr_owner':
      case 'bot_session_read':
        if (this.prs === undefined) {
          throw refuse('PR verbs are not available on this host.')
        }
        return this.prs.runRead(verb, args, role)
      case 'bot_slack_reply': {
        const { text } = BOT_VERB_ARGS.bot_slack_reply.parse(args)
        if (this.channels === undefined) {
          throw refuse('Slack is not available on this host.')
        }
        await this.channels.slackReply(role, text)
        return { posted: true }
      }
      case 'bot_gmail_draft': {
        const { text } = BOT_VERB_ARGS.bot_gmail_draft.parse(args)
        if (this.channels === undefined) {
          throw refuse('Gmail is not available on this host.')
        }
        return this.channels.gmailDraft(role, text)
      }
      case 'bot_item_open': {
        const { title, status } = BOT_VERB_ARGS.bot_item_open.parse(args)
        const chat = store.getChat(role.chatId)
        const item = store.openItem({
          botId: role.botId,
          title,
          status: status ?? 'working',
          askedBy:
            role.origin === 'outsider'
              ? 'outsider'
              : chat === null
                ? 'owner'
                : ASKER_BY_CHAT[chat.kind],
          ...(role.origin === 'outsider' ? { asker: role.outsider.sender } : {}),
          chatId: role.chatId
        })
        if (chat !== null) {
          store.saveChat({ ...chat, itemId: item.id })
        }
        return { item }
      }
      case 'bot_item_update': {
        const { itemId, status, waitingOn, note } = BOT_VERB_ARGS.bot_item_update.parse(args)
        const item = this.ownItem(role, itemId)
        if (item.cappedAt !== null) {
          throw refuse(`Item ${itemId} hit a cap; it waits for your owner or the avatar.`)
        }
        if (item.status === 'needs-you' && this.asks.openAsks(item.id).length > 0) {
          throw refuse(`Item ${itemId} waits for your owner's answer; it moves on when they reply.`)
        }
        const waiting = status === 'waiting'
        const nextWaitingOn = waiting
          ? (waitingOn ?? note ?? 'something to happen')
          : status === 'watching'
            ? (waitingOn ?? note ?? 'no action until ready for review')
            : null
        const next = this.moveItem(
          item,
          {
            status,
            chatId: role.chatId,
            waitingOn: nextWaitingOn,
            ...(waiting && item.status !== 'waiting'
              ? { waitingSince: this.now(), checkedBackAt: null }
              : {}),
            ...(waiting ? {} : { waitingSince: null }),
            question: null
          },
          nextWaitingOn === null
            ? `Moved to ${status}`
            : `${waiting ? 'Waiting' : 'Watching'}: ${nextWaitingOn}`
        )
        if (note !== undefined) {
          store.addActivity(item.id, 'note', note)
        }
        return { item: next }
      }
      case 'bot_item_close': {
        const { itemId, outcome, note } = BOT_VERB_ARGS.bot_item_close.parse(args)
        this.ownItem(role, itemId)
        const closed = await this.runtime.closeItem(itemId, outcome, note)
        if (closed === null) {
          throw refuse(`Item ${itemId} is closed.`)
        }
        return closed
      }
      case 'bot_item_list': {
        const { itemId } = BOT_VERB_ARGS.bot_item_list.parse(args)
        if (itemId !== undefined) {
          const item = this.ownItem(role, itemId, false)
          return {
            item,
            activity: store.listActivity(item.id),
            waits: store.listItemWaits(item.id)
          }
        }
        const items = store.listOpenItems(role.botId)
        const waits = store.listPendingWaits(role.botId)
        if (role.origin === 'owner') {
          return { items, waits }
        }
        const visible = items.filter(
          ({ chatId, askedBy }) => chatId === role.chatId && askedBy === 'outsider'
        )
        const ids = new Set(visible.map(({ id }) => id))
        return {
          items: visible,
          waits: waits.filter(
            ({ itemId, chatId }) => chatId === role.chatId && itemId !== null && ids.has(itemId)
          )
        }
      }
      case 'question.answer':
      case 'approval.respond': {
        if (this.workerAsks === undefined) {
          throw refuse('Worker question routing is not available.')
        }
        return this.workerAsks.answer(
          role,
          BOT_VERB_ARGS[verb].parse(args),
          verb === 'approval.respond'
        )
      }
      case 'bot_ask': {
        const { itemId, question, options } = BOT_VERB_ARGS.bot_ask.parse(args)
        const item = this.ownItem(role, itemId)
        const asking = this.moveItem(
          item,
          { status: 'needs-you', question, chatId: role.chatId },
          'Needs you'
        )
        store.addActivity(item.id, 'asked', question)
        const { askId } = await this.asks.ask({
          bot: this.bot(role.botId),
          item: asking,
          question,
          options: options ?? [],
          reason: 'question'
        })
        return {
          item: asking,
          askId,
          note: 'Your owner answers in Quirky; the answer comes back to this chat.'
        }
      }
      case 'bot_wait': {
        const { itemId, note, at } = BOT_VERB_ARGS.bot_wait.parse(args)
        const item = this.ownItem(role, itemId)
        const due = this.dueAt(at)
        const wait = this.addWait({
          botId: role.botId,
          itemId: item.id,
          chatId: role.chatId,
          kind: 'wait',
          note,
          ...due
        })
        this.moveItem(
          item,
          {
            status: 'waiting',
            waitingOn: note,
            chatId: role.chatId,
            ...(item.status !== 'waiting' ? { waitingSince: this.now(), checkedBackAt: null } : {})
          },
          `Waiting: ${note}`
        )
        store.addActivity(
          item.id,
          'wait',
          `Wait until ${new Date(wait.dueAt).toISOString()}: ${note}`
        )
        return { wait }
      }
      case 'bot_remind': {
        const { note, at, itemId } = BOT_VERB_ARGS.bot_remind.parse(args)
        const item = itemId === undefined ? null : this.ownItem(role, itemId)
        const wait = this.addWait({
          botId: role.botId,
          itemId: item?.id ?? null,
          chatId: role.chatId,
          kind: 'reminder',
          note,
          ...this.dueAt(at)
        })
        return { wait }
      }
      case 'bot_wait_cancel': {
        const { waitId } = BOT_VERB_ARGS.bot_wait_cancel.parse(args)
        const wait = store.getWait(waitId)
        if (
          wait === null ||
          wait.botId !== role.botId ||
          (role.origin === 'outsider' && wait.chatId !== role.chatId)
        ) {
          throw refuse(`Wait ${waitId} is not one of yours.`)
        }
        return { wait: store.settleWait(waitId, 'canceled') ?? wait }
      }
      case 'bot_schedule_propose': {
        const { rrule, summary, timezone } = BOT_VERB_ARGS.bot_schedule_propose.parse(args)
        if (!isRunnableAutomationSchedule(rrule)) {
          throw refuse('That schedule is not one Quirky can run; use FREQ=HOURLY, DAILY or WEEKLY.')
        }
        const bot = this.bot(role.botId)
        if (bot.schedule !== null && bot.schedule.confirmedAt !== null) {
          throw refuse('You already have a confirmed schedule; ask your owner to change it.')
        }
        const next: BotDefinition = {
          ...bot,
          schedule: {
            rrule,
            summary,
            timezone: timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
            confirmedAt: null,
            nextRunAt: null
          },
          updatedAt: this.now()
        }
        store.saveBot(next)
        this.logUpdate(role.botId, { event: 'schedule-proposed', rrule, summary })
        return {
          schedule: next.schedule,
          note: 'Proposed. Nothing runs until your owner confirms it in the bot settings.'
        }
      }
      case 'bot_remember': {
        const { fact } = BOT_VERB_ARGS.bot_remember.parse(args)
        if (looksSecret(fact)) {
          throw refuse('That looks like a secret; memory never stores one.')
        }
        if (role.origin === 'outsider') {
          const proposal = store.proposeMemory(role.botId, {
            chatId: role.chatId,
            fact,
            source: role.outsider.sender
          })
          if (proposal === null) {
            throw refuse('Memory proposals are full. The owner needs to review them first.')
          }
          return { proposed: true, proposalId: proposal.id }
        }
        const bot = this.bot(role.botId)
        const chat = store.getChat(role.chatId)
        const line = memoryLine(fact, this.now(), chat === null ? 'chat' : `${chat.kind} chat`)
        const files = await this.runtime.filesFor(bot)
        const change = await files.changeMemory((current) => withMemoryLine(current, line))
        if (change !== null) {
          store.addMemoryHistory({ botId: bot.id, kind: 'remember', ...change, summary: line })
        }
        return { added: change !== null, line }
      }
      case 'bot_forget': {
        if (role.origin === 'outsider') {
          throw refuse('An outsider chat cannot erase memory.')
        }
        const { fact } = BOT_VERB_ARGS.bot_forget.parse(args)
        const bot = this.bot(role.botId)
        const files = await this.runtime.filesFor(bot)
        let removed: string[] = []
        const change = await files.changeMemory((current) => {
          const result = withoutMemoryFact(current, fact)
          removed = result.removed
          return result.content
        })
        if (change !== null) {
          await files.fileLines(
            'archive',
            removed.map((line) => `${line.trim()} · forgotten`)
          )
          store.addMemoryHistory({ botId: bot.id, kind: 'forget', ...change, summary: fact })
        }
        return { removed: removed.length }
      }
      case 'bot_report': {
        const { text, itemId } = BOT_VERB_ARGS.bot_report.parse(args)
        if (itemId !== undefined) {
          this.ownItem(role, itemId, false)
          store.addActivity(itemId, 'note', text)
        }
        this.logUpdate(role.botId, {
          event: 'report',
          text,
          ...(itemId === undefined ? {} : { itemId })
        })
        return { logged: true }
      }
      default:
        throw refuse(`${verb} is not a bot verb.`)
    }
  }

  private async runAvatarVerb(verb: string, args: unknown): Promise<unknown> {
    const { store } = this.runtime
    switch (verb) {
      case 'bot_draft': {
        const { name, instructions, channels, template } =
          AVATAR_BOT_VERB_ARGS.bot_draft.parse(args)
        const fromTemplate = botTemplate(template)
        const draft: BotDraft = {
          id: createTimeOrderedId('bdraft_', this.now()),
          name,
          instructions,
          channels: channels ?? fromTemplate?.channels ?? ['home', 'avatar', 'timers'],
          schedule: templateSchedule(
            fromTemplate,
            Intl.DateTimeFormat().resolvedOptions().timeZone
          ),
          template: template ?? null,
          createdAt: this.now(),
          state: 'pending'
        }
        store.saveDraft(draft)
        return {
          draft,
          note: 'Drafted. The user sees it word for word and nothing exists until they press Create bot.'
        }
      }
      case 'bot_message': {
        const { botId, text } = AVATAR_BOT_VERB_ARGS.bot_message.parse(args)
        const bot = this.bot(botId)
        if (!bot.channels.includes('avatar')) {
          throw refuse(`${bot.name} doesn't take messages from the avatar.`)
        }
        const queued = !this.runtime.isRunnable(bot.id)
        const chat = await this.runtime.deliver({
          botId: bot.id,
          kind: 'avatar',
          askedBy: 'avatar',
          title: text.split('\n')[0].slice(0, 60),
          text: `[Quirky: a message from the avatar, relaying your owner's request.]\n${text}`
        })
        return { chatId: chat?.id ?? null, queued }
      }
      case 'bot_list': {
        AVATAR_BOT_VERB_ARGS.bot_list.parse(args)
        return {
          bots: store.listBots().map((bot) => ({
            id: bot.id,
            name: bot.name,
            paused: bot.paused || this.runtime.allPaused(),
            channels: bot.channels,
            schedule: bot.schedule,
            openItems: store.listOpenItems(bot.id).map((item) => ({
              id: item.id,
              number: item.number,
              status: item.status,
              title: item.title,
              waitingOn: item.waitingOn
            }))
          }))
        }
      }
      default:
        throw refuse(`${verb} is not an avatar bot verb.`)
    }
  }
}
