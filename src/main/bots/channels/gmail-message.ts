import { z } from 'zod'
import { historyId, messageRef } from './gmail-api'

const dotAtom = /^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*$/
const domainName =
  /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/

export function bareMailbox(value: string): string | null {
  const at = value.indexOf('@')
  if (at < 1 || at > 64 || value.length > 254 || /\s/.test(value)) {
    return null
  }
  const local = value.slice(0, at)
  const domain = value.slice(at + 1)
  return dotAtom.test(local) && domainName.test(domain) ? `${local}@${domain.toLowerCase()}` : null
}

export function unfold(value: string): string | null {
  const unfolded = value.replace(/\r\n(?=[\t ])/g, '')
  for (let i = 0; i < unfolded.length; i++) {
    const code = unfolded.charCodeAt(i)
    if (code !== 9 && (code < 32 || code === 127)) {
      return null
    }
  }
  return unfolded
}

export function parseMessageId(value: string): string | null {
  const id = unfold(value)?.trim()
  if (!id || id.length > 250 || !id.startsWith('<') || !id.endsWith('>')) {
    return null
  }
  const at = id.indexOf('@')
  return at > 1 && dotAtom.test(id.slice(1, at)) && dotAtom.test(id.slice(at + 1, -1)) ? id : null
}

/** Only one well-formed angle address or bare dot-atom per entry. No groups or obsolete routes. */
export function mailboxes(value: string): string[] {
  const input = unfold(value)
  if (!input) {
    return []
  }
  const addresses: string[] = []
  let token = ''
  let angle: string | undefined
  let quoted = false
  let comments = 0
  const finish = (): boolean => {
    const address = angle === undefined ? bareMailbox(token.trim()) : angle
    if (!address || (angle !== undefined && token.trim())) {
      return false
    }
    addresses.push(address)
    token = ''
    angle = undefined
    return true
  }
  for (let i = 0; i < input.length; i++) {
    const char = input[i]
    if (comments) {
      if (char === '\\') {
        i++
      } else if (char === '(') {
        comments++
      } else if (char === ')') {
        comments--
      }
    } else if (quoted) {
      token += char
      if (char === '\\') {
        token += input[++i] ?? ''
      } else if (char === '"') {
        quoted = false
      }
    } else if (char === '(') {
      token += ' '
      comments++
    } else if (char === '"') {
      token += char
      quoted = true
    } else if (char === '<' && angle === undefined) {
      const end = input.indexOf('>', i + 1)
      const phrase = token.replace(/"(?:[^"\\]|\\.)*"/g, '')
      if (end === -1 || /[@:;<>[\]\\]/.test(phrase)) {
        return []
      }
      const address = bareMailbox(input.slice(i + 1, end).trim())
      if (!address) {
        return []
      }
      angle = address
      token = ''
      i = end
    } else if (char === ',') {
      if (!finish()) {
        return []
      }
    } else if ('<>:;)'.includes(char)) {
      return []
    } else {
      token += char
    }
  }
  return !quoted && !comments && finish() ? addresses : []
}

type Header = { name: string; value: string }
type Part = {
  mimeType?: string | undefined
  filename?: string | undefined
  headers?: Header[] | undefined
  body?: { data?: string | undefined; attachmentId?: string | undefined } | undefined
  parts?: Part[] | undefined
}

const partSchema: z.ZodType<Part> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    body: z.object({ data: z.string().optional(), attachmentId: z.string().optional() }).optional(),
    parts: z.array(partSchema).optional()
  })
)

export const gmailMessage = messageRef.extend({
  labelIds: z.array(z.string()).default([]),
  historyId,
  internalDate: z.string().regex(/^\d{1,16}$/),
  payload: partSchema.default({})
})
export type GmailProviderMessage = z.infer<typeof gmailMessage>

export type GmailMessage = {
  id: string
  threadId: string
  /** Original RFC Message-ID covered by verified inbound authentication; null otherwise. */
  signedMessageId: string | null
  from: string | null
  to: string[]
  labelIds: string[]
  subject: string
  text: string
  receivedAt: number
  /** The From domain authorized the message, or Gmail reports it as sent by this account. */
  senderVerified: boolean
  isOwner: boolean
}

const IGNORED_LABELS = ['DRAFT', 'SPAM', 'TRASH', 'CHAT']
export const BOT_REPLY_HEADER = 'X-Quirky-Bot-Reply'
const MAX_INBOUND_TEXT_BYTES = 32 * 1024

export function uniqueHeader(part: Part, name: string): string | undefined {
  let value: string | undefined
  for (const header of part.headers ?? []) {
    if (header.name.toLowerCase() === name.toLowerCase()) {
      if (value !== undefined) {
        return undefined
      }
      value = header.value
    }
  }
  return value
}

export function messageAddresses(message: GmailProviderMessage) {
  const senders = mailboxes(uniqueHeader(message.payload, 'From') ?? '')
  return {
    from: senders.length === 1 ? senders[0] : null,
    to: mailboxes(uniqueHeader(message.payload, 'To') ?? '')
  }
}

export function messageDetails(
  message: GmailProviderMessage,
  owner: string
): Omit<GmailMessage, 'text' | 'senderVerified' | 'signedMessageId'> | null {
  if (message.labelIds.some((label) => IGNORED_LABELS.includes(label))) {
    return null
  }
  const { from, to } = messageAddresses(message)
  // Receiver-side domain authentication, including gmail.com DKIM, is not individual mailbox proof.
  const isOwner = message.labelIds.includes('SENT') && from === owner
  if (isOwner && uniqueHeader(message.payload, BOT_REPLY_HEADER) === '1') {
    return null
  }
  return {
    id: message.id,
    threadId: message.threadId,
    from,
    to,
    labelIds: message.labelIds,
    subject: unfold(uniqueHeader(message.payload, 'Subject') ?? '')?.trim() ?? '',
    receivedAt: Number(message.internalDate),
    isOwner
  }
}

export async function messageText(
  message: GmailProviderMessage,
  loadPart: (id: string) => Promise<string>
): Promise<string> {
  const plain: Part[] = []
  const html: Part[] = []
  const visit = (part: Part): void => {
    if (part.filename || /^attachment\b/i.test(uniqueHeader(part, 'Content-Disposition') ?? '')) {
      return
    }
    const mime = part.mimeType?.toLowerCase()
    if (mime === 'text/plain') {
      plain.push(part)
    } else if (mime === 'text/html') {
      html.push(part)
    } else if (mime?.startsWith('multipart/')) {
      part.parts?.forEach(visit)
    }
  }
  visit(message.payload)
  const selected = plain.length ? plain : html
  const text: string[] = []
  for (const part of selected) {
    const data =
      part.body?.data ?? (part.body?.attachmentId ? await loadPart(part.body.attachmentId) : '')
    const contentType = uniqueHeader(part, 'Content-Type') ?? ''
    const charset = /;\s*charset\s*=\s*"?([\w-]+)/i.exec(contentType)?.[1] ?? 'utf-8'
    let decoder: TextDecoder
    try {
      decoder = new TextDecoder(charset)
    } catch {
      decoder = new TextDecoder()
    }
    const decoded = decoder.decode(Buffer.from(data, 'base64url'))
    text.push(selected === html ? htmlText(decoded) : decoded)
  }
  return text.join('\n')
}

export function boundedInboundText(text: string): string {
  if (
    text.length <= MAX_INBOUND_TEXT_BYTES &&
    Buffer.byteLength(text, 'utf8') <= MAX_INBOUND_TEXT_BYTES
  ) {
    return text
  }
  const buffer = Buffer.allocUnsafe(MAX_INBOUND_TEXT_BYTES)
  const bytes = buffer.write(text, 'utf8')
  return buffer.toString('utf8', 0, bytes)
}

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

function htmlText(html: string): string {
  return html
    .replace(
      /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)|<\/?[a-z][^<>]*>/gi,
      (tag) => (/^<\/?(?:p|div|br|li|tr|blockquote|h[1-6])\b/i.test(tag) ? '\n' : '')
    )
    .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (entity, key: string) => {
      if (!key.startsWith('#')) {
        return entities[key.toLowerCase()] ?? entity
      }
      const hex = key[1]?.toLowerCase() === 'x'
      const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10)
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity
    })
    .trim()
}
