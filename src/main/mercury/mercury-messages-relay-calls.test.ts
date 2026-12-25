import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import type { MercuryRouteCall, MercuryRouteGrant } from './mercury-messages-relay'
import {
  attributedTurn,
  chatRequest,
  fakeUpstream,
  grant,
  KEYS,
  messages,
  post,
  REF_A,
  relayFor
} from './__fixtures__/fake-relay-harness'

const ask = { ...messages(), stream: false, output_config: { effort: 'high' } }

async function openRoute(
  status: number,
  reply: unknown,
  connection?: MercuryRouteGrant['connection']
) {
  const upstream = await fakeUpstream((_seen, response) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(reply))
  })
  const { relay, spend } = relayFor(upstream)
  const calls: MercuryRouteCall[] = []
  const route = await relay.issue({
    ...grant('profile-a', REF_A),
    bounds: { efforts: ['high'], maxOutputTokens: 2_048 },
    onCallEnded: (call) => calls.push({ ...call }),
    ...(connection
      ? { connection, authorizeUpstream: async () => ({ url: upstream.url, headers: {} }) }
      : {})
  })
  const headers = attributedTurn(spend, route)
  return { upstream, route, calls, headers, spend }
}

const SERVED = `${ask.model}-20260101`
const answered = {
  model: SERVED,
  usage: { input_tokens: 100, output_tokens: 10 }
}

it('tells the owner of a route what was sent and which model answered', async () => {
  const { route, calls, headers, spend } = await openRoute(200, answered)
  const attempt = randomUUID()
  await post(route.baseUrl, route.token, ask, {
    headers: { ...headers(), 'x-quirky-attempt-id': attempt }
  })
  expect(calls).toEqual([
    expect.objectContaining({
      attemptId: attempt,
      end: 'answered',
      effort: 'high',
      maxOutputTokens: 1_024,
      status: 200,
      servedModel: SERVED
    })
  ])
  expect(spend.ledger.attempt(attempt)).toMatchObject({
    state: 'settled',
    usage: { inputTokens: 100, outputTokens: 10 }
  })
})

it('tells it apart from a call the provider refused, and never quotes the key', async () => {
  const { route, calls, headers } = await openRoute(401, {
    type: 'error',
    error: { type: 'authentication_error', message: `bad key ${KEYS[REF_A]}` }
  })
  const reply = await post(route.baseUrl, route.token, ask, { headers: headers() })
  expect(calls).toMatchObject([
    { end: 'rejected', status: 401, fault: { kind: 'credential-rejected' }, servedModel: null }
  ])
  expect(JSON.stringify([reply, calls])).not.toContain(KEYS[REF_A])
})

it.each([
  ['effort', { output_config: { effort: 'max' } }],
  ['thinking', { thinking: { type: 'enabled', budget_tokens: 1_024 }, output_config: {} }],
  ['output', { max_tokens: 2_049 }]
])('sends nothing that asks for more %s than its route allows', async (_name, more) => {
  const { upstream, route, calls, headers } = await openRoute(200, answered)
  const reply = await post(route.baseUrl, route.token, { ...ask, ...more }, { headers: headers() })
  expect(reply.status).toBe(400)
  expect(upstream.seen).toEqual([])
  expect(calls).toEqual([])
})

const OPENROUTER = {
  provider: 'openrouter',
  model: ask.model,
  protocol: 'chat',
  billing: { kind: 'token', rates: { input: 2, output: 10, cacheRead: 2, cacheWrite: 2 } }
} as const
const chat = { ...chatRequest(ask.model, false), max_tokens: 1_024 }

it.each(['high', 'none'])('reads the effort "%s" as OpenRouter is sent it', async (effort) => {
  const { upstream, route, calls, headers } = await openRoute(200, answered, OPENROUTER)
  const reply = await post(
    route.baseUrl,
    route.token,
    { ...chat, reasoning: { effort } },
    { auth: 'bearer', headers: headers() }
  )
  expect(reply.status).toBe(200)
  expect(JSON.parse(upstream.seen[0]?.body ?? '')).toMatchObject({ reasoning: { effort } })
  expect(calls).toMatchObject([{ end: 'answered', effort }])
})

it.each([
  { reasoning: { effort: 'max' } },
  { reasoning_effort: 'high', reasoning: { effort: 'max' } },
  { reasoning: { max_tokens: 1_000 } },
  { reasoning: { enabled: true } }
])('refuses reasoning nobody approved for OpenRouter: %j', async (reasoning) => {
  const { upstream, route, headers } = await openRoute(200, answered, OPENROUTER)
  const reply = await post(
    route.baseUrl,
    route.token,
    { ...chat, ...reasoning },
    { auth: 'bearer', headers: headers() }
  )
  expect(reply.status).toBe(400)
  expect(upstream.seen).toEqual([])
})
