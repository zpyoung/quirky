import { request } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { MercuryMessagesRelay } from './mercury-messages-relay'
import { LedgerSpendGate, type MercuryObservedUsage } from './mercury-spend-gate'
import { MercurySpendLedger } from './mercury-spend-ledger'
import {
  KEYS,
  REF_A,
  attributedTurn,
  REF_B,
  fakeUpstream,
  grant,
  heldMicros,
  messages,
  newGate,
  post,
  relayFor,
  sse,
  type Reply
} from './__fixtures__/fake-relay-harness'

/** Counts what reaches the gate, so a call settled twice or never shows up. */
class CountingSpendGate extends LedgerSpendGate {
  settles = 0
  readonly ledger: MercurySpendLedger

  constructor() {
    const ledger = new MercurySpendLedger({ directory: ':memory:', now: () => 1_000 })
    ledger.heartbeat()
    super(ledger)
    this.ledger = ledger
  }

  override settle(attemptId: string, usage: MercuryObservedUsage | null): void {
    this.settles += 1
    super.settle(attemptId, usage)
  }
}

describe('MercuryMessagesRelay', () => {
  it('streams one owner turn to the fixed endpoint under that profile key and settles its usage', async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_1' })
      response.end(sse)
    })
    const spend = newGate()
    const { relay } = relayFor(upstream, spend)
    const route = await relay.issue(grant('profile-a', REF_A))
    expect(route.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/r\/[0-9a-f]{32}\/v1\/messages$/)
    const headers = attributedTurn(spend, route)

    const reply = await post(route.baseUrl, route.token, messages(), { headers: headers() })

    expect(reply.status).toBe(200)
    expect(reply.body).toBe(sse)
    expect(reply.headers['request-id']).toBe('req_1')
    const [call] = upstream.seen
    expect(call.headers['x-api-key']).toBe(KEYS[REF_A])
    expect(call.headers['anthropic-version']).toBe('2023-06-01')
    expect(call.headers.accept).toBe('text/event-stream')
    expect(JSON.parse(call.body)).toEqual(messages())
    // the route token is never forwarded and the key never comes back
    expect(JSON.stringify(call.headers)).not.toContain(route.token)
    expect(JSON.stringify(reply)).not.toContain(KEYS[REF_A])
    // settled once from the final cumulative usage, with nothing left held
    expect(heldMicros(spend)).toBe(0)
    expect(spend.ledger.totals('profile-a')[0].settledMicros).toBe(12 * 2 + 7 * 10)
  })

  it("gives each profile its own key, never another route's", async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"usage":{"input_tokens":1,"output_tokens":1}}')
    })
    const spend = newGate()
    const { relay } = relayFor(upstream, spend)
    const a = await relay.issue(grant('profile-a', REF_A))
    const b = await relay.issue(grant('profile-b', REF_B))
    const onA = attributedTurn(spend, a)
    const onB = attributedTurn(spend, b, 'profile-b')
    const json = { ...messages(), stream: false }

    expect((await post(b.baseUrl, b.token, json, { headers: onB() })).status).toBe(200)
    expect((await post(a.baseUrl, a.token, json, { headers: onA() })).status).toBe(200)
    // a's token on b's route is refused before anything is sent
    expect((await post(b.baseUrl, a.token, messages(), { headers: onA() })).status).toBe(401)
    // and so is a's grant on b's route, which names another launch
    expect((await post(b.baseUrl, b.token, json, { headers: onA() })).status).toBe(403)

    expect(upstream.seen.map((call) => call.headers['x-api-key'])).toEqual([
      KEYS[REF_B],
      KEYS[REF_A]
    ])
  })

  it("refuses anything but an authorized POST of the profile's model without calling Anthropic", async () => {
    const upstream = await fakeUpstream((_seen, response) => response.end('{}'))
    const spend = newGate()
    const { relay } = relayFor(upstream, spend)
    const route = await relay.issue(grant('profile-a', REF_A))
    const turn = attributedTurn(spend, route)
    const send = (url: string, token: string, body: unknown, method?: string) =>
      post(url, token, body, { headers: turn(), ...(method ? { method } : {}) })
    const base = new URL(route.baseUrl)

    const cases: [string, Promise<Reply>, number][] = [
      ['wrong token', send(route.baseUrl, 'not-the-token', messages()), 401],
      ['GET', send(route.baseUrl, route.token, '', 'GET'), 404],
      ['other path', send(`${base.origin}/v1/models`, route.token, messages()), 404],
      ['query string', send(`${route.baseUrl}?beta=true`, route.token, messages()), 404],
      ['other model', send(route.baseUrl, route.token, messages('claude-opus-5-5')), 400],
      ['extra field', send(route.baseUrl, route.token, { ...messages(), betas: ['x'] }), 400],
      [
        'too much output',
        send(route.baseUrl, route.token, { ...messages(), max_tokens: 1e6 }),
        400
      ],
      ['not JSON', send(route.baseUrl, route.token, '{'), 400]
    ]
    for (const [, reply, status] of cases) {
      expect((await reply).status).toBe(status)
    }
    expect(upstream.seen).toHaveLength(0)
  })

  it('refuses every call without a grant before it reaches Anthropic, a turn you sent included', async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"usage":{"input_tokens":1,"output_tokens":1}}')
    })
    const spend = newGate()
    const { relay } = relayFor(upstream, spend)
    const route = await relay.issue(grant('profile-a', REF_A))
    const body = { ...messages(), stream: false }

    // an owner that names no admission sends no grant headers at all, whoever started the turn
    const grantless = await post(route.baseUrl, route.token, body)
    expect(grantless.status).toBe(403)
    expect(JSON.parse(grantless.body).error.quirky_spend_refusal).toBe('grant-missing')
    expect(upstream.seen).toHaveLength(0)
    expect(spend.ledger.totals('profile-a')[0]?.projectedMicros ?? 0).toBe(0)

    const metered = await post(route.baseUrl, route.token, body, {
      headers: attributedTurn(spend, route)()
    })
    expect(metered.status).toBe(200)
    expect(upstream.seen).toHaveLength(1)
  })

  it('records the provider state an error implies', async () => {
    const answers: [number, Record<string, string>, unknown][] = [
      [
        401,
        {},
        { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }
      ],
      [
        429,
        { 'retry-after': '30' },
        { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }
      ],
      [
        400,
        {},
        {
          type: 'error',
          error: { type: 'invalid_request_error', message: 'Your credit balance is too low' }
        }
      ]
    ]
    let next = 0
    const upstream = await fakeUpstream((_seen, response) => {
      const [status, headers, body] = answers[next++]
      response.writeHead(status, { 'content-type': 'application/json', ...headers })
      response.end(JSON.stringify(body))
    })
    const spend = newGate()
    const { relay, faults } = relayFor(upstream, spend)
    const route = await relay.issue(grant('profile-a', REF_A))
    const turn = attributedTurn(spend, route)

    const statuses: number[] = []
    for (let call = 0; call < answers.length; call += 1) {
      statuses.push(
        (await post(route.baseUrl, route.token, messages(), { headers: turn() })).status
      )
    }

    expect(statuses).toEqual([401, 429, 400])
    expect(faults.map(({ fault }) => fault)).toEqual([
      { kind: 'credential-rejected', at: 1_000, retryAt: null },
      { kind: 'rate-limited', at: 1_000, retryAt: 31_000 },
      { kind: 'credit-exhausted', at: 1_000, retryAt: null }
    ])
    // a refused call billed nothing, so nothing stays reserved
    expect(heldMicros(spend)).toBe(0)
  })

  it('ends a streaming call at once when its route is revoked', async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('event: ping\ndata: {}\n\n')
    })
    const spend = newGate()
    const { relay } = relayFor(upstream, spend)
    const route = await relay.issue(grant('profile-a', REF_A))
    const turn = attributedTurn(spend, route)
    let started!: () => void
    const streaming = new Promise<void>((resolve) => (started = resolve))

    const reply = post(route.baseUrl, route.token, messages(), {
      headers: turn(),
      onResponse: () => started()
    }).catch((error: unknown) => error)
    await streaming
    route.revoke()

    await upstream.seen[0].closed
    await reply
    // a stream cut short reported no final usage, so its whole bound stays counted
    expect(spend.ledger.totals('profile-a')[0].uncertainCalls).toBe(1)
    expect(heldMicros(spend)).toBeGreaterThan(1024 * 10)
    expect((await post(route.baseUrl, route.token, messages(), { headers: turn() })).status).toBe(
      401
    )
    // a route id this relay never issued, as an owner from another launch would hold
    const foreign = route.baseUrl.replace(/\/r\/[0-9a-f]{32}\//, `/r/${'0'.repeat(32)}/`)
    expect((await post(foreign, route.token, messages(), { headers: turn() })).status).toBe(401)
    expect(upstream.seen).toHaveLength(1)
  })

  it('refuses a call for a profile that is not ready, with the reason', async () => {
    const upstream = await fakeUpstream((_seen, response) => response.end('{}'))
    const { relay, spend } = relayFor(upstream)
    const route = await relay.issue({
      profileKey: 'profile-a',
      credentialRef: REF_A,
      admit: () => ({ status: 403, message: 'This profile is paused.' })
    })
    const turn = attributedTurn(spend, route)

    const reply = await post(route.baseUrl, route.token, messages(), { headers: turn() })

    expect(reply.status).toBe(403)
    expect(JSON.parse(reply.body)).toEqual({
      type: 'error',
      error: { type: 'permission_error', message: 'This profile is paused.' }
    })
    expect(upstream.seen).toHaveLength(0)
  })

  it('passes on a sanitized error and keeps a server error uncertain, a client error unbilled', async () => {
    const leaked = 'sk-ant-api03-leaked-in-an-error-000000'
    const answers: [number, unknown][] = [
      [500, { type: 'error', error: { type: 'api_error', message: `boom ${leaked}` }, debug: 'x' }],
      [400, { type: 'error', error: { type: 'made_up_error', message: 'bad field' }, echo: leaked }]
    ]
    let next = 0
    const upstream = await fakeUpstream((_seen, response) => {
      const [status, body] = answers[next++]
      response.writeHead(status, { 'content-type': 'application/json', 'x-internal': leaked })
      response.end(JSON.stringify(body))
    })
    const spend = new CountingSpendGate()
    const { relay } = relayFor(upstream, spend)
    const route = await relay.issue(grant('profile-a', REF_A))
    const turn = attributedTurn(spend, route)

    const serverError = await post(route.baseUrl, route.token, messages(), { headers: turn() })
    const clientError = await post(route.baseUrl, route.token, messages(), { headers: turn() })

    expect(serverError.status).toBe(500)
    expect(JSON.parse(serverError.body)).toEqual({
      type: 'error',
      error: { type: 'api_error', message: 'boom [redacted]' }
    })
    expect(JSON.parse(clientError.body)).toEqual({
      type: 'error',
      error: { type: 'invalid_request_error', message: 'bad field' }
    })
    for (const reply of [serverError, clientError]) {
      expect(JSON.stringify(reply.headers)).not.toContain(leaked)
    }
    // the 500 may follow billed work, so its bound stays; the 400 billed nothing
    const [day] = spend.ledger.totals('profile-a')
    expect([day.uncertainCalls, day.settledMicros]).toEqual([1, 0])
    expect(spend.settles).toBe(2)
  })

  it('settles a call once when the owner hangs up mid-stream, keeping its bound uncertain', async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('event: ping\ndata: {}\n\n')
    })
    const spend = new CountingSpendGate()
    const { relay } = relayFor(upstream, spend)
    const route = await relay.issue(grant('profile-a', REF_A))
    const turn = attributedTurn(spend, route)

    const hungUp = new Promise<void>((resolve) => {
      const outgoing = request(
        route.baseUrl,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': route.token, ...turn() }
        },
        (incoming) => {
          incoming.once('data', () => {
            outgoing.destroy()
            resolve()
          })
        }
      )
      outgoing.on('error', () => {})
      outgoing.end(JSON.stringify(messages()))
    })
    await hungUp

    await upstream.seen[0].closed
    await vi.waitFor(() => expect(spend.settles).toBe(1))
    expect(spend.ledger.totals('profile-a')[0].uncertainCalls).toBe(1)
  })

  it('settles a call that never left as unbilled, once', async () => {
    const spend = new CountingSpendGate()
    const relay = new MercuryMessagesRelay({
      openCredential: (ref) => KEYS[ref] ?? null,
      spend,
      onProviderFault: () => {},
      upstream: {
        url: new URL('http://127.0.0.1:1/v1/messages'),
        request: () => {
          throw new Error('the request could not be built')
        }
      }
    })
    const route = await relay.issue(grant('profile-a', REF_A))
    const turn = attributedTurn(spend, route)

    const reply = await post(route.baseUrl, route.token, messages(), { headers: turn() })

    expect(reply.status).toBe(502)
    expect(spend.settles).toBe(1)
    expect(heldMicros(spend)).toBe(0)
    await relay.close()
  })
})
