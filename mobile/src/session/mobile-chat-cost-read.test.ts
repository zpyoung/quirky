import { expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { readMobileChatCost } from './mobile-chat-cost-read'

const read = (reply: RpcResponse) => {
  const client = rpcTestClient([reply])
  return { client, cost: readMobileChatCost({ client, sessionId: 'session-1' }) }
}

const sum = (tokens: number | null) => ({ tokens, unknownRequests: 1 })
const REPORT = {
  total: {
    requests: 2,
    tokens: { input: sum(1_200), output: sum(null), cacheRead: sum(null) },
    cacheReadRatio: { unknown: 'no_input' },
    prices: [
      { currency: 'USD', micros: 777, basis: { kind: 'charge' } },
      {
        currency: 'USD',
        micros: 42,
        basis: {
          kind: 'estimate',
          table: { name: 'pi-bolt', version: { unknown: 'not_reported' } }
        }
      }
    ],
    unpriced: { requests: 1, tokens: null }
  },
  recentLosses: [
    { id: 'event-1', turn: 2, cache: { lost: 900, explanation: 'a-newer-host-says-this' } },
    { id: 'event-2', turn: null, cache: { lost: 90, explanation: { unknown: 'same_start' } } }
  ],
  childrenNotReported: 0,
  turnsPartlyCollected: 0,
  coverage: { refused: 0, removed: 0, missing: 0 }
}

it('reads one chat’s report with its unknowns, from a host that already says more', async () => {
  const { client, cost } = read(
    rpcOk({ status: 'report', report: { ...REPORT, newerField: { some: 'thing' } } })
  )
  await expect(cost).resolves.toEqual({ status: 'report', report: REPORT })
  expect(client.sendRequest.mock.calls[0]?.slice(0, 2)).toEqual([
    'traceObservation.cost',
    { session: 'session-1' }
  ])
})

it.each([
  ['a host without the method', rpcFail('Unknown method', 'method_not_found'), 'older-host'],
  ['a host that keeps it from phones', rpcFail('Forbidden', 'forbidden'), 'older-host'],
  ['a host whose storage is down', rpcFail('storage_unavailable'), 'failed'],
  ['an answer nobody can read', rpcOk({ status: 'report', report: {} }), 'failed'],
  ['a chat nobody observes', rpcOk({ status: 'not-observed', reason: 'erased' }), 'not-observed']
])('tells %s apart', async (_name, reply, status) => {
  await expect(read(reply).cost).resolves.toEqual({ status })
})
