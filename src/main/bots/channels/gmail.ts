import { z } from 'zod'
import {
  defaultGmailFetch,
  gmailFind,
  gmailId,
  gmailRequest,
  GmailRequestError,
  historyId,
  messageRef,
  type GmailFetch,
  type GmailMessageRef
} from './gmail-api'
import {
  defaultGmailResolveTxt,
  verifyInboundGmail,
  type GmailResolveTxt
} from './gmail-authentication'
import {
  bareMailbox,
  BOT_REPLY_HEADER,
  gmailMessage,
  messageAddresses,
  messageDetails,
  messageText,
  type GmailMessage
} from './gmail-message'
import {
  gmailProfile,
  gmailProfileResponse,
  refreshGmailToken,
  revokeGmailToken,
  type GmailCredentials,
  type GmailProfile
} from './gmail-oauth'
import {
  approvedMessage,
  bindDraft,
  makeReply,
  type GmailDraftInput,
  type GmailReply,
  type GmailReplyApproval
} from './gmail-reply'

export { connectGmail } from './gmail-oauth'
export type { GmailCredentials, GmailProfile } from './gmail-oauth'
export type { GmailFetch, GmailMessageRef } from './gmail-api'
export type { GmailResolveTxt } from './gmail-authentication'
export type { GmailMessage } from './gmail-message'
export type { GmailDraftInput, GmailReply, GmailReplyApproval } from './gmail-reply'

export type GmailFilter = Readonly<{ from?: string; to?: string; label?: string; subject?: string }>
export type GmailCursor = Readonly<{ accountEmail: string; historyId: string; checkedAt: number }>
export type GmailLabel = { id: string; name: string }
export type GmailPollInput = {
  cursor: GmailCursor | null
  filter?: GmailFilter
  /** If provided, skip other senders before fetching bodies; the account itself is still classified. */
  allowedInboundSenders?: readonly string[]
  onMessage: (message: GmailMessage) => Promise<void>
  signal?: AbortSignal
}

type ClientOptions = {
  fetch?: GmailFetch
  resolveTxt?: GmailResolveTxt
  onCredentialsChanged?: (credentials: GmailCredentials) => void | Promise<void>
}

type Token = { value: string; expiresAt: number }

const labelList = z.object({
  labels: z.array(z.object({ id: gmailId, name: z.string() })).default([])
})
const draftResult = z.object({ id: gmailId, message: messageRef })
const rawMessage = messageRef.extend({ raw: z.string().min(1) })
const attachmentResult = z.object({ data: z.string() })
const idRef = z.object({ id: gmailId })
const page = z.object({ nextPageToken: z.string().optional() })
const messageList = page.extend({ messages: z.array(idRef).default([]) })
const additions = z.object({ message: idRef })
const historyList = page.extend({
  historyId,
  history: z
    .array(
      z.object({
        messagesAdded: z.array(additions).default([]),
        labelsAdded: z.array(additions.extend({ labelIds: z.array(z.string()) })).default([])
      })
    )
    .default([])
})

/** Host-side transport. Admission, deduplication, cursor persistence and approval are the caller's. */
export class GmailClient {
  #credentials: GmailCredentials
  #credentialsDirty = false
  #token: Token | undefined
  #refreshing: Promise<Token> | undefined
  readonly #fetch: GmailFetch
  readonly #resolveTxt: GmailResolveTxt
  readonly #onCredentialsChanged: ClientOptions['onCredentialsChanged']

  constructor(
    credentials: GmailCredentials,
    {
      fetch = defaultGmailFetch,
      resolveTxt = defaultGmailResolveTxt,
      onCredentialsChanged
    }: ClientOptions = {}
  ) {
    this.#credentials = { ...credentials }
    this.#fetch = fetch
    this.#resolveTxt = resolveTxt
    this.#onCredentialsChanged = onCredentialsChanged
  }

  async getProfile(signal?: AbortSignal): Promise<GmailProfile> {
    const profile = await this.#request('profile', gmailProfileResponse, { signal })
    const email = bareMailbox(profile.emailAddress)
    if (!email || email !== this.#credentials.accountEmail) {
      throw new Error('Gmail credentials no longer match the connected account.')
    }
    return { email, historyId: profile.historyId }
  }

  async listLabels(signal?: AbortSignal): Promise<GmailLabel[]> {
    return (await this.#request('labels', labelList, { signal })).labels
  }

  async revoke(): Promise<void> {
    // A refresh already in flight may have rotated the token we need to revoke.
    await this.#refreshing?.catch(() => {})
    await revokeGmailToken(this.#fetch, this.#credentials.refreshToken)
  }

  /** Null starts now; a failed callback leaves the previous cursor usable for replay. */
  async poll({
    cursor,
    filter,
    allowedInboundSenders,
    onMessage,
    signal
  }: GmailPollInput): Promise<GmailCursor> {
    const accountEmail = this.#credentials.accountEmail
    const checkedAt = Date.now()
    if (!cursor) {
      return { accountEmail, checkedAt, historyId: (await this.getProfile(signal)).historyId }
    }
    if (cursor.accountEmail !== accountEmail || !historyId.safeParse(cursor.historyId).success) {
      throw new Error('Gmail cursor does not match the connected account.')
    }
    const sender = filterMailbox(filter?.from)
    const recipient = filterMailbox(filter?.to)
    const subject = filter?.subject?.trim().toLowerCase()
    const label = filter?.label?.trim()
    const labelId = label ? await this.#labelId(label, signal) : undefined
    let allowed: Set<string> | undefined
    if (allowedInboundSenders) {
      allowed = new Set()
      for (const entry of allowedInboundSenders) {
        const mailbox = filterMailbox(entry)
        if (mailbox) {
          allowed.add(mailbox)
        }
      }
    }
    const seen = new Set<string>()
    const deliver = async (id: string, after?: bigint): Promise<void> => {
      if (seen.has(id)) {
        return
      }
      seen.add(id)
      if (after !== undefined || allowed) {
        const metadata = await this.#message(id, 'metadata', signal)
        if (!metadata || (after !== undefined && BigInt(metadata.historyId) <= after)) {
          return
        }
        if (allowed) {
          const { from } = messageAddresses(metadata)
          if (from !== accountEmail && (!from || !allowed.has(from))) {
            return
          }
        }
      }
      const message = await this.#message(id, 'full', signal)
      const details = message && messageDetails(message, accountEmail)
      if (
        !message ||
        !details ||
        (sender && details.from !== sender) ||
        (recipient && !details.to.includes(recipient)) ||
        (labelId && !details.labelIds.includes(labelId)) ||
        (subject && !details.subject.toLowerCase().includes(subject))
      ) {
        return
      }
      let signedMessageId: string | null = null
      if (
        !details.labelIds.includes('SENT') &&
        details.from &&
        message.payload.headers?.some(({ name }) => /^(dkim-signature|arc-seal)$/i.test(name))
      ) {
        signedMessageId = await this.#verifyInbound(
          message,
          details.from,
          recipient ?? accountEmail,
          Boolean(subject),
          signal
        )
      }
      const text = await messageText(message, async (attachment) => {
        const path = `messages/${id}/attachments/${encodeURIComponent(attachment)}`
        return (await this.#request(path, attachmentResult, { signal })).data
      })
      assertActive(signal)
      await onMessage({
        ...details,
        text,
        signedMessageId,
        senderVerified: details.isOwner || signedMessageId !== null
      })
    }
    const latest = await this.#pollHistory(cursor.historyId, labelId, deliver, signal)
    if (latest !== null) {
      return { accountEmail, checkedAt, historyId: latest }
    }
    // Anchor before listing. Any arrivals missed by the paginated scan are read from history next time.
    const anchor = await this.getProfile(signal)
    const after = BigInt(cursor.historyId)
    let pageToken: string | undefined
    do {
      const query = new URLSearchParams({ maxResults: '500', fields: 'nextPageToken,messages/id' })
      if (labelId) {
        query.set('labelIds', labelId)
      }
      if (pageToken) {
        query.set('pageToken', pageToken)
      }
      const result = await this.#request('messages', messageList, { query, signal })
      for (const { id } of result.messages) {
        await deliver(id, after)
      }
      pageToken = result.nextPageToken
    } while (pageToken)
    return { accountEmail, checkedAt, historyId: anchor.historyId }
  }

  async createDraft(
    input: GmailDraftInput,
    signal?: AbortSignal
  ): Promise<{ draftId: string; reply: GmailReply }> {
    const target = { ...input }
    const message = await this.#message(checkedId(target.messageId), 'metadata', signal)
    if (!message) {
      throw new Error('The Gmail message to reply to no longer exists.')
    }
    const { content, raw } = makeReply(this.#credentials.accountEmail, target, message)
    const draft = await this.#request('drafts', draftResult, {
      body: { message: { threadId: content.threadId, raw } },
      signal
    })
    if (draft.message.threadId !== content.threadId) {
      throw new Error('Gmail did not put the draft in the requested thread.')
    }
    return { draftId: draft.id, reply: bindDraft(draft.id, content, raw) }
  }

  /** Atomically replace the draft with the approved MIME and send it. */
  async sendApprovedReply(
    draftId: string,
    reply: GmailReply,
    approval: GmailReplyApproval,
    signal?: AbortSignal
  ): Promise<GmailMessageRef> {
    const id = checkedId(draftId)
    const message = approvedMessage(this.#credentials.accountEmail, id, reply, approval)
    return this.#request('drafts/send', messageRef, { body: { id, message }, signal })
  }

  async #verifyInbound(
    { id, threadId }: GmailMessageRef,
    from: string,
    recipient: string,
    subjectFiltered: boolean,
    signal?: AbortSignal
  ): Promise<string | null> {
    const query = new URLSearchParams({ format: 'raw', fields: 'id,threadId,raw' })
    const message = await gmailFind(() =>
      this.#request(`messages/${id}`, rawMessage, { query, signal })
    )
    if (!message) {
      return null
    }
    if (message.id !== id || message.threadId !== threadId) {
      throw new Error('Google returned a different Gmail message than requested.')
    }
    return verifyInboundGmail(
      Buffer.from(message.raw, 'base64url'),
      from,
      recipient,
      subjectFiltered,
      this.#resolveTxt
    )
  }

  async #labelId(label: string, signal?: AbortSignal): Promise<string> {
    const labels = await this.listLabels(signal)
    const match = labels.find(({ id }) => id === label) ?? labels.find(({ name }) => name === label)
    if (!match) {
      throw new Error('The configured Gmail label was not found.')
    }
    return match.id
  }

  async #pollHistory(
    startHistoryId: string,
    labelId: string | undefined,
    deliver: (id: string) => Promise<void>,
    signal?: AbortSignal
  ): Promise<string | null> {
    let pageToken: string | undefined
    for (;;) {
      const query = new URLSearchParams({
        startHistoryId,
        historyTypes: 'messageAdded',
        maxResults: '500'
      })
      if (labelId) {
        query.append('historyTypes', 'labelAdded')
      }
      if (pageToken) {
        query.set('pageToken', pageToken)
      }
      const result = await gmailFind(() => this.#request('history', historyList, { query, signal }))
      if (!result) {
        return null
      }
      for (const entry of result.history) {
        for (const { message } of entry.messagesAdded) {
          await deliver(message.id)
        }
        for (const change of entry.labelsAdded) {
          if (labelId && change.labelIds.includes(labelId)) {
            await deliver(change.message.id)
          }
        }
      }
      pageToken = result.nextPageToken
      if (!pageToken) {
        return result.historyId
      }
    }
  }

  async #message(id: string, format: 'full' | 'metadata', signal?: AbortSignal) {
    const query = new URLSearchParams({ format })
    if (format === 'metadata') {
      for (const name of ['From', 'To', 'Subject', 'Message-ID', BOT_REPLY_HEADER]) {
        query.append('metadataHeaders', name)
      }
    }
    const message = await gmailFind(() =>
      this.#request(`messages/${id}`, gmailMessage, { query, signal })
    )
    if (message && message.id !== id) {
      throw new Error('Google returned a different Gmail message than requested.')
    }
    return message
  }

  async #request<T>(
    path: string,
    schema: z.ZodType<T>,
    options: { query?: URLSearchParams; body?: object; signal?: AbortSignal | undefined }
  ): Promise<T> {
    assertActive(options.signal)
    const token = await this.#getToken()
    try {
      return await gmailRequest(this.#fetch, token.value, path, schema, options)
    } catch (error) {
      if (
        !(error instanceof GmailRequestError) ||
        error.status !== 401 ||
        options.signal?.aborted
      ) {
        throw error
      }
      if (this.#token === token) {
        this.#token = undefined
      }
      const fresh = await this.#getToken()
      return gmailRequest(this.#fetch, fresh.value, path, schema, options)
    }
  }

  async #getToken(): Promise<Token> {
    if (this.#token && Date.now() < this.#token.expiresAt) {
      return this.#token
    }
    this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = undefined
    })
    return this.#refreshing
  }

  async #refresh(): Promise<Token> {
    const refreshedAt = Date.now()
    const tokens = await refreshGmailToken(this.#fetch, this.#credentials)
    const profile = await gmailProfile(this.#fetch, tokens.access_token)
    if (profile.email !== this.#credentials.accountEmail) {
      throw new Error('Gmail credentials no longer match the connected account.')
    }
    if (tokens.refresh_token && tokens.refresh_token !== this.#credentials.refreshToken) {
      this.#credentials = { ...this.#credentials, refreshToken: tokens.refresh_token }
      this.#credentialsDirty = true
    }
    if (this.#credentialsDirty && this.#onCredentialsChanged) {
      try {
        await this.#onCredentialsChanged({ ...this.#credentials })
      } catch {
        throw new Error('Could not save the updated Gmail connection.')
      }
      this.#credentialsDirty = false
    }
    this.#token = {
      value: tokens.access_token,
      expiresAt: refreshedAt + Math.max(0, tokens.expires_in - 30) * 1000
    }
    return this.#token
  }
}

function assertActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error('Gmail request was canceled.')
  }
}

function checkedId(id: string): string {
  if (!gmailId.safeParse(id).success) {
    throw new Error('Invalid Gmail message or body part ID.')
  }
  return id
}

function filterMailbox(address: string | undefined): string | undefined {
  const text = address?.trim()
  if (!text) {
    return undefined
  }
  const mailbox = bareMailbox(text)
  if (!mailbox) {
    throw new Error('Gmail sender and recipient filters must be exact mailbox addresses.')
  }
  return mailbox
}
