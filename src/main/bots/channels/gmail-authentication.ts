import { Resolver } from 'node:dns/promises'
import type { DKIMResult } from 'mailauth/lib/types'
import { z } from 'zod'
import { bareMailbox, mailboxes, parseMessageId } from './gmail-message'

export type GmailResolveTxt = (name: string) => Promise<string[][]>
const resolver = new Resolver({ timeout: 1500, tries: 1 })
export const defaultGmailResolveTxt: GmailResolveTxt = (name) => resolver.resolveTxt(name)

const GOOGLE_SEALER = 'google.com'
const GOOGLE_RECEIVER = 'mx.google.com'
const authResults = z.object({
  mta: z.string(),
  dkim: z
    .array(
      z.object({ result: z.string(), header: z.object({ d: z.string().optional() }).optional() })
    )
    .default([]),
  dmarc: z
    .object({ result: z.string(), header: z.object({ from: z.string() }).optional() })
    .optional(),
  spf: z
    .object({ result: z.string(), smtp: z.object({ mailfrom: z.string() }).optional() })
    .optional()
})

/** Return the domain-authorized RFC Message-ID, never proof of individual mailbox ownership. */
export async function verifyInboundGmail(
  raw: Buffer,
  from: string,
  recipient: string,
  subjectFiltered: boolean,
  resolveTxt: GmailResolveTxt
): Promise<string | null> {
  const domain = from.slice(from.lastIndexOf('@') + 1)
  const lookups = new Map<string, Promise<string[][]>>()
  const options = {
    strict: true,
    maxSignatures: 8,
    resolver: async (name: string, type: string): Promise<string[][]> => {
      const key = name.toLowerCase()
      const record = /^([a-z0-9][a-z0-9.-]{0,126})\._domainkey\.(.+)$/.exec(key)
      if (type !== 'TXT' || !record || (record[2] !== domain && record[2] !== GOOGLE_SEALER)) {
        return []
      }
      let lookup = lookups.get(key)
      if (!lookup) {
        if (lookups.size >= 12) {
          return []
        }
        lookup = resolveTxt(key)
        lookups.set(key, lookup)
      }
      return lookup
    }
  }
  try {
    // Keep mail parsing and crypto out of startup until a poll has an eligible signed message.
    const { dkimVerify } = await import('mailauth/lib/dkim/verify')
    const verified = await dkimVerify(raw, options)
    const headers = verified.headers?.parsed ?? []
    const fromHeaders = headers.filter(({ key }) => key === 'from')
    const toHeaders = headers.filter(({ key }) => key === 'to')
    const messageIds = headers.filter(({ key }) => key === 'message-id')
    if (
      fromHeaders.length !== 1 ||
      toHeaders.length !== 1 ||
      messageIds.length !== 1 ||
      (subjectFiltered && headers.filter(({ key }) => key === 'subject').length !== 1)
    ) {
      return null
    }
    const mailbox = mailboxes(fromHeaders[0].line.toString('utf8').slice('From:'.length))
    const recipients = mailboxes(toHeaders[0].line.toString('utf8').slice('To:'.length))
    const signedMessageId = parseMessageId(
      messageIds[0].line.toString('utf8').slice('Message-ID:'.length)
    )
    if (
      !signedMessageId ||
      mailbox.length !== 1 ||
      mailbox[0] !== from ||
      !recipients.includes(recipient)
    ) {
      return null
    }
    // A directly verified, exactly aligned DKIM signature is independent of any received headers.
    if (verified.results.some((signature) => coversMessage(signature, domain, subjectFiltered))) {
      return signedMessageId
    }
    const chain = verified.arc
    const sealer = chain?.lastEntry?.['arc-seal']?.parsed?.d?.value
    if (!chain || typeof sealer !== 'string' || sealer.toLowerCase() !== GOOGLE_SEALER) {
      return null
    }
    const { arc } = await import('mailauth/lib/arc')
    const result = await arc(chain, options)
    if (
      result.status.result !== 'pass' ||
      !result.signature ||
      !coversMessage(result.signature, GOOGLE_SEALER, subjectFiltered)
    ) {
      return null
    }
    return isAlignedGoogleResult(result.authenticationResults, domain) ? signedMessageId : null
  } catch {
    return null
  }
}

function coversMessage(signature: DKIMResult, domain: string, subjectFiltered: boolean): boolean {
  if (
    signature.status.result !== 'pass' ||
    signature.signingDomain?.toLowerCase() !== domain ||
    signature.canonBodyLengthLimited !== false ||
    signature.status.testing
  ) {
    return false
  }
  // A valid signature addressed to somebody else must not admit a forwarded or replayed message.
  const signed = signature.signingHeaders?.keys.toLowerCase().split(/\s*:\s*/) ?? []
  return (
    signed.includes('from') &&
    signed.includes('to') &&
    signed.includes('message-id') &&
    (!subjectFiltered || signed.includes('subject'))
  )
}

function isAlignedGoogleResult(value: unknown, domain: string): boolean {
  const result = authResults.safeParse(value)
  if (!result.success || result.data.mta.toLowerCase() !== GOOGLE_RECEIVER) {
    return false
  }
  const { dkim, dmarc, spf } = result.data
  if (dkim.some(({ result, header }) => result === 'pass' && header?.d?.toLowerCase() === domain)) {
    return true
  }
  if (
    dmarc?.result !== 'pass' ||
    dmarc.header?.from.toLowerCase() !== domain ||
    spf?.result !== 'pass'
  ) {
    return false
  }
  const envelope = spf.smtp?.mailfrom
  if (!envelope) {
    return false
  }
  const mailbox = bareMailbox(envelope)
  return (mailbox ? mailbox.slice(mailbox.lastIndexOf('@') + 1) : envelope.toLowerCase()) === domain
}
