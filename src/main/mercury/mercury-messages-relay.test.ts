import { describe, expect, it } from 'vitest'
import {
  KEYS,
  REF_A,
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
    const close = spend.openOwnerTurn('profile-a', 'turn-1')

    const reply = await post(route.baseUrl, route.token, messages())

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
    close()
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
    spend.openOwnerTurn('profile-a', 'turn-a')
    spend.openOwnerTurn('profile-b', 'turn-b')
    // a second turn on one profile can't share its window
    expect(() => spend.openOwnerTurn('profile-a', 'turn-c')).toThrow()

    expect((await post(b.baseUrl, b.token, { ...messages(), stream: false })).status).toBe(200)
    expect((await post(a.baseUrl, a.token, { ...messages(), stream: false })).status).toBe(200)
    // a's token on b's route is refused before anything is sent
    expect((await post(b.baseUrl, a.token, messages())).status).toBe(401)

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
    spend.openOwnerTurn('profile-a', 'turn-1')
    const base = new URL(route.baseUrl)

    const cases: [string, Promise<Reply>, number][] = [
      ['wrong token', post(route.baseUrl, 'not-the-token', messages()), 401],
      ['GET', post(route.baseUrl, route.token, '', { method: 'GET' }), 404],
      ['other path', post(`${base.origin}/v1/models`, route.token, messages()), 404],
      ['query string', post(`${route.baseUrl}?beta=true`, route.token, messages()), 404],
      ['other model', post(route.baseUrl, route.token, messages('claude-opus-5-5')), 400],
      ['extra field', post(route.baseUrl, route.token, { ...messages(), betas: ['x'] }), 400],
      [
        'too much output',
        post(route.baseUrl, route.token, { ...messages(), max_tokens: 1e6 }),
        400
      ],
      ['not JSON', post(route.baseUrl, route.token, '{'), 400]
    ]
    for (const [, reply, status] of cases) {
      expect((await reply).status).toBe(status)
    }
    expect(upstream.seen).toHaveLength(0)
  })

  it("refuses calls outside a turn you sent, and past one turn's call budget", async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"usage":{"input_tokens":1,"output_tokens":1}}')
    })
    const spend = newGate()
    const { relay } = relayFor(upstream, spend)
    const route = await relay.issue(grant('profile-a', REF_A))
    const body = { ...messages(), stream: false }

    const unattended = await post(route.baseUrl, route.token, body)
    expect(unattended.status).toBe(403)
    expect(JSON.parse(unattended.body).error.quirky_spend_refusal).toBe('grant-missing')

    spend.openOwnerTurn('profile-a', 'turn-1')
    const statuses: number[] = []
    for (let call = 0; call < 17; call += 1) {
      statuses.push((await post(route.baseUrl, route.token, body)).status)
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(16)
    expect(statuses.at(-1)).toBe(403)
    expect(upstream.seen).toHaveLength(16)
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
    spend.openOwnerTurn('profile-a', 'turn-1')

    const statuses: number[] = []
    for (let call = 0; call < answers.length; call += 1) {
      statuses.push((await post(route.baseUrl, route.token, messages())).status)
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
    spend.openOwnerTurn('profile-a', 'turn-1')
    let started!: () => void
    const streaming = new Promise<void>((resolve) => (started = resolve))

    const reply = post(route.baseUrl, route.token, messages(), {
      onResponse: () => started()
    }).catch((error: unknown) => error)
    await streaming
    route.revoke()

    await upstream.seen[0].closed
    await reply
    // a stream cut short reported no final usage, so its whole bound stays counted
    expect(spend.ledger.totals('profile-a')[0].uncertainCalls).toBe(1)
    expect(heldMicros(spend)).toBeGreaterThan(1024 * 10)
    expect((await post(route.baseUrl, route.token, messages())).status).toBe(401)
    // a route id this relay never issued, as an owner from another launch would hold
    const foreign = route.baseUrl.replace(/\/r\/[0-9a-f]{32}\//, `/r/${'0'.repeat(32)}/`)
    expect((await post(foreign, route.token, messages())).status).toBe(401)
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
    spend.openOwnerTurn('profile-a', 'turn-1')

    const reply = await post(route.baseUrl, route.token, messages())

    expect(reply.status).toBe(403)
    expect(JSON.parse(reply.body)).toEqual({
      type: 'error',
      error: { type: 'permission_error', message: 'This profile is paused.' }
    })
    expect(upstream.seen).toHaveLength(0)
  })
})
