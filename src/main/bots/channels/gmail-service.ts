import { randomUUID } from 'node:crypto'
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
import { bareMailbox, boundedInboundText } from './gmail-message'
import {
  gmailBindingsForAccount,
  gmailCredentialsSetting,
  gmailCursorSetting,
  gmailDraftSetting,
  gmailRouteSetting,
  gmailSendingRules,
  purgeGmailSettings
} from './gmail-settings'

const POLL_INTERVAL = 60_000

type GmailRole = BotSessionRole & { sessionId: string }

export class BotGmailService {
  private client: GmailClient | undefined
  private connecting: AbortController | undefined
  private disconnecting = false
  private configuring = new AbortController()
  private readonly removingBots = new Set<string>()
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
      sendingRules: gmailSendingRules(this.rules, botId)
    }
  }

  async connect(document: string, openExternal: (url: string) => Promise<void>): Promise<string> {
    if (this.disconnecting) {
      throw new Error('Gmail is disconnecting. Try again when it finishes.')
    }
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

  async disconnect(accountEmail: string): Promise<void> {
    if (this.disconnecting) {
      throw new Error('Gmail is already disconnecting.')
    }
    if (this.account() !== accountEmail) {
      throw new Error(
        'The connected account changed. Review your Gmail connection before disconnecting.'
      )
    }
    this.disconnecting = true
    this.connecting?.abort()
    this.polling?.abort()
    this.configuring.abort()
    for (const controller of this.boundRequests.values()) {
      controller.abort()
    }
    this.boundRequests.clear()
    try {
      // Keep the binding and protected credentials until Google confirms revocation.
      await this.getClient(accountEmail).revoke()
      this.generation++
      this.client = undefined
      const bindings = gmailBindingsForAccount(this.runtime.store, accountEmail)
      for (const { key } of bindings) {
        this.runtime.store.deleteSetting(key)
      }
      purgeGmailSettings(this.runtime.store, {
        accountEmail,
        bindingIds: bindings.map(({ bindingId }) => bindingId)
      })
      this.vault.remove('gmail', accountEmail)
      await Promise.all(
        bindings.map(({ botId, bindingId }) => this.runtime.purgeChannelBinding(botId, bindingId))
      )
    } finally {
      this.configuring = new AbortController()
      this.disconnecting = false
    }
  }

  async removeBot(botId: string): Promise<void> {
    if (this.disconnecting || this.removingBots.has(botId)) {
      throw new Error('Gmail access is already changing. Try again when it finishes.')
    }
    this.removingBots.add(botId)
    try {
      const binding = this.binding(botId)
      const accountEmail = this.account()
      if (
        accountEmail !== null &&
        binding?.accountEmail === accountEmail &&
        !this.runtime.store
          .listBots()
          .some((bot) => bot.id !== botId && this.binding(bot.id)?.accountEmail === accountEmail)
      ) {
        await this.disconnect(accountEmail)
        purgeGmailSettings(this.runtime.store, { botId })
        return
      }
      this.runtime.store.deleteSetting(`gmail-binding:${botId}`)
      this.abortBinding(binding?.id ?? null)
      purgeGmailSettings(this.runtime.store, {
        botId,
        ...(binding === null ? {} : { bindingId: binding.id })
      })
      if (binding !== null) {
        await this.runtime.purgeChannelBinding(botId, binding.id)
      }
    } finally {
      this.removingBots.delete(botId)
    }
  }

  async configure(
    botId: string,
    expectedBindingId: string | null,
    input: BotGmailBindingInput | null
  ): Promise<BotGmailBinding | null> {
    const current = this.binding(botId)
    if (
      this.disconnecting ||
      this.removingBots.has(botId) ||
      (current?.id ?? null) !== expectedBindingId
    ) {
      throw new Error('The Gmail binding changed. Review the current settings before saving.')
    }
    if (input === null) {
      this.runtime.store.deleteSetting(`gmail-binding:${botId}`)
      await this.purgeBinding(botId, current)
      return null
    }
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
    const signal = this.configuring.signal
    const cursor = await client.poll({ cursor: null, signal, onMessage: async () => {} })
    if (input.filter.label !== undefined) {
      const label = input.filter.label
      if (
        !(await client.listLabels(signal)).some(({ id, name }) => id === label || name === label)
      ) {
        throw new Error('The configured Gmail label was not found.')
      }
    }
    if (
      signal.aborted ||
      this.removingBots.has(botId) ||
      generation !== this.generation ||
      (this.binding(botId)?.id ?? null) !== expectedBindingId ||
      this.runtime.store.getBot(botId)?.deletedAt !== null
    ) {
      throw new Error('Gmail access changed. Review the current settings before saving.')
    }
    const next = { ...input, id: randomUUID(), allowedSenders }
    this.runtime.store.setSetting(`gmail-cursor:${next.id}`, { ...cursor, botId })
    this.runtime.store.setSetting(`gmail-binding:${botId}`, next)
    await this.purgeBinding(botId, current)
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
    const existing = gmailSendingRules(this.rules, botId).find((rule) => rule.recipient === email)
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
    const parsed = gmailDraftSetting.safeParse(this.runtime.store.getSetting(key))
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
        if (this.sending.has(id) || this.runtime.store.getSetting(key) == null) {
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
          this.runtime.store.deleteSetting(key)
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
    this.configuring.abort()
    for (const controller of this.boundRequests.values()) {
      controller.abort()
    }
    this.boundRequests.clear()
  }

  async tick(): Promise<void> {
    if (this.disconnecting || this.polling !== undefined) {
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
          const cursor = gmailCursorSetting.parse(this.runtime.store.getSetting(key))
          const next: GmailCursor = await client.poll({
            cursor,
            filter: binding.filter,
            allowedInboundSenders: binding.allowedSenders,
            signal: controller.signal,
            onMessage: async (message) => this.admit(bot.id, binding, message, controller.signal)
          })
          if (!controller.signal.aborted && this.binding(bot.id)?.id === binding.id) {
            this.runtime.store.setSetting(key, { ...next, botId: bot.id })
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
    const parsed = gmailRouteSetting.safeParse(this.runtime.store.getSetting(key))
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
      text: boundedInboundText(message.text),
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

  private async purgeBinding(botId: string, binding: BotGmailBinding | null): Promise<void> {
    if (binding !== null) {
      this.abortBinding(binding.id)
      purgeGmailSettings(this.runtime.store, { botId, onlyBindingId: binding.id })
      await this.runtime.purgeChannelBinding(botId, binding.id)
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
      this.disconnecting ||
      this.removingBots.has(role.botId) ||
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
    this.client ??= this.createClient(
      gmailCredentialsSetting.parse(this.vault.read('gmail', email))
    )
    return this.client
  }
}
