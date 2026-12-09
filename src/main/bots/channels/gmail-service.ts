import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  BotGmailBindingSchema,
  type BotGmailBinding,
  type BotGmailBindingInput,
  type BotGmailSettings
} from '../../../shared/bots/bot-gmail-config'
import type { BotChannelThread, BotSessionRole } from '../../../shared/bots/bot-types'
import type { BotGmailSendPlan } from '../../avatar/avatar-gate-bots'
import type { AvatarStores } from '../../avatar/avatar-stores'
import type { BotChannelVault } from '../bot-channel-vault'
import type { BotRuntime } from '../bot-runtime'
import {
  connectGmail,
  GmailClient,
  type GmailCredentials,
  type GmailCursor,
  type GmailFetch,
  type GmailMessage
} from './gmail'
import { gmailId } from './gmail-api'
import { bareMailbox } from './gmail-message'

const credentialSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  refreshToken: z.string(),
  accountEmail: z.string()
})
const cursorSchema = z.object({
  accountEmail: z.string(),
  historyId: z.string(),
  checkedAt: z.number()
})
const routeSchema = z.object({
  botId: z.string(),
  bindingId: z.string(),
  replyTo: z.object({ messageId: gmailId, recipient: z.string() }).nullable()
})
const draftSchema = z.object({
  botId: z.string(),
  chatId: z.string(),
  sessionId: z.string(),
  bindingId: z.string(),
  draftId: gmailId,
  reply: z.object({
    accountEmail: z.string(),
    threadId: gmailId,
    recipient: z.string(),
    subject: z.string(),
    text: z.string(),
    inReplyTo: z.string(),
    digest: z.string()
  })
})
const POLL_INTERVAL = 60_000

type GmailRole = BotSessionRole & { sessionId: string }

export class BotGmailService {
  private client: GmailClient | undefined
  private connecting: AbortController | undefined
  private polling: AbortController | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private generation = 0
  private readonly sending = new Set<string>()
  private readonly boundRequests = new Map<string, AbortController>()

  constructor(
    private readonly runtime: BotRuntime,
    private readonly vault: BotChannelVault,
    private readonly rules: AvatarStores['rules'],
    private readonly fetch?: GmailFetch
  ) {}

  private account(): string | null {
    return this.vault.list('gmail')[0] ?? null
  }

  settings(botId: string): BotGmailSettings {
    return {
      accountEmail: this.account(),
      binding: this.binding(botId),
      sendingRules: this.rules
        .listActive()
        .flatMap((rule) =>
          rule.scope.kind === 'bot' &&
          rule.scope.id === botId &&
          rule.action?.verb === 'bot_gmail_send' &&
          rule.action.effect === 'allow' &&
          rule.action.recipient !== undefined
            ? [{ id: rule.id, recipient: rule.action.recipient }]
            : []
        )
    }
  }

  async connect(document: string, openExternal: (url: string) => Promise<void>): Promise<string> {
    if (this.connecting !== undefined) {
      throw new Error('Gmail sign-in is already in progress.')
    }
    const controller = new AbortController()
    this.connecting = controller
    try {
      const { credentials, profile } = await connectGmail(document, {
        openExternal,
        signal: controller.signal
      })
      controller.signal.throwIfAborted()
      const previous = this.account()
      if (previous !== null && previous !== profile.email) {
        throw new Error(
          'Disconnect the current Gmail account before connecting a different mailbox.'
        )
      }
      this.vault.save('gmail', profile.email, credentials)
      this.generation++
      this.client = this.createClient(credentials)
      return profile.email
    } finally {
      this.connecting = undefined
    }
  }

  disconnect(accountEmail: string): void {
    if (this.account() !== accountEmail) {
      throw new Error(
        'The connected account changed. Review your Gmail connection before disconnecting.'
      )
    }
    this.connecting?.abort()
    this.polling?.abort()
    this.vault.remove('gmail', accountEmail)
    this.generation++
    this.client = undefined
    for (const bot of this.runtime.store.listBots()) {
      const binding = this.binding(bot.id)
      if (binding?.accountEmail === accountEmail) {
        this.abortBinding(binding.id)
        this.runtime.store.setSetting(`gmail-binding:${bot.id}`, null)
      }
    }
  }

  async configure(
    botId: string,
    expectedBindingId: string | null,
    input: BotGmailBindingInput | null
  ): Promise<BotGmailBinding | null> {
    if ((this.binding(botId)?.id ?? null) !== expectedBindingId) {
      throw new Error('The Gmail binding changed. Review the current settings before saving.')
    }
    if (input === null) {
      this.abortBinding(expectedBindingId)
      this.runtime.store.setSetting(`gmail-binding:${botId}`, null)
      return null
    }
    const current = this.binding(botId)
    const allowedSenders = [
      ...new Set(
        input.allowedSenders.map((value) => {
          const mailbox = bareMailbox(value)
          if (mailbox === null) {
            throw new Error('Gmail access entries must be email addresses.')
          }
          return mailbox
        })
      )
    ]
    if (
      current?.accountEmail === input.accountEmail &&
      JSON.stringify(current.filter) === JSON.stringify(input.filter) &&
      current.allowedSenders.length === allowedSenders.length &&
      allowedSenders.every((sender) => current.allowedSenders.includes(sender))
    ) {
      return current
    }
    if (this.account() !== input.accountEmail) {
      throw new Error('The connected account changed. Review your Gmail connection before saving.')
    }
    const client = this.getClient(input.accountEmail)
    const generation = this.generation
    const cursor = await client.poll({ cursor: null, onMessage: async () => {} })
    if (input.filter.label !== undefined) {
      const label = input.filter.label
      if (!(await client.listLabels()).some(({ id, name }) => id === label || name === label)) {
        throw new Error('The configured Gmail label was not found.')
      }
    }
    if (
      generation !== this.generation ||
      (this.binding(botId)?.id ?? null) !== expectedBindingId ||
      this.runtime.store.getBot(botId)?.deletedAt !== null
    ) {
      throw new Error('Gmail access changed. Review the current settings before saving.')
    }
    const next = { ...input, id: randomUUID(), allowedSenders }
    this.runtime.store.setSetting(`gmail-cursor:${next.id}`, cursor)
    this.abortBinding(expectedBindingId)
    this.runtime.store.setSetting(`gmail-binding:${botId}`, next)
    if (this.timer !== undefined) {
      void this.tick()
    }
    return next
  }

  isCurrent(botId: string, thread: BotChannelThread): boolean {
    const binding = this.binding(botId)
    return binding?.id === thread.bindingId && binding.accountEmail === this.account()
  }

  grantRecipient(botId: string, recipient: string): string {
    const email = bareMailbox(recipient)
    if (email === null) {
      throw new Error('Enter an exact Gmail recipient address.')
    }
    const existing = this.settings(botId).sendingRules.find((rule) => rule.recipient === email)
    if (existing !== undefined) {
      return existing.id
    }
    return this.rules.add(
      {
        kind: 'action',
        text: `Allow Gmail replies to ${email}`,
        action: { verb: 'bot_gmail_send', effect: 'allow', recipient: email },
        scope: { kind: 'bot', id: botId }
      },
      'user'
    ).id
  }

  async draft(role: GmailRole, text: string): Promise<{ draftId: string; recipient: string }> {
    const { binding, thread } = this.replyTarget(role)
    const target = thread.gmailReplyTo
    if (target === undefined) {
      throw new Error('This Gmail thread has no single reply recipient.')
    }
    const { draftId, reply } = await this.getClient(binding.accountEmail).createDraft(
      {
        messageId: target.messageId,
        recipient: target.recipient,
        threadId: thread.threadId,
        text
      },
      this.requestSignal(binding.id)
    )
    this.replyTarget(role)
    const id = randomUUID()
    this.runtime.store.setSetting(`gmail-draft:${id}`, {
      botId: role.botId,
      chatId: role.chatId,
      sessionId: role.sessionId,
      bindingId: binding.id,
      draftId,
      reply
    })
    return { draftId: id, recipient: reply.recipient }
  }

  prepareSend(role: GmailRole, id: string): BotGmailSendPlan {
    const { binding, thread } = this.replyTarget(role)
    const key = `gmail-draft:${id}`
    const parsed = draftSchema.safeParse(this.runtime.store.getSetting(key))
    if (
      !parsed.success ||
      parsed.data.botId !== role.botId ||
      parsed.data.chatId !== role.chatId ||
      parsed.data.sessionId !== role.sessionId ||
      parsed.data.bindingId !== binding.id ||
      parsed.data.reply.threadId !== thread.threadId ||
      parsed.data.reply.recipient !== thread.gmailReplyTo?.recipient
    ) {
      throw new Error('That draft does not belong to this Gmail chat.')
    }
    const { draftId, reply } = parsed.data
    return {
      recipient: reply.recipient,
      details: [
        `From: ${reply.accountEmail}`,
        `To: ${reply.recipient}`,
        `Subject: ${reply.subject}`,
        '',
        reply.text
      ],
      send: async () => {
        this.replyTarget(role)
        if (this.sending.has(id) || this.runtime.store.getSetting(key) === null) {
          throw new Error('This draft is already sending or was sent.')
        }
        this.sending.add(id)
        try {
          const sent = await this.getClient(binding.accountEmail).sendApprovedReply(
            draftId,
            reply,
            {
              recipient: reply.recipient,
              digest: reply.digest
            },
            this.requestSignal(binding.id)
          )
          this.runtime.store.setSetting(key, null)
          return { sent: true, messageId: sent.id }
        } finally {
          this.sending.delete(id)
        }
      }
    }
  }

  start(): void {
    if (this.timer !== undefined) {
      return
    }
    this.timer = setInterval(() => void this.tick(), POLL_INTERVAL)
    this.timer.unref()
    void this.tick()
  }

  dispose(): void {
    clearInterval(this.timer)
    this.timer = undefined
    this.polling?.abort()
    this.connecting?.abort()
    for (const controller of this.boundRequests.values()) {
      controller.abort()
    }
    this.boundRequests.clear()
  }

  async tick(): Promise<void> {
    if (this.polling !== undefined) {
      return
    }
    const account = this.account()
    if (account === null) {
      return
    }
    const controller = new AbortController()
    this.polling = controller
    try {
      const client = this.getClient(account)
      for (const bot of this.runtime.store.listBots()) {
        if (controller.signal.aborted) {
          break
        }
        const binding = this.binding(bot.id)
        if (binding === null || binding.accountEmail !== account) {
          continue
        }
        try {
          const key = `gmail-cursor:${binding.id}`
          const cursor = cursorSchema.parse(this.runtime.store.getSetting(key))
          const next: GmailCursor = await client.poll({
            cursor,
            filter: binding.filter,
            allowedInboundSenders: binding.allowedSenders,
            signal: controller.signal,
            onMessage: async (message) => this.admit(bot.id, binding, message, controller.signal)
          })
          if (!controller.signal.aborted && this.binding(bot.id)?.id === binding.id) {
            this.runtime.store.setSetting(key, next)
          }
        } catch {
          if (!controller.signal.aborted) {
            console.warn('[bots] Could not poll a Gmail binding', { botId: bot.id })
          }
        }
      }
    } catch {
      if (!controller.signal.aborted) {
        console.warn('[bots] Could not open the Gmail connection')
      }
    } finally {
      this.polling = undefined
    }
  }

  private admit(
    botId: string,
    binding: BotGmailBinding,
    message: GmailMessage,
    signal: AbortSignal
  ): void {
    signal.throwIfAborted()
    if (
      this.binding(botId)?.id !== binding.id ||
      this.runtime.store.getBot(botId)?.deletedAt !== null ||
      message.from === null ||
      (!message.isOwner &&
        (!message.senderVerified || !binding.allowedSenders.includes(message.from)))
    ) {
      return
    }
    const key = `gmail-route:${binding.accountEmail}:${message.threadId}`
    const parsed = routeSchema.safeParse(this.runtime.store.getSetting(key))
    const current =
      parsed.success &&
      this.binding(parsed.data.botId)?.id === parsed.data.bindingId &&
      this.runtime.store.getBot(parsed.data.botId)?.deletedAt === null
        ? parsed.data
        : null
    if (
      current !== null &&
      (current.botId !== botId ||
        (!message.isOwner &&
          current.replyTo !== null &&
          current.replyTo.recipient !== message.from))
    ) {
      return
    }
    const recipient = message.isOwner
      ? message.to.length === 1
        ? message.to[0]
        : null
      : message.from
    const replyTo =
      current?.replyTo ?? (recipient == null ? null : { messageId: message.id, recipient })
    const eventId =
      message.signedMessageId === null
        ? `mailbox:${message.id}`
        : `signed:${message.from}:${message.signedMessageId}`
    const result = this.runtime.enqueueChannel({
      botId,
      kind: 'gmail',
      bindingId: binding.id,
      threadId: message.threadId,
      eventId,
      title: message.subject || 'Gmail',
      sender: message.from,
      owner: message.isOwner,
      text: message.text,
      ...(replyTo === null ? {} : { gmailReplyTo: replyTo })
    })
    if (result === 'full') {
      throw new Error('Gmail work is waiting for space in the bot queue.')
    }
    if (
      (current === null || (current.replyTo === null && replyTo !== null)) &&
      (result === 'queued' || result === 'duplicate')
    ) {
      this.runtime.store.setSetting(key, { botId, bindingId: binding.id, replyTo })
    }
  }

  private abortBinding(id: string | null): void {
    if (id !== null) {
      this.boundRequests.get(id)?.abort()
      this.boundRequests.delete(id)
    }
  }

  private requestSignal(id: string): AbortSignal {
    let controller = this.boundRequests.get(id)
    if (controller === undefined) {
      controller = new AbortController()
      this.boundRequests.set(id, controller)
    }
    return controller.signal
  }

  private replyTarget(role: GmailRole): { binding: BotGmailBinding; thread: BotChannelThread } {
    const session = this.runtime.roleOf(role.sessionId)
    const chat = this.runtime.store.getChat(role.chatId)
    const binding = this.binding(role.botId)
    if (
      session?.chatId !== role.chatId ||
      session.botId !== role.botId ||
      chat?.channel?.kind !== 'gmail' ||
      binding === null ||
      !this.isCurrent(role.botId, chat.channel) ||
      !this.runtime.isRunnable(role.botId)
    ) {
      throw new Error('This chat has no active Gmail thread.')
    }
    return { binding, thread: chat.channel }
  }

  private binding(botId: string): BotGmailBinding | null {
    const parsed = BotGmailBindingSchema.safeParse(
      this.runtime.store.getSetting(`gmail-binding:${botId}`)
    )
    return parsed.success ? parsed.data : null
  }

  private createClient(credentials: GmailCredentials): GmailClient {
    const generation = this.generation
    return new GmailClient(credentials, {
      ...(this.fetch === undefined ? {} : { fetch: this.fetch }),
      onCredentialsChanged: (next) => {
        if (generation === this.generation) {
          this.vault.save('gmail', credentials.accountEmail, next)
        }
      }
    })
  }

  private getClient(email: string): GmailClient {
    this.client ??= this.createClient(credentialSchema.parse(this.vault.read('gmail', email)))
    return this.client
  }
}
