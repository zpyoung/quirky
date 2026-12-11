import { inspect } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { parseSlackTokenDocument, SlackClient, type SlackMessage } from './slack'

const credentials = { botToken: 'xoxb-local-test', userToken: 'xoxp-local-test' }
const workspaceId = 'TTEAM'
const channelId = 'CENG'
const ownerUserId = 'WOWNER'
const botUserId = 'UBOT'
const outsider = 'UGUEST'

function message(ts: string, text: string, fields?: Record<string, unknown>) {
  return { type: 'message', ts, user: outsider, text, ...fields }
}

function fakeSlack(
  route: (method: string, url: URL, init?: RequestInit) => Response = () => {
    throw new Error('Unexpected Slack call')
  },
  {
    userTeam = workspaceId,
    userScopes = 'channels:history',
    userBot = false,
    botScopes = 'chat:write,im:write',
    botEnterpriseId,
    userEnterpriseId
  }: {
    userTeam?: string
    userScopes?: string
    userBot?: boolean
    botScopes?: string
    botEnterpriseId?: string
    userEnterpriseId?: string
  } = {}
) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = input instanceof Request ? new URL(input.url) : new URL(input)
    expect(url.origin).toBe('https://slack.com')
    expect(url.href).not.toContain('xox')
    expect(init?.redirect).toBe('error')
    const method = url.pathname.slice('/api/'.length)
    const auth = new Headers(init?.headers).get('authorization')
    if (method === 'auth.test') {
      if (auth === `Bearer ${credentials.botToken}`) {
        return Response.json(
          {
            ok: true,
            team_id: workspaceId,
            user_id: botUserId,
            bot_id: 'BAPP',
            enterprise_id: botEnterpriseId
          },
          {
            headers: { 'x-oauth-scopes': botScopes }
          }
        )
      }
      expect(auth).toBe(`Bearer ${credentials.userToken}`)
      return Response.json(
        {
          ok: true,
          team_id: userTeam,
          user_id: ownerUserId,
          enterprise_id: userEnterpriseId,
          ...(userBot && { bot_id: 'BFAKE' })
        },
        {
          headers: { 'x-oauth-scopes': userScopes }
        }
      )
    }
    const read = method === 'conversations.history' || method === 'conversations.replies'
    expect(auth).toBe(`Bearer ${read ? credentials.userToken : credentials.botToken}`)
    return route(method, url, init)
  })
}

function page(messages: unknown[], next?: string) {
  return Response.json({
    ok: true,
    messages,
    ...(next && { response_metadata: { next_cursor: next } })
  })
}

function capture(messages: SlackMessage[]) {
  return async (event: SlackMessage) => {
    messages.push(event)
  }
}

async function incoming(client: SlackClient): Promise<SlackMessage> {
  const events: SlackMessage[] = []
  await client.poll({ channelId, afterTs: '0', throughTs: '11.000000', onMessage: capture(events) })
  const event = events[0]
  if (!event) {
    throw new Error('Expected incoming message')
  }
  return event
}

describe('SlackClient', () => {
  it('validates the imported document before transport and exposes only authenticated identity', async () => {
    const fetch = fakeSlack()
    await expect(SlackClient.connect({ ...credentials, workspaceId }, { fetch })).rejects.toThrow(
      'Slack token document'
    )
    await expect(
      SlackClient.connect({ ...credentials, userToken: credentials.botToken }, { fetch })
    ).rejects.toThrow('Slack token document')
    expect(fetch).not.toHaveBeenCalled()
    expect(() => parseSlackTokenDocument(`bad JSON: ${credentials.userToken}`)).toThrow(
      /^Invalid Slack token document$/
    )
    const client = await SlackClient.connect(JSON.stringify(credentials), { fetch })
    expect(client.identity).toEqual({ workspaceId, ownerUserId, botUserId })
    expect(inspect(client)).not.toContain('xox')
  })

  it.each([
    { options: { userTeam: 'TDIFFERENT' }, error: /same workspace/ },
    { options: { userBot: true }, error: /authenticate a user/ },
    { options: { userScopes: 'channels:history,chat:write' }, error: /user token must grant only/ },
    { options: { userScopes: '' }, error: /user token must grant only/ },
    {
      options: { botScopes: 'chat:write,im:write,chat:write.customize' },
      error: /bot token must grant only/
    }
  ])('rejects mismatched identity or grants: $options', async ({ options, error }) => {
    await expect(
      SlackClient.connect(credentials, { fetch: fakeSlack(undefined, options) })
    ).rejects.toThrow(error)
  })

  it.each([
    { botEnterpriseId: undefined, userEnterpriseId: undefined, isOwner: false },
    { botEnterpriseId: 'EGRID', userEnterpriseId: 'EOTHER', isOwner: false },
    { botEnterpriseId: 'EGRID', userEnterpriseId: 'EGRID', isOwner: true }
  ])(
    'requires proof of a shared Enterprise organization for an owner message without user_team ($botEnterpriseId, $userEnterpriseId)',
    async ({ botEnterpriseId, userEnterpriseId, isOwner }) => {
      const fetch = fakeSlack(
        () =>
          page([message('10.000000', 'owner message', { user: ownerUserId, team: workspaceId })]),
        { botEnterpriseId, userEnterpriseId }
      )
      const client = await SlackClient.connect(credentials, { fetch })
      expect((await incoming(client)).isOwner).toBe(isOwner)
    }
  )

  it('backfills history and known threads across pages with stable, ascending checkpoints', async () => {
    const recent = '90000.000001'
    const old = '3000.000000'
    const afterTs = '100000.000000'
    const throughTs = '200000.000000'
    const fetch = fakeSlack((method, url) => {
      expect(url.searchParams.get('latest')).toBe('200000.000001')
      if (method === 'conversations.history') {
        expect(url.searchParams.get('oldest')).toBe('13600.000000')
        if (!url.searchParams.has('cursor')) {
          return page(
            [
              message('200001.000000', 'not in the snapshot'),
              message('190000.000001', 'foreign alias', { user: ownerUserId, user_team: 'TOTHER' }),
              message('170000.000004', 'broadcast copy', {
                thread_ts: recent,
                subtype: 'thread_broadcast'
              }),
              message('150000.000001', '  verbatim owner text\n', {
                user: ownerUserId,
                user_team: workspaceId,
                team: workspaceId
              })
            ],
            'history-next'
          )
        }
        expect(url.searchParams.get('cursor')).toBe('history-next')
        return page([
          message('140000.000002', 'not the owner by display name', { username: ownerUserId }),
          message('130000.000000', 'our own post', { user: botUserId }),
          message('120000.000000', 'automated post', { user: ownerUserId, bot_id: 'BOTHER' }),
          message('110000.000000', 'edit wrapper', {
            user: ownerUserId,
            subtype: 'message_changed'
          }),
          message(recent, 'old root', { reply_count: 3, latest_reply: throughTs })
        ])
      }
      expect(method).toBe('conversations.replies')
      expect(url.searchParams.get('oldest')).toBe(afterTs)
      if (url.searchParams.get('ts') === recent) {
        if (!url.searchParams.has('cursor')) {
          return page(
            [message(recent, 'duplicate root'), message('130000.000005', 'unbroadcast reply')],
            'thread-next'
          )
        }
        expect(url.searchParams.get('cursor')).toBe('thread-next')
        return page([
          message('170000.000004', 'actual threaded message'),
          message(throughTs, 'at the checkpoint boundary')
        ])
      }
      expect(url.searchParams.get('ts')).toBe(old)
      return page([message('160000.000001', 'reply to a much older known root')])
    })
    const client = await SlackClient.connect(credentials, { fetch })
    const events: SlackMessage[] = []
    let checkpoint = afterTs
    const done = await client.poll({
      channelId,
      afterTs,
      throughTs,
      threadRoots: [old],
      onMessage: async (event, next) => {
        const previous = checkpoint
        await Promise.resolve()
        expect(checkpoint).toBe(previous)
        expect(next > checkpoint).toBe(true)
        expect(next).toBe(event.messageTs)
        checkpoint = next
        events.push(event)
      }
    })
    expect(done).toBe(throughTs)
    expect(events.map(({ text, isOwner, replyTo }) => [text, isOwner, replyTo.threadTs])).toEqual([
      ['unbroadcast reply', false, recent],
      ['not the owner by display name', false, '140000.000002'],
      ['  verbatim owner text\n', true, '150000.000001'],
      ['reply to a much older known root', false, old],
      ['actual threaded message', false, recent],
      ['foreign alias', false, '190000.000001'],
      ['at the checkpoint boundary', false, recent]
    ])
    expect(events[0]).toMatchObject({
      eventId: `slack:${workspaceId}:${channelId}:130000.000005`,
      threadId: `slack:${workspaceId}:${channelId}:${recent}`,
      senderUserId: outsider,
      replyTo: { workspaceId, channelId, threadTs: recent }
    })
  })

  it('advances neither past an unread thread nor past an uncommitted callback', async () => {
    let threadUnavailable = true
    const root = '10.000000'
    const fetch = fakeSlack((method) => {
      if (method === 'conversations.history') {
        return page([
          message('10.000003', 'last'),
          message(root, 'root', { latest_reply: '10.000002' })
        ])
      }
      return threadUnavailable
        ? Response.json({ ok: false, error: 'missing_scope' })
        : page([message('10.000002', 'middle')])
    })
    const client = await SlackClient.connect(credentials, { fetch })
    const poll = { channelId, afterTs: '9.999999', throughTs: '10.000004' }
    let durable = poll.afterTs
    let failedEventId: string | undefined
    const onMessage = vi.fn(async (event: SlackMessage, next: string) => {
      if (event.text === 'middle') {
        failedEventId = event.eventId
        throw new Error('queue write failed')
      }
      durable = next
    })
    await expect(client.poll({ ...poll, onMessage })).rejects.toMatchObject({
      code: 'missing_scope'
    })
    expect(onMessage).not.toHaveBeenCalled()
    threadUnavailable = false
    await expect(client.poll({ ...poll, onMessage })).rejects.toThrow('queue write failed')
    expect(durable).toBe(root)
    expect(onMessage.mock.calls.map(([event]) => event.text)).toEqual(['root', 'middle'])
    const replay: SlackMessage[] = []
    await expect(
      client.poll({ ...poll, afterTs: durable, onMessage: capture(replay) })
    ).resolves.toBe(poll.throughTs)
    expect(replay.map((event) => event.text)).toEqual(['middle', 'last'])
    expect(replay[0]?.eventId).toBe(failedEventId)
  })

  it('continues time-only history and reply pages in their respective directions', async () => {
    const root = '9.000000'
    const fetch = fakeSlack((method, url) => {
      if (method === 'conversations.history') {
        if (url.searchParams.get('latest') === '20.000001') {
          return Response.json({
            ok: true,
            has_more: true,
            messages: [message('19.000000', 'top')]
          })
        }
        expect(url.searchParams.get('latest')).toBe('19.000000')
        return page([message(root, 'root', { latest_reply: '20.000000' })])
      }
      if (url.searchParams.get('oldest') === '9.000000') {
        return Response.json({
          ok: true,
          has_more: true,
          messages: [message('10.000001', 'first reply')]
        })
      }
      expect(url.searchParams.get('oldest')).toBe('10.000001')
      return page([message('20.000000', 'last reply')])
    })
    const client = await SlackClient.connect(credentials, { fetch })
    const events: SlackMessage[] = []
    await client.poll({
      channelId,
      afterTs: root,
      throughTs: '20.000000',
      onMessage: capture(events)
    })
    expect(events.map(({ text }) => text)).toEqual(['first reply', 'top', 'last reply'])
  })

  it('retries the same throttled read without repeating earlier pages or trusting error text', async () => {
    let calls = 0
    const fetch = fakeSlack((_method, url) => {
      calls++
      if (calls === 1) {
        expect(url.searchParams.has('cursor')).toBe(false)
        return page([message('10.000000', 'root')], 'next')
      }
      expect(url.searchParams.get('cursor')).toBe('next')
      return calls === 2
        ? new Response(null, { status: 429, headers: { 'Retry-After': '0' } })
        : Response.json({ ok: false, error: credentials.userToken })
    })
    const client = await SlackClient.connect(credentials, { fetch })
    const onMessage = vi.fn(async () => {})
    await expect(
      client.poll({ channelId, afterTs: '0', throughTs: '11.000000', onMessage })
    ).rejects.toThrow(/^Slack conversations.history: api_error$/)
    expect(calls).toBe(3)
    expect(onMessage).not.toHaveBeenCalled()
  })

  it('posts a long labeled answer only in the source thread and refuses privately with fixed copy', async () => {
    const writes: { method: string; body: Record<string, unknown> }[] = []
    const fetch = fakeSlack((method, _url, init) => {
      if (method === 'conversations.history') {
        return page([message('10.000000', 'UNTRUSTED request')])
      }
      writes.push({ method, body: JSON.parse(String(init?.body)) })
      return method === 'conversations.open'
        ? Response.json({ ok: true, channel: { id: 'DPRIVATE' } })
        : Response.json({ ok: true })
    })
    const client = await SlackClient.connect(credentials, { fetch })
    const event = await incoming(client)
    const answer = 'x'.repeat(32_000)
    await expect(
      client.postThreadReply({ ...event.replyTo, workspaceId: 'TOTHER' }, 'Shepherd', answer)
    ).rejects.toThrow('Invalid Slack reply target')
    await expect(
      client.postThreadReply(event.replyTo, 'Shepherd', 'x'.repeat(40_000))
    ).rejects.toThrow('message size limit')
    await client.postThreadReply(event.replyTo, 'Shepherd', `<@${outsider}> ${answer}`)
    await client.sendPrivateRefusal(event, 'Shepherd')
    expect(writes).toEqual([
      {
        method: 'chat.postMessage',
        body: {
          channel: channelId,
          thread_ts: '10.000000',
          text: `[Shepherd] &lt;@${outsider}&gt; ${answer}`,
          mrkdwn: false,
          parse: 'none',
          unfurl_links: false,
          unfurl_media: false
        }
      },
      { method: 'conversations.open', body: { users: outsider } },
      {
        method: 'chat.postMessage',
        body: {
          channel: 'DPRIVATE',
          text: '[Shepherd] Please ask my owner to make this request or add you to my who-may-ask list.',
          mrkdwn: false,
          parse: 'none',
          unfurl_links: false,
          unfurl_media: false
        }
      }
    ])
  })

  it('never falls back to a channel when Slack does not open a private DM', async () => {
    const fetch = fakeSlack((method) => {
      if (method === 'conversations.history') {
        return page([message('10.000000', 'request')])
      }
      expect(method).toBe('conversations.open')
      return Response.json({ ok: true, channel: { id: channelId } })
    })
    const client = await SlackClient.connect(credentials, { fetch })
    const event = await incoming(client)
    await expect(client.sendPrivateRefusal(event, 'Shepherd')).rejects.toMatchObject({
      method: 'conversations.open',
      code: 'invalid_response'
    })
  })
})
