import type { BotGmailBinding } from '../../../shared/bots/bot-gmail-config'
import type { BotRuntime } from '../bot-runtime'
import type { GmailMessage } from './gmail'
import { boundedInboundText } from './gmail-message'
import { gmailRouteSetting, readGmailBinding } from './gmail-settings'

export function admitGmailMessage(
  runtime: BotRuntime,
  botId: string,
  binding: BotGmailBinding,
  message: GmailMessage,
  signal: AbortSignal
): void {
  signal.throwIfAborted()
  const { store } = runtime
  if (
    readGmailBinding(store, botId)?.id !== binding.id ||
    store.getBot(botId)?.deletedAt !== null ||
    message.from === null ||
    (!message.isOwner &&
      (!message.senderVerified || !binding.allowedSenders.includes(message.from)))
  ) {
    return
  }
  const key = `gmail-route:${binding.accountEmail}:${message.threadId}`
  const parsed = gmailRouteSetting.safeParse(store.getSetting(key))
  const current =
    parsed.success &&
    readGmailBinding(store, parsed.data.botId)?.id === parsed.data.bindingId &&
    store.getBot(parsed.data.botId)?.deletedAt === null
      ? parsed.data
      : null
  if (
    current !== null &&
    (current.botId !== botId ||
      (!message.isOwner && current.replyTo !== null && current.replyTo.recipient !== message.from))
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
  const result = runtime.enqueueChannel({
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
    store.setSetting(key, { botId, bindingId: binding.id, replyTo })
  }
}
