import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  SlackBindingSchema,
  type BotSlackBinding,
  type BotSlackBindingInput,
  type BotSlackConnection,
  type BotSlackSettings
} from '../../../shared/bots/bot-slack-config'
import type { BotChannelThread, BotSessionRole } from '../../../shared/bots/bot-types'
import type { BotChannelVault } from '../bot-channel-vault'
import type { BotRuntime } from '../bot-runtime'
import {
  parseSlackTokenDocument,
  SlackApiError,
  SlackClient,
  slackTimestampFromMs,
  type SlackMessage
} from './slack'
import { SLACK_SETTLE_MS, slackTimestamp } from './slack-poll'

const identitySchema = z.object({
  workspaceId: z.string(),
  ownerUserId: z.string(),
  botUserId: z.string()
})
const cursorSchema = z.custom<string>(slackTimestamp)
const backfillSchema = z.object({
  afterTs: cursorSchema,
  throughTs: cursorSchema,
  beforeRootTs: cursorSchema.nullable()
})
const BACKFILL_CADENCE_SECONDS = 600
const POLL_INTERVAL = 60_000
const REFUSAL_COOLDOWN_MS = 60 * 60_000
const BINDING_PREFIX = 'slack-binding:'

export class BotSlackService {
  private readonly clients = new Map<string, Promise<SlackClient>>()
  private readonly polling = new Map<string, AbortController>()
  private readonly replies = new Map<string, AbortController>()
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(
    private readonly runtime: BotRuntime,
    private readonly vault: BotChannelVault,
    private readonly connectClient = SlackClient.connect,
    private readonly now: () => number = Date.now
  ) {}

  settings(botId: string): BotSlackSettings {
    const connections = this.vault.list('slack').flatMap((workspaceId) => {
      const identity = identitySchema.safeParse(
        this.runtime.store.getSetting(`slack-identity:${workspaceId}`)
      )
      return identity.success ? [identity.data] : []
    })
    return { binding: this.binding(botId), connections }
  }

  async connect(document: string): Promise<BotSlackConnection> {
    const credentials = parseSlackTokenDocument(document)
    const client = await this.connectClient(credentials)
    const identity = client.identity
    const previous = identitySchema.safeParse(
      this.runtime.store.getSetting(`slack-identity:${identity.workspaceId}`)
    )
    if (
      this.vault.list('slack').includes(identity.workspaceId) &&
      previous.success &&
      (previous.data.ownerUserId !== identity.ownerUserId ||
        previous.data.botUserId !== identity.botUserId)
    ) {
      throw new Error('Disconnect this Slack workspace before changing its owner or app.')
    }
    await this.vault.save('slack', identity.workspaceId, credentials, () => {
      const saved = identitySchema.safeParse(
        this.runtime.store.getSetting(`slack-identity:${identity.workspaceId}`)
      )
      if (
        saved.success &&
        (saved.data.ownerUserId !== identity.ownerUserId ||
          saved.data.botUserId !== identity.botUserId)
      ) {
        throw new Error('Disconnect this Slack workspace before changing its owner or app.')
      }
    })
    this.runtime.store.setSetting(`slack-identity:${identity.workspaceId}`, identity)
    this.clients.set(identity.workspaceId, Promise.resolve(client))
    return identity
  }

  async disconnect(workspaceId: string): Promise<void> {
    await this.vault.remove('slack', workspaceId)
    this.clients.delete(workspaceId)
    const store = this.runtime.store
    store.deleteSetting(`slack-identity:${workspaceId}`)
    store.clearSlackRefusals(workspaceId)
    const bindings = new Map(
      store.slackWorkspaceBindings(workspaceId).map(({ botId, bindingId }) => [bindingId, botId])
    )
    for (const { key, value } of store.listSettings(BINDING_PREFIX)) {
      const binding = SlackBindingSchema.safeParse(value)
      if (binding.success && binding.data.workspaceId === workspaceId) {
        store.deleteSetting(key)
        bindings.set(binding.data.id, key.slice(BINDING_PREFIX.length))
      }
    }
    for (const id of bindings.keys()) {
      this.revokeBinding(id)
    }
    for (const [id, botId] of bindings) {
      await this.runtime.purgeChannelBinding(botId, id)
    }
  }

  async removeBot(botId: string): Promise<void> {
    const binding = this.binding(botId)
    if (binding !== null) {
      await this.configure(botId, binding.id, null)
    }
  }

  async configure(
    botId: string,
    expectedBindingId: string | null,
    input: BotSlackBindingInput | null
  ): Promise<BotSlackBinding | null> {
    const current = this.binding(botId)
    if ((current?.id ?? null) !== expectedBindingId) {
      throw new Error('The Slack binding changed. Review the current settings before saving.')
    }
    let next: BotSlackBinding | null = null
    if (input !== null) {
      if (!this.vault.list('slack').includes(input.workspaceId)) {
        throw new Error('Connect this Slack workspace first.')
      }
      for (const bot of this.runtime.store.listBots()) {
        if (bot.id === botId) {
          continue
        }
        const other = this.binding(bot.id)
        if (other?.workspaceId === input.workspaceId && other.channelId === input.channelId) {
          throw new Error('Another bot is already bound to this Slack channel.')
        }
      }
      const allowedUsers = [...new Set(input.allowedUsers)]
      if (
        current?.workspaceId === input.workspaceId &&
        current.channelId === input.channelId &&
        current.allowedUsers.length === allowedUsers.length &&
        allowedUsers.every((id) => current.allowedUsers.includes(id))
      ) {
        return current
      }
      next = { ...input, allowedUsers, id: randomUUID(), startsAt: this.now() }
    }
    const key = `${BINDING_PREFIX}${botId}`
    if (next === null) {
      this.runtime.store.deleteSetting(key)
    } else {
      this.runtime.store.setSetting(key, next)
    }
    if (current !== null) {
      this.revokeBinding(current.id)
      await this.runtime.purgeChannelBinding(botId, current.id)
    }
    if (next !== null && this.timer !== undefined) {
      void this.tick()
    }
    return next
  }

  private revokeBinding(id: string): void {
    this.polling.get(id)?.abort()
    this.replies.get(id)?.abort()
    this.replies.delete(id)
    this.runtime.store.deleteSetting(`slack-cursor:${id}`)
    this.runtime.store.deleteSetting(`slack-backfill:${id}`)
  }

  private claimRefusal(workspaceId: string, senderId: string): boolean {
    const now = this.now()
    return this.runtime.store.claimSlackRefusal(
      workspaceId,
      senderId,
      now,
      now + REFUSAL_COOLDOWN_MS
    )
  }

  isCurrent(botId: string, thread: BotChannelThread): boolean {
    const binding = this.binding(botId)
    return (
      binding?.id === thread.bindingId && this.vault.list('slack').includes(binding.workspaceId)
    )
  }

  async reply(role: BotSessionRole & { sessionId: string }, text: string): Promise<void> {
    const chat = this.runtime.store.getChat(role.chatId)
    const binding = this.binding(role.botId)
    if (
      chat?.channel?.kind !== 'slack' ||
      binding === null ||
      chat.channel.bindingId !== binding.id
    ) {
      throw new Error('This chat has no active Slack thread.')
    }
    const prefix = `slack:${binding.workspaceId}:${binding.channelId}:`
    const threadId = chat.channel.threadId
    const bot = this.runtime.store.getBot(role.botId)
    if (!threadId.startsWith(prefix) || bot === null) {
      throw new Error('This chat has no active Slack thread.')
    }
    const client = await this.client(binding.workspaceId)
    if (
      !this.isCurrent(role.botId, chat.channel) ||
      this.runtime.roleOf(role.sessionId)?.chatId !== chat.id ||
      !this.runtime.isRunnable(role.botId)
    ) {
      throw new Error('This chat no longer has access to its Slack thread.')
    }
    let controller = this.replies.get(binding.id)
    if (controller === undefined) {
      controller = new AbortController()
      this.replies.set(binding.id, controller)
    }
    await client.postThreadReply(
      {
        workspaceId: binding.workspaceId,
        channelId: binding.channelId,
        threadTs: threadId.slice(prefix.length)
      },
      bot.name,
      text,
      controller.signal
    )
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
    for (const controller of this.polling.values()) {
      controller.abort()
    }
    for (const controller of this.replies.values()) {
      controller.abort()
    }
    this.replies.clear()
  }

  async tick(): Promise<void> {
    const pending: Promise<void>[] = []
    for (const bot of this.runtime.store.listBots()) {
      const binding = this.binding(bot.id)
      if (binding === null || this.polling.has(binding.id)) {
        continue
      }
      const controller = new AbortController()
      this.polling.set(binding.id, controller)
      pending.push(
        this.poll(bot.id, bot.name, binding, controller.signal)
          .catch((error: unknown) => {
            if (!controller.signal.aborted) {
              console.warn('[bots] Slack poll failed', {
                workspaceId: binding.workspaceId,
                channelId: binding.channelId,
                ...(error instanceof SlackApiError ? { reason: error.code } : {})
              })
            }
          })
          .finally(() => {
            this.polling.delete(binding.id)
          })
      )
    }
    await Promise.all(pending)
  }

  private binding(botId: string): BotSlackBinding | null {
    const parsed = SlackBindingSchema.safeParse(
      this.runtime.store.getSetting(`slack-binding:${botId}`)
    )
    return parsed.success ? parsed.data : null
  }

  private client(workspaceId: string): Promise<SlackClient> {
    const current = this.clients.get(workspaceId)
    if (current !== undefined) {
      return current
    }
    const pending = this.vault
      .read('slack', workspaceId)
      .then((credentials) => this.connectClient(credentials))
      .then((client) => {
        const saved = identitySchema.parse(
          this.runtime.store.getSetting(`slack-identity:${workspaceId}`)
        )
        if (
          client.identity.workspaceId !== workspaceId ||
          client.identity.ownerUserId !== saved.ownerUserId ||
          client.identity.botUserId !== saved.botUserId
        ) {
          throw new Error('Slack identity changed. Connect the workspace again.')
        }
        return client
      })
    this.clients.set(workspaceId, pending)
    void pending.catch(() => {
      if (this.clients.get(workspaceId) === pending) {
        this.clients.delete(workspaceId)
      }
    })
    return pending
  }

  private async poll(
    botId: string,
    botName: string,
    binding: BotSlackBinding,
    signal: AbortSignal
  ): Promise<void> {
    const { workspaceId, channelId, id } = binding
    if (!this.vault.list('slack').includes(workspaceId)) {
      return
    }
    const client = await this.client(workspaceId)
    const { store } = this.runtime
    const key = `slack-cursor:${id}`
    const cursor = cursorSchema.safeParse(store.getSetting(key))
    const startsAt = slackTimestampFromMs(binding.startsAt)
    const prefix = `slack:${workspaceId}:${channelId}:`
    const known = new Set(this.runtime.channelThreadIds(botId, id))
    const admit = async (message: SlackMessage, admittedThreads = known) => {
      signal.throwIfAborted()
      if (this.binding(botId)?.id !== id || store.getBot(botId)?.deletedAt !== null) {
        return
      }
      const invoked = message.text.includes(`<@${client.identity.botUserId}>`)
      if (!message.isOwner && !invoked && !admittedThreads.has(message.threadId)) {
        return
      }
      if (message.isOwner || binding.allowedUsers.includes(message.senderUserId)) {
        const result = this.runtime.enqueueChannel({
          botId,
          kind: 'slack',
          bindingId: id,
          threadId: message.threadId,
          eventId: message.eventId,
          sender: message.senderUserId,
          text: message.text,
          title: `Slack · ${channelId}`,
          owner: message.isOwner
        })
        if (result === 'full') {
          throw new Error('Slack work is waiting for space in the bot queue.')
        }
        if (result !== 'deleted') {
          admittedThreads.add(message.threadId)
        }
        return
      }
      if (
        invoked &&
        store.enqueueChannelEvent(botId, id, message.eventId, () => true) === 'queued' &&
        this.claimRefusal(workspaceId, message.senderUserId)
      ) {
        await this.refuse(client, message, botName, signal)
      }
    }
    const throughTs = await client.poll({
      channelId,
      afterTs: cursor.success ? cursor.data : startsAt,
      throughTs: slackTimestampFromMs(Math.max(0, this.now() - SLACK_SETTLE_MS)),
      threadRoots: [...known]
        .filter((thread) => thread.startsWith(prefix))
        .map((thread) => thread.slice(prefix.length)),
      signal,
      onMessage: async (message, checkpointTs) => {
        await admit(message)
        signal.throwIfAborted()
        store.setSetting(key, checkpointTs)
      }
    })
    signal.throwIfAborted()
    store.setSetting(key, throughTs)

    const backfillKey = `slack-backfill:${id}`
    const saved = backfillSchema.safeParse(store.getSetting(backfillKey))
    const previous = saved.success ? saved.data : null
    const active = previous?.beforeRootTs != null
    const afterTs = active ? previous.afterTs : (previous?.throughTs ?? startsAt)
    if (!active && Number(throughTs) - Number(afterTs) < BACKFILL_CADENCE_SECONDS) {
      return
    }
    const snapshotTs = active ? previous.throughTs : throughTs
    // A historical reply must not inherit a thread binding created by a later message.
    const discovered = new Set<string>()
    const beforeRootTs = await client.scanOlderThreads({
      channelId,
      afterTs,
      throughTs: snapshotTs,
      ...(previous?.beforeRootTs == null ? {} : { beforeRootTs: previous.beforeRootTs }),
      signal,
      onMessage: (message) => admit(message, discovered)
    })
    signal.throwIfAborted()
    store.setSetting(backfillKey, { afterTs, throughTs: snapshotTs, beforeRootTs })
  }

  private async refuse(
    client: SlackClient,
    message: SlackMessage,
    botName: string,
    signal: AbortSignal
  ): Promise<void> {
    try {
      await client.sendPrivateRefusal(message, botName, signal)
    } catch (error) {
      if (
        !(error instanceof SlackApiError) ||
        ![
          'cannot_dm_user',
          'channel_not_found',
          'no_permission',
          'restricted_action',
          'user_not_found'
        ].includes(error.code)
      ) {
        throw error
      }
      console.warn('[bots] Slack refused a private reply', {
        workspaceId: client.identity.workspaceId,
        reason: error.code
      })
    }
  }
}
