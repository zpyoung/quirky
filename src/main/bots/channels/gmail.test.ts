import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  GmailClient,
  type GmailCursor,
  type GmailFetch,
  type GmailMessage,
  type GmailResolveTxt
} from './gmail'

const owner = 'ada@example.com'
const vendor = 'Lee@vendors.example'
const credentials = {
  accountEmail: owner,
  clientId: 'fixture.apps.googleusercontent.com',
  clientSecret: 'fixture-secret',
  refreshToken: 'fixture-refresh'
}
const cursor: GmailCursor = { accountEmail: owner, historyId: '9007199254740993', checkedAt: 1000 }
const next = '9007199254740994'
const rawText = "Don't change formatting.\n\n  Keep my indent.\n"
const bodyData = (text: string) => Buffer.from(text).toString('base64url')
const message = (
  id: string,
  headers = [['From', vendor]],
  labels = ['INBOX'],
  historyId = next
) => ({
  id,
  threadId: 'thread',
  labelIds: labels,
  historyId,
  internalDate: '1700000000000',
  payload: {
    mimeType: 'text/plain',
    headers: [
      ...headers,
      ['To', `Ada <${owner}>`],
      ['Subject', 'Vendor update'],
      ['Message-ID', '<original@vendors.example>']
    ].map(([name, value]) => ({ name, value })),
    body: { data: bodyData(rawText) }
  }
})

const history = (ids: string[], historyId = next) => ({
  historyId,
  history: [{ messagesAdded: ids.map((id) => ({ message: { id } })) }]
})

function clientFor(
  route: (resource: string, url: URL, init?: RequestInit) => Response | Promise<Response>,
  resolveTxt?: GmailResolveTxt,
  accountEmail = owner
) {
  const fetch: GmailFetch = async (address, init) => {
    const url = new URL(address)
    if (url.hostname === 'oauth2.googleapis.com') {
      return Response.json({ access_token: 'fixture-access', expires_in: 3600 })
    }
    if (url.pathname.endsWith('/profile')) {
      return Response.json({ emailAddress: accountEmail, historyId: next })
    }
    return route(url.pathname.split('/users/me/')[1], url, init)
  }
  return new GmailClient(
    { ...credentials, accountEmail },
    { fetch, ...(resolveTxt && { resolveTxt }) }
  )
}

describe('Gmail polling', () => {
  it('accepts directly signed or Google-sealed aligned mail, not forged results or changed content', async () => {
    const { createSeal } = await import('mailauth/lib/arc')
    const { dkimSign } = await import('mailauth/lib/dkim/sign')
    const consumerOwner = 'ada@gmail.com'
    const authoredId = '<review@vendors.example>'
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 1024 })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
    const dnsKey = `v=DKIM1; k=rsa; p=${publicKey.export({ type: 'spki', format: 'der' }).toString('base64')}`
    const headerList = 'from:to:message-id:subject'
    const original = (sender: string, to = consumerOwner) =>
      [
        `From: ${sender}`,
        `To: ${to}`,
        `Message-ID: ${authoredId}`,
        'Subject: Vendor update',
        '',
        'Please review the update.',
        ''
      ].join('\r\n')
    const signed = async (
      text: string,
      signingDomain: string,
      maxBodyLength?: number,
      headers = headerList
    ) => {
      const { signatures, errors } = await dkimSign(text, {
        strict: true,
        signatureData: [
          {
            signingDomain,
            selector: 'approved',
            privateKey: pem,
            headerList: headers,
            maxBodyLength
          }
        ]
      })
      expect(errors).toEqual([])
      return signatures + text
    }
    const seal = async (signingDomain: string, result: string) => {
      const source = original(vendor)
      const { headers, errors } = await createSeal(Buffer.from(source), {
        seal: {
          strict: true,
          signingDomain,
          selector: 'approved',
          privateKey: pem,
          headerList,
          authResults: `mx.google.com; ${result}`
        }
      })
      expect(errors).toEqual([])
      return `${headers.join('\r\n')}\r\n${source}`
    }
    const direct = await signed(original(vendor), 'vendors.example')
    const google = await seal(
      'google.com',
      'dmarc=pass header.from=vendors.example; spf=pass smtp.mailfrom=bounce@vendors.example'
    )
    const raw = new Map([
      ['direct', direct],
      ['direct-reinserted', direct],
      ['google', google],
      ['google-dkim', await seal('google.com', 'dkim=pass header.d=vendors.example')],
      [
        'unsigned-google-results',
        `Authentication-Results: mx.google.com; dmarc=pass header.from=vendors.example\r\n${original(vendor)}`
      ],
      [
        'forged-aar',
        google.replace(
          'smtp.mailfrom=bounce@vendors.example',
          'smtp.mailfrom=forged@vendors.example'
        )
      ],
      [
        'forged-google',
        (await seal('vendors.example', 'dkim=pass header.d=vendors.example')).replaceAll(
          'd=vendors.example;',
          'd=google.com;'
        )
      ],
      ['non-google', await seal('vendors.example', 'dkim=pass header.d=vendors.example')],
      [
        'relaxed-alignment',
        await seal(
          'google.com',
          'dmarc=pass header.from=vendors.example; spf=pass smtp.mailfrom=bounce@mta.vendors.example'
        )
      ],
      ['subdomain', await signed(original(vendor), 'mta.vendors.example')],
      ['wrong-recipient', await signed(original(vendor, 'other@example.com'), 'vendors.example')],
      ['unsigned-body-tail', await signed(original(vendor), 'vendors.example', 5)],
      ['changed-body', direct.replace('Please review', 'Please delete')],
      ['changed-arc-body', google.replace('Please review', 'Please delete')],
      ['changed-id', direct.replace(authoredId, '<forged@vendors.example>')],
      ['duplicate-subject', `Subject: Vendor update\r\n${direct}`],
      [
        'unsigned-subject',
        (
          await signed(
            original(vendor).replace('Vendor update', 'Unrelated'),
            'vendors.example',
            undefined,
            'from:to:message-id'
          )
        ).replace('Unrelated', 'Vendor update')
      ],
      ['duplicate-id', `Message-ID: <forged@vendors.example>\r\n${direct}`],
      ['duplicate-from', `From: ${vendor}\r\n${direct}`],
      ['inbound-owner-claim', await signed(original(consumerOwner), 'gmail.com')]
    ])
    const client = clientFor(
      (path, url) => {
        if (path === 'history') {
          return Response.json(history([...raw.keys()]))
        }
        const id = path.slice('messages/'.length)
        const from = id === 'inbound-owner-claim' ? consumerOwner : vendor
        const wire = raw.get(id) ?? ''
        const item = message(id, [
          ['From', from],
          ['DKIM-Signature', 'candidate'],
          ['ARC-Seal', 'candidate']
        ])
        return Response.json(
          url.searchParams.get('format') === 'raw'
            ? { id, threadId: item.threadId, raw: bodyData(wire) }
            : {
                ...item,
                payload: {
                  ...item.payload,
                  headers: item.payload.headers.map((header) =>
                    header.name === 'To'
                      ? {
                          ...header,
                          value: id === 'wrong-recipient' ? 'other@example.com' : consumerOwner
                        }
                      : header
                  ),
                  body: { data: bodyData(wire.split('\r\n\r\n')[1] ?? '') }
                }
              }
        )
      },
      async (name) => {
        expect(name).toMatch(/^approved\._domainkey\.(google\.com|vendors\.example|gmail\.com)$/)
        return [[dnsKey]]
      },
      consumerOwner
    )
    const received: GmailMessage[] = []
    await client.poll({
      cursor: { ...cursor, accountEmail: consumerOwner },
      filter: { subject: 'update' },
      onMessage: async (mail) => {
        received.push(mail)
      }
    })
    expect(
      received
        .filter((mail) => mail.senderVerified)
        .map(({ id, from, isOwner, signedMessageId }) => [id, from, isOwner, signedMessageId])
    ).toEqual([
      ['direct', vendor, false, authoredId],
      ['direct-reinserted', vendor, false, authoredId],
      ['google', vendor, false, authoredId],
      ['google-dkim', vendor, false, authoredId],
      ['inbound-owner-claim', consumerOwner, false, authoredId]
    ])
    expect(
      received.filter((mail) => !mail.senderVerified).every((mail) => mail.signedMessageId === null)
    ).toBe(true)
    expect(received.map(({ id }) => id)).toEqual([...raw.keys()])
  })

  it('skips full and raw messages and body attachments for senders outside the allowlist', async () => {
    const client = clientFor((path, url) => {
      if (path === 'labels') {
        return Response.json({ labels: [{ id: 'Label_1', name: 'vendors' }] })
      }
      if (path === 'history') {
        return Response.json(history(['unrelated', 'vendor', 'owner']))
      }
      if (path === 'messages/unrelated') {
        expect(url.searchParams.get('format')).toBe('metadata')
        return Response.json(
          message('unrelated', [['From', `"${vendor}" <elsewhere@vendors.example>`]], ['Label_1'])
        )
      }
      if (path === 'messages/vendor') {
        return Response.json(message('vendor', [['From', vendor]], ['Label_1']))
      }
      if (path === 'messages/owner') {
        return Response.json(message('owner', [['From', owner]], ['SENT', 'Label_1']))
      }
      throw new Error('unexpected Gmail request')
    })
    const received: string[] = []
    const onMessage = async ({ id }: GmailMessage) => {
      received.push(id)
    }
    await client.poll({
      cursor,
      filter: { label: 'vendors' },
      allowedInboundSenders: [vendor],
      onMessage
    })
    expect(received).toEqual(['vendor', 'owner'])
    received.length = 0
    await client.poll({
      cursor,
      filter: { label: 'vendors' },
      allowedInboundSenders: [],
      onMessage
    })
    expect(received).toEqual(['owner'])
  })

  it('keeps sender claims separate from mailbox authority and excludes the bot’s own replies', async () => {
    const proof = ['Authentication-Results', 'mx.google.com; dmarc=pass header.from=example.com']
    const messages = new Map([
      [
        'display',
        message('display', [['From', `"Ada, <${owner}>" <${vendor}>`], ['Reply-To', owner], proof])
      ],
      ['forged', message('forged', [['From', owner], proof, ['X-Quirky-Bot-Reply', '1']])],
      [
        'duplicate',
        message(
          'duplicate',
          [
            ['From', owner],
            ['fRoM', vendor]
          ],
          ['SENT']
        )
      ],
      ['multiple', message('multiple', [['From', `${owner}, ${vendor}`]], ['SENT'])],
      ['wrong', message('wrong', [['From', vendor]], ['SENT'])],
      ['owner', message('owner', [['From', 'Dr. Ada <ada@EXAMPLE.COM>']], ['SENT'])],
      ['lookalike', message('lookalike', [['From', 'ada+other@example.com']], ['SENT'])],
      [
        'bot',
        message(
          'bot',
          [
            ['From', owner],
            ['X-Quirky-Bot-Reply', '1']
          ],
          ['SENT']
        )
      ],
      ['draft', message('draft', [['From', owner]], ['DRAFT'])]
    ])
    const client = clientFor((path) => {
      if (path === 'history') {
        return Response.json(history([...messages.keys()]))
      }
      const found = messages.get(path.slice('messages/'.length))
      return found ? Response.json(found) : new Response(null, { status: 404 })
    })
    const received: GmailMessage[] = []
    await client.poll({
      cursor,
      onMessage: async (mail) => {
        received.push(mail)
      }
    })
    expect(
      received.map(({ id, from, senderVerified, isOwner }) => [id, from, senderVerified, isOwner])
    ).toEqual([
      ['display', vendor, false, false],
      ['forged', owner, false, false],
      ['duplicate', null, false, false],
      ['multiple', null, false, false],
      ['wrong', vendor, false, false],
      ['owner', owner, true, true],
      ['lookalike', 'ada+other@example.com', false, false]
    ])
    expect(received[0]).toMatchObject({ threadId: 'thread', text: rawText })
  })

  it('awaits durable delivery across pages and replays from the same cursor if a callback fails', async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let secondPage = false
    const client = clientFor((path, url) => {
      if (path === 'history') {
        expect(url.searchParams.get('startHistoryId')).toBe(cursor.historyId)
        if (url.searchParams.has('pageToken')) {
          secondPage = true
          return Response.json(history(['first', 'second'], '9007199254740996'))
        }
        return Response.json({ ...history(['first']), nextPageToken: 'page-two' })
      }
      return Response.json(message(path.slice('messages/'.length)))
    })
    const failed = client.poll({
      cursor,
      onMessage: async () => {
        entered.resolve()
        await release.promise
        throw new Error('database unavailable')
      }
    })
    await entered.promise
    expect(secondPage).toBe(false)
    release.resolve()
    await expect(failed).rejects.toThrow('database unavailable')
    const acknowledged: string[] = []
    const resumed = await client.poll({
      cursor,
      onMessage: async ({ id }) => {
        acknowledged.push(id)
      }
    })
    expect(acknowledged).toEqual(['first', 'second'])
    expect(resumed.historyId).toBe('9007199254740996')
  })

  it('filters exact mailboxes, label, and subject and reads an externalized plain body without attachments', async () => {
    const incoming = message('qualified', [['From', `"Vendor" <${vendor}>`]], ['Label_1'])
    const client = clientFor((path) => {
      switch (path) {
        case 'labels':
          return Response.json({ labels: [{ id: 'Label_1', name: 'vendors' }] })
        case 'history':
          return Response.json({
            historyId: next,
            history: [
              {
                ...history(['no-label', 'fake-name']).history[0],
                labelsAdded: [{ message: { id: 'qualified' }, labelIds: ['Label_1'] }]
              }
            ]
          })
        case 'messages/no-label':
          return Response.json(message('no-label'))
        case 'messages/fake-name':
          return Response.json(
            message('fake-name', [['From', `"${vendor}" <eve@vendors.example>`]], ['Label_1'])
          )
        case 'messages/qualified':
          return Response.json({
            ...incoming,
            payload: {
              mimeType: 'multipart/mixed',
              headers: incoming.payload.headers,
              parts: [
                {
                  mimeType: 'text/html',
                  body: { data: bodyData('<p>Not the preferred version</p>') }
                },
                {
                  mimeType: 'text/plain',
                  filename: 'forward.txt',
                  body: { data: bodyData('Not the body') }
                },
                { mimeType: 'text/plain', body: { attachmentId: 'part' } }
              ]
            }
          })
        case 'messages/qualified/attachments/part':
          return Response.json({ data: bodyData(rawText) })
        default:
          throw new Error('unexpected Gmail request')
      }
    })
    const received: GmailMessage[] = []
    await client.poll({
      cursor,
      filter: { from: vendor, to: owner, subject: ' UPDATE ', label: 'vendors' },
      onMessage: async (mail) => {
        received.push(mail)
      }
    })
    expect(received).toMatchObject([{ id: 'qualified', from: vendor, to: [owner], text: rawText }])
  })

  it('recovers an expired cursor, keeping a pre-scan anchor for arrivals outside the listing', async () => {
    let scanned = false
    const following = '9007199254740995'
    const client = clientFor((path, url) => {
      if (path === 'history') {
        if (url.searchParams.get('startHistoryId') === cursor.historyId) {
          return new Response(null, { status: 404 })
        }
        expect(scanned).toBe(true)
        expect(url.searchParams.get('startHistoryId')).toBe(next)
        return Response.json(history(['during-scan'], following))
      }
      if (path === 'messages') {
        if (!url.searchParams.has('pageToken')) {
          return Response.json({ messages: [{ id: 'old' }], nextPageToken: 'backfill-two' })
        }
        scanned = true
        return Response.json({ messages: [{ id: 'missed' }, { id: 'deleted' }] })
      }
      const id = path.slice('messages/'.length)
      if (id === 'deleted') {
        return new Response(null, { status: 404 })
      }
      return Response.json({
        ...message(id, undefined, undefined, id === 'old' ? cursor.historyId : next),
        internalDate: '10' // Imported mail can predate the cursor while having a newer history ID.
      })
    })
    const received: string[] = []
    const onMessage = async ({ id }: GmailMessage) => {
      received.push(id)
    }
    const recovered = await client.poll({ cursor, onMessage })
    expect(recovered.historyId).toBe(next)
    expect(received).toEqual(['missed'])
    const current = await client.poll({ cursor: recovered, onMessage })
    expect(current.historyId).toBe(following)
    expect(received).toEqual(['missed', 'during-scan'])
  })
})

describe('Gmail replies', () => {
  it('atomically sends and consumes only the approved snapshot even if the draft changes', async () => {
    type Preview = { raw: string; threadId: string }
    let preview: Preview | undefined
    let fetched = false
    const sent: { id: string; message: Preview }[] = []
    const client = clientFor((path, _url, init) => {
      if (path === 'messages/original') {
        return Response.json(
          message('original', [
            ['From', vendor],
            ['Reply-To', 'elsewhere@vendors.example']
          ])
        )
      }
      if (path === 'drafts/draft') {
        fetched = true
        return Response.json({ id: 'draft', message: preview })
      }
      const body = JSON.parse(String(init?.body))
      if (path === 'drafts') {
        preview = body.message
        return Response.json({ id: 'draft', message: { id: 'draft-message', threadId: 'thread' } })
      }
      if (path === 'drafts/send') {
        if (body.id !== 'draft' || !preview) {
          return new Response(null, { status: 404 })
        }
        sent.push(body)
        preview = undefined
        return Response.json({ id: 'sent', threadId: 'thread' })
      }
      throw new Error('unexpected Gmail request')
    })
    const input = {
      messageId: 'original',
      threadId: 'thread',
      recipient: vendor,
      text: 'Body\r\nBcc: hidden@vendors.example'
    }
    await expect(
      client.createDraft({ ...input, recipient: 'elsewhere@vendors.example' })
    ).rejects.toThrow('recipient')
    await expect(client.createDraft({ ...input, threadId: 'other' })).rejects.toThrow('thread')
    const { draftId, reply } = await client.createDraft(input)
    const approval = { recipient: reply.recipient, digest: reply.digest }
    const initial = preview
    const mime = Buffer.from(initial?.raw ?? '', 'base64url').toString()
    const [headers, body] = mime.split('\r\n\r\n')
    expect(headers).toContain(`To: ${vendor}\r\n`)
    expect(headers).toContain('In-Reply-To: <original@vendors.example>')
    expect(headers).not.toMatch(/^(?:Cc|Bcc):/im)
    expect(Buffer.from(body, 'base64').toString()).toBe(input.text)
    preview = { threadId: 'thread', raw: bodyData('To: else@vendors.example') }
    await expect(
      client.sendApprovedReply(draftId, { ...reply, recipient: 'else@vendors.example' }, approval)
    ).rejects.toThrow('recipient')
    await expect(
      client.sendApprovedReply(draftId, { ...reply, threadId: 'other' }, approval)
    ).rejects.toThrow('content')
    await expect(
      client.sendApprovedReply(draftId, { ...reply, text: 'changed' }, approval)
    ).rejects.toThrow('content')
    await expect(client.sendApprovedReply('another-draft', reply, approval)).rejects.toThrow(
      'content'
    )
    expect(sent).toEqual([])
    await expect(client.sendApprovedReply(draftId, reply, approval)).resolves.toEqual({
      id: 'sent',
      threadId: 'thread'
    })
    await expect(client.sendApprovedReply(draftId, reply, approval)).rejects.toThrow('404')
    expect(fetched).toBe(false)
    expect(preview).toBeUndefined()
    expect(sent).toEqual([{ id: draftId, message: initial }])
  })
})
