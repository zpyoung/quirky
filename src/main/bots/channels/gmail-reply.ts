import { createHash } from 'node:crypto'
import { gmailId } from './gmail-api'
import {
  bareMailbox,
  BOT_REPLY_HEADER,
  messageAddresses,
  unfold,
  uniqueHeader,
  type GmailProviderMessage
} from './gmail-message'

export type GmailDraftInput = Readonly<{
  messageId: string
  threadId: string
  recipient: string
  text: string
}>

type ReplyContent = Readonly<{
  accountEmail: string
  threadId: string
  recipient: string
  subject: string
  text: string
  inReplyTo: string
}>

export type GmailReply = ReplyContent & Readonly<{ digest: string }>
export type GmailReplyApproval = Readonly<{ recipient: string; digest: string }>

export function makeReply(
  accountEmail: string,
  input: GmailDraftInput,
  message: GmailProviderMessage
): { content: ReplyContent; raw: string } {
  if (message.id !== input.messageId || message.threadId !== input.threadId) {
    throw new Error('Gmail reply target does not match the original message and thread.')
  }
  const { from, to } = messageAddresses(message)
  const recipient = bareMailbox(input.recipient)
  const ownSent = message.labelIds.includes('SENT') && from === accountEmail
  if (!recipient || !(ownSent ? to.includes(recipient) : from === recipient)) {
    throw new Error('Gmail reply recipient must match a mailbox on the original message.')
  }
  const inReplyTo = unfold(uniqueHeader(message.payload, 'Message-ID') ?? '')?.trim() ?? ''
  const original = unfold(uniqueHeader(message.payload, 'Subject') ?? '')?.trim() ?? ''
  const subject = /^re:/i.test(original) ? original : `Re:${original ? ` ${original}` : ''}`
  const content = {
    accountEmail,
    recipient,
    threadId: message.threadId,
    subject,
    text: input.text,
    inReplyTo
  }
  return { content, raw: mime(content) }
}

export function bindDraft(id: string, content: ReplyContent, raw: string): GmailReply {
  return Object.freeze({ ...content, digest: digestOf(id, content, raw) })
}

export function approvedMessage(
  accountEmail: string,
  id: string,
  reply: GmailReply,
  approval: GmailReplyApproval
): { threadId: string; raw: string } {
  if (reply.accountEmail !== accountEmail || reply.recipient !== approval.recipient) {
    throw new Error('Gmail reply does not match the approved account and recipient.')
  }
  const raw = mime(reply)
  if (digestOf(id, reply, raw) !== approval.digest || reply.digest !== approval.digest) {
    throw new Error('Gmail reply no longer matches the approved content.')
  }
  return { threadId: reply.threadId, raw }
}

function digestOf(id: string, content: ReplyContent, raw: string): string {
  return createHash('sha256')
    .update(JSON.stringify([id, content.accountEmail, content.threadId, raw]))
    .digest('hex')
}

function mime(reply: ReplyContent): string {
  const { accountEmail, threadId, recipient, subject, text, inReplyTo } = reply
  if (
    bareMailbox(accountEmail) !== accountEmail ||
    bareMailbox(recipient) !== recipient ||
    !gmailId.safeParse(threadId).success ||
    !validMessageId(inReplyTo) ||
    unfold(subject) !== subject
  ) {
    throw new Error('Gmail reply needs a valid mailbox, thread, subject and parent Message-ID.')
  }
  const body =
    Buffer.from(text)
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? ''
  return Buffer.from(
    [
      `From: ${accountEmail}`,
      `To: ${recipient}`,
      `Subject: ${subjectHeader(subject)}`,
      `In-Reply-To: ${inReplyTo}`,
      `References: ${inReplyTo}`,
      `${BOT_REPLY_HEADER}: 1`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      body,
      ''
    ].join('\r\n')
  ).toString('base64url')
}

function validMessageId(id: string): boolean {
  return (
    id.length <= 250 &&
    !/\s/.test(id) &&
    /^<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+>$/.test(id)
  )
}

function subjectHeader(subject: string): string {
  if (/^[\t -~]*$/.test(subject) && subject.length < 980) {
    return subject
  }
  // Fold RFC 2047 words without splitting a UTF-8 character or introducing subject whitespace.
  const words: string[] = []
  let chunk = ''
  let bytes = 0
  for (const char of subject) {
    const size = Buffer.byteLength(char)
    if (bytes + size > 42) {
      words.push(encodedWord(chunk))
      chunk = ''
      bytes = 0
    }
    chunk += char
    bytes += size
  }
  words.push(encodedWord(chunk))
  return words.join('\r\n ')
}

function encodedWord(text: string): string {
  return `=?UTF-8?B?${Buffer.from(text).toString('base64')}?=`
}
