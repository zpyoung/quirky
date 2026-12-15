import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MercuryMessagesRelay } from './mercury-messages-relay'
import { LedgerSpendGate } from './mercury-spend-gate'
import { MercurySpendLedger, type MercuryGrantRequest } from './mercury-spend-ledger'
import { MERCURY_PRICE_BOOK, mercuryCallBoundMicros } from './mercury-spend-prices'
import {
  KEYS,
  REF_A,
  REF_B,
  chatRequest,
  chatSse,
  fakeUpstream,
  grant,
  messages,
  newGate,
  post,
  relayFor,
  responsesRequest,
  responsesSse,
  type Upstream
} from './__fixtures__/fake-relay-harness'

const json = { ...messages(), stream: false }
const usageReply = '{"usage":{"input_tokens":100,"output_tokens":10}}'
const SONNET = MERCURY_PRICE_BOOK.models['claude-sonnet-5-5']
/** The bound the relay reserves for `json`, computed the way the relay sizes it. */
const BOUND = mercuryCallBoundMicros(SONNET, {
  requestBytes: Buffer.byteLength(JSON.stringify(json)),
  maxOutputTokens: json.max_tokens,
  imageBlocks: 0
})
const SETTLED = 100 * SONNET.input + 10 * SONNET.output

function grantFor(
  ledger: MercurySpendLedger,
  launchId: string,
  change: Partial<MercuryGrantRequest> = {}
): { token: string; grantHash: string } {
  const minted = ledger.mintGrant({
    profileKey: 'profile-a',
    launchId,
    actor: 'avatar',
    role: 'avatar',
    trigger: 'owner',
    sessionId: 'sess_01',
    submissionId: randomUUID(),
    assignmentId: null,
    parentGrantHash: null,
    capMicros: null,
    model: 'claude-sonnet-5-5',
    ...change
  })
  if ('refused' in minted) {
    throw new Error(minted.refused)
  }
  return minted
}

function attributed(
  token: string,
  options: {
    kind?: string
    call?: string
    attempt?: string
    parent?: string
    session?: string
  } = {}
): Record<string, string> {
  return {
    'x-quirky-spend-grant': token,
    'x-quirky-session': options.session ?? 'sess_01',
    'x-quirky-admission': 'adm_01',
    'x-quirky-call-id': options.call ?? randomUUID(),
    'x-quirky-attempt-id': options.attempt ?? randomUUID(),
    'x-quirky-call-kind': options.kind ?? 'turn',
    ...(options.parent ? { 'x-quirky-parent-call': options.parent } : {})
  }
}

function refusal(body: string): string | undefined {
  return (JSON.parse(body) as { error: { quirky_spend_refusal?: string } }).error
    .quirky_spend_refusal
}

async function jsonUpstream(): Promise<Upstream> {
  return fakeUpstream((_seen, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(usageReply)
  })
}

describe('MercuryMessagesRelay spending', () => {
  it('sends a granted call, settles it once and never forwards its attribution', async () => {
    const upstream = await jsonUpstream()
    const { relay, spend } = relayFor(upstream)
    const route = await relay.issue(grant('profile-a', REF_A))
    const { token } = grantFor(spend.ledger, route.launchId)
    const attempt = randomUUID()

    const reply = await post(route.baseUrl, route.token, json, {
      headers: attributed(token, { attempt })
    })

    expect(reply.status).toBe(200)
    const [call] = upstream.seen
    expect(Object.keys(call.headers).some((name) => name.startsWith('x-quirky'))).toBe(false)
    expect(JSON.stringify(call)).not.toContain(token)
    const [day] = spend.ledger.totals('profile-a')
    expect(day.settledMicros).toBe(SETTLED)
    expect(day.projectedMicros).toBe(SETTLED)
    // the same attempt can never be spent twice, even after it settled
    const replay = await post(route.baseUrl, route.token, json, {
      headers: attributed(token, { attempt })
    })
    expect(replay.status).toBe(403)
    expect(refusal(replay.body)).toBe('attempt-reused')
    expect(upstream.seen).toHaveLength(1)
  })

  it('refuses partial, foreign or mismatched attribution before anything is sent', async () => {
    const upstream = await jsonUpstream()
    const { relay, spend } = relayFor(upstream)
    const a = await relay.issue(grant('profile-a', REF_A))
    const b = await relay.issue(grant('profile-b', REF_B))
    const { token } = grantFor(spend.ledger, a.launchId)
    const partial = attributed(token)
    delete partial['x-quirky-attempt-id']

    const cases: [Record<string, string>, string][] = [
      [partial, 'attribution-mismatch'],
      [{ 'x-quirky-call-id': randomUUID() }, 'grant-missing'],
      [attributed('x'.repeat(43)), 'grant-unknown'],
      [attributed(token, { session: 'sess_other' }), 'attribution-mismatch'],
      [attributed(token, { kind: 'title' }), 'call-kind-invalid'],
      [attributed(token, { kind: 'delegate' }), 'parent-missing'],
      [attributed(token, { kind: 'delegate', parent: randomUUID() }), 'parent-missing']
    ]
    for (const [headers, code] of cases) {
      const reply = await post(a.baseUrl, a.token, json, { headers })
      expect([reply.status, refusal(reply.body)]).toEqual([403, code])
    }
    // a grant minted for one launch is worthless on another profile's route
    const elsewhere = await post(b.baseUrl, b.token, json, { headers: attributed(token) })
    expect(refusal(elsewhere.body)).toBe('attribution-mismatch')
    // and a revoked route ends every grant minted for it
    a.revoke()
    const next = await relay.issue(grant('profile-a', REF_A))
    expect(
      refusal((await post(next.baseUrl, next.token, json, { headers: attributed(token) })).body)
    ).toBe('grant-closed')
    expect(upstream.seen).toHaveLength(0)
  })

  it('lets only one of two bots spend the last of a shared limit', async () => {
    // the winner's call is held open, so its whole bound is still reserved when the loser asks
    let answer: (response: ServerResponse) => void = () => {}
    const winner = new Promise<ServerResponse>((resolve) => {
      answer = resolve
    })
    const upstream = await fakeUpstream((_seen, response) => answer(response))
    const { relay, spend } = relayFor(upstream)
    const a = await relay.issue(grant('profile-a', REF_A))
    const b = await relay.issue(grant('profile-b', REF_B))
    const one = grantFor(spend.ledger, a.launchId, { actor: 'bot:one', role: 'bot' })
    const two = grantFor(spend.ledger, b.launchId, {
      profileKey: 'profile-b',
      actor: 'bot:two',
      role: 'bot'
    })
    expect(spend.ledger.setLimit({ scope: 'shared' }, 'day', BOUND + BOUND / 2, null)).toBe(true)

    const pending = [
      post(a.baseUrl, a.token, json, { headers: attributed(one.token) }),
      post(b.baseUrl, b.token, json, { headers: attributed(two.token) })
    ]
    const loser = await Promise.race(pending)
    expect([loser.status, refusal(loser.body)]).toEqual([403, 'limit-reached'])
    // the loser can be refused before the winner's request reaches upstream
    const response = await winner
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(usageReply)
    const replies = await Promise.all(pending)

    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 403])
    expect(upstream.seen).toHaveLength(1)
    expect(upstream.seen[0].headers['x-api-key']).toBe(
      replies[0].status === 200 ? KEYS[REF_A] : KEYS[REF_B]
    )
  })

  it("refuses a delegated call that would exceed its parent's limit", async () => {
    const upstream = await jsonUpstream()
    const { relay, spend } = relayFor(upstream)
    const route = await relay.issue(grant('profile-a', REF_A))
    const { token } = grantFor(spend.ledger, route.launchId, {
      assignmentId: 'assignment-1',
      capMicros: BOUND + SETTLED
    })
    const parent = randomUUID()

    const first = await post(route.baseUrl, route.token, json, {
      headers: attributed(token, { call: parent })
    })
    const child = await post(route.baseUrl, route.token, json, {
      headers: attributed(token, { kind: 'delegate', parent })
    })
    const nested = await post(route.baseUrl, route.token, json, {
      headers: attributed(token, { kind: 'delegate', parent })
    })

    expect(first.status).toBe(200)
    expect(child.status).toBe(200)
    expect([nested.status, refusal(nested.body)]).toEqual([403, 'parent-limit-reached'])
    expect(upstream.seen).toHaveLength(2)
  })

  it('keeps a reservation uncertain across a restart mid-stream and never releases it early', async () => {
    let now = 1_000
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('event: ping\ndata: {}\n\n')
    })
    const directory = mkdtempSync(join(tmpdir(), 'mercury-spend-'))
    const before = new MercurySpendLedger({ directory, now: () => now })
    before.heartbeat()
    const gate = newGate(before)
    const { relay } = relayFor(upstream, gate)
    const route = await relay.issue(grant('profile-a', REF_A))
    const { token } = grantFor(before, route.launchId)
    const attempt = randomUUID()
    let started!: () => void
    const streaming = new Promise<void>((resolve) => (started = resolve))
    const reply = post(route.baseUrl, route.token, messages(), {
      headers: attributed(token, { attempt }),
      onResponse: () => started()
    }).catch((error: unknown) => error)
    await streaming

    // another process opens the record while this one is gone without settling
    now += 10 * 60_000
    const after = new MercurySpendLedger({ directory, now: () => now })
    expect(after.heartbeat()).toBe(1)
    const [day] = after.totals('profile-a')
    expect(day.uncertainCalls).toBe(1)
    expect(day.uncertainMicros).toBeGreaterThan(0)
    // only the holder that reserved an attempt may settle it, so the newcomer can't release it
    after.settle(attempt, {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0
    })
    expect(after.totals('profile-a')[0].uncertainCalls).toBe(1)
    // the vanished holder's grant is closed, so its owner's next call is refused
    const late = await post(route.baseUrl, route.token, messages(), { headers: attributed(token) })
    expect(refusal(late.body)).toBe('grant-closed')
    route.revoke()
    await reply
    after.release()
  })

  it('settles duplicated usage frames once, from the final cumulative counts', async () => {
    const frames = [
      'data: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}',
      'data: {"type":"message_delta","usage":{"output_tokens":10}}',
      'data: {"type":"message_delta","usage":{"output_tokens":10}}',
      ''
    ].join('\n\n')
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(frames)
    })
    const { relay, spend } = relayFor(upstream)
    const route = await relay.issue(grant('profile-a', REF_A))
    const { token } = grantFor(spend.ledger, route.launchId)

    expect(
      (await post(route.baseUrl, route.token, messages(), { headers: attributed(token) })).status
    ).toBe(200)

    expect(spend.ledger.totals('profile-a')[0].settledMicros).toBe(SETTLED)
  })

  it('keeps the whole bound when a call ends without reporting usage', async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"content":[]}')
    })
    const { relay, spend } = relayFor(upstream)
    const route = await relay.issue(grant('profile-a', REF_A))
    const { token } = grantFor(spend.ledger, route.launchId)

    expect(
      (await post(route.baseUrl, route.token, json, { headers: attributed(token) })).status
    ).toBe(200)

    const [day] = spend.ledger.totals('profile-a')
    expect([day.settledMicros, day.uncertainMicros, day.projectedMicros]).toEqual([0, BOUND, BOUND])
  })

  it('refuses calls nothing can bound, and an exhausted credit refuses the profile', async () => {
    let status = 200
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(
        status === 200
          ? usageReply
          : '{"type":"error","error":{"type":"billing_error","message":"Your credit balance is too low"}}'
      )
    })
    const { relay, spend, faults } = relayFor(upstream)
    const route = await relay.issue(grant('profile-a', REF_A))
    const { token } = grantFor(spend.ledger, route.launchId)
    const serverTool = { ...json, tools: [{ type: 'web_search_20260318', name: 'web_search' }] }
    const document = {
      ...json,
      messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'file' } }] }]
    }

    for (const body of [serverTool, document]) {
      const reply = await post(route.baseUrl, route.token, body, { headers: attributed(token) })
      expect(refusal(reply.body)).toBe('bound-unavailable')
    }
    expect(upstream.seen).toHaveLength(0)

    status = 402
    expect(
      (await post(route.baseUrl, route.token, json, { headers: attributed(token) })).status
    ).toBe(402)
    expect(faults.at(-1)?.fault?.kind).toBe('credit-exhausted')
    // a refused call billed nothing, so it settles at zero
    const [day] = spend.ledger.totals('profile-a')
    expect([day.projectedMicros, day.uncertainCalls]).toEqual([0, 0])
  })

  it('records no key, prompt or grant token in what it keeps or answers', async () => {
    const upstream = await jsonUpstream()
    const ledger = new MercurySpendLedger({ directory: ':memory:', now: () => 1_000 })
    ledger.heartbeat()
    const gate = new LedgerSpendGate(ledger)
    const relay = new MercuryMessagesRelay({
      openCredential: (ref) => KEYS[ref] ?? null,
      spend: gate,
      onProviderFault: () => {},
      upstream: { url: upstream.url }
    })
    const route = await relay.issue(grant('profile-a', REF_A))
    const { token } = grantFor(ledger, route.launchId)
    ledger.setLimit({ scope: 'profile', profileKey: 'profile-a' }, 'day', 1, null)

    const refused = await post(route.baseUrl, route.token, json, { headers: attributed(token) })

    expect(refusal(refused.body)).toBe('limit-reached')
    const kept = JSON.stringify([ledger.totals(null), ledger.totals('profile-a'), refused])
    for (const secret of [KEYS[REF_A], token, route.token, 'hello', 'be brief']) {
      expect(kept).not.toContain(secret)
    }
    await relay.close()
  })

  it('settles OpenAI chat and responses JSON and SSE streams with cached token normalization', async () => {
    const upstream = await fakeUpstream((seen, response) => {
      if (seen.url?.includes('/chat/completions')) {
        const body = JSON.parse(seen.body) as { stream?: boolean }
        if (body.stream) {
          response.writeHead(200, { 'content-type': 'text/event-stream' })
          response.end(chatSse)
        } else {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(
            JSON.stringify({
              usage: {
                prompt_tokens: 100,
                completion_tokens: 10,
                prompt_tokens_details: { cached_tokens: 40 }
              }
            })
          )
        }
        return
      }
      const body = JSON.parse(seen.body) as { stream?: boolean }
      if (body.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.end(responsesSse)
      } else {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            usage: {
              input_tokens: 100,
              input_tokens_details: { cached_tokens: 40 },
              output_tokens: 10
            }
          })
        )
      }
    })
    const { relay, spend } = relayFor(upstream)
    const chatRoute = await relay.issue({
      ...grant('profile-a', REF_A),
      connection: {
        provider: 'openai',
        model: 'claude-sonnet-5-5',
        protocol: 'chat',
        billing: { kind: 'token' }
      },
      authorizeUpstream: async () => ({
        url: new URL(`${upstream.url.origin}/v1/chat/completions`),
        headers: { authorization: 'Bearer sk-openai-test-123456' }
      })
    })
    const respRoute = await relay.issue({
      ...grant('profile-b', REF_B),
      connection: {
        provider: 'openai',
        model: 'claude-sonnet-5-5',
        protocol: 'responses',
        billing: { kind: 'token' }
      },
      authorizeUpstream: async () => ({
        url: new URL(`${upstream.url.origin}/v1/responses`),
        headers: { authorization: 'Bearer sk-openai-test-123456' }
      })
    })
    const chatToken = grantFor(spend.ledger, chatRoute.launchId).token
    const respToken = grantFor(spend.ledger, respRoute.launchId, { profileKey: 'profile-b' }).token

    // 60 uncached * SONNET.input + 40 cached * SONNET.cacheRead + 10 * SONNET.output
    const expectedPerCall =
      60 * SONNET.input + Math.ceil(40 * SONNET.cacheRead) + 10 * SONNET.output

    expect(
      (
        await post(chatRoute.baseUrl, chatRoute.token, chatRequest('claude-sonnet-5-5', false), {
          auth: 'bearer',
          headers: attributed(chatToken)
        })
      ).status
    ).toBe(200)
    expect(
      (
        await post(chatRoute.baseUrl, chatRoute.token, chatRequest('claude-sonnet-5-5', true), {
          auth: 'bearer',
          headers: attributed(chatToken)
        })
      ).status
    ).toBe(200)
    expect(
      (
        await post(
          respRoute.baseUrl,
          respRoute.token,
          responsesRequest('claude-sonnet-5-5', false),
          { auth: 'bearer', headers: attributed(respToken) }
        )
      ).status
    ).toBe(200)
    expect(
      (
        await post(
          respRoute.baseUrl,
          respRoute.token,
          responsesRequest('claude-sonnet-5-5', true),
          {
            auth: 'bearer',
            headers: attributed(respToken)
          }
        )
      ).status
    ).toBe(200)

    expect(spend.ledger.totals('profile-a')[0].settledMicros).toBe(expectedPerCall * 2)
    expect(spend.ledger.totals('profile-b')[0].settledMicros).toBe(expectedPerCall * 2)
  })
})
