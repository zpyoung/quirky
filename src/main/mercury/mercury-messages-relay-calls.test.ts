import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import type { MercuryRouteCall } from './mercury-messages-relay'
import {
  attributedTurn,
  fakeUpstream,
  grant,
  KEYS,
  messages,
  post,
  REF_A,
  relayFor
} from './__fixtures__/fake-relay-harness'

const ask = { ...messages(), stream: false, output_config: { effort: 'high' } }

async function openRoute(status: number, reply: unknown) {
  const upstream = await fakeUpstream((_seen, response) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(reply))
  })
  const { relay, spend } = relayFor(upstream)
  const calls: MercuryRouteCall[] = []
  const route = await relay.issue({
    ...grant('profile-a', REF_A),
    bounds: { efforts: ['high'], maxOutputTokens: 2_048 },
    onCallEnded: (call) => calls.push({ ...call })
  })
  const headers = attributedTurn(spend, route)
  return { upstream, route, calls, headers, spend }
}

const answered = {
  model: 'claude-sonnet-5-5-20260101',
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
      servedModel: 'claude-sonnet-5-5-20260101'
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
  ['output', { max_tokens: 2_049 }]
])('sends nothing that asks for more %s than its route allows', async (_name, more) => {
  const { upstream, route, calls, headers } = await openRoute(200, answered)
  const reply = await post(route.baseUrl, route.token, { ...ask, ...more }, { headers: headers() })
  expect(reply.status).toBe(400)
  expect(upstream.seen).toEqual([])
  expect(calls).toEqual([])
})
