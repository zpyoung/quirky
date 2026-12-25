import { createElement } from 'react'
import { expect, it } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import type { MobileChatCostReport } from './mobile-chat-cost-read'
import { textIn } from './mobile-native-chat-message-row.test-fixture'
import { MobileNativeChatCost } from './MobileNativeChatCost'

const TOO_LOW = 'Some usage wasn’t reported or collected, so these sums can be too low.'
const NOTE =
  'A change listed with a loss happened at the same time, which doesn’t prove it was the cause. Estimates aren’t what you’re billed.'

const known = (tokens: number) => ({ tokens, unknownRequests: 0 })
const REPORT: MobileChatCostReport = {
  total: {
    requests: 3,
    tokens: { input: known(2_000), output: known(150), cacheRead: known(500) },
    cacheReadRatio: 0.25,
    prices: [
      { currency: 'USD', micros: 777, basis: { kind: 'charge' } },
      {
        currency: 'USD',
        micros: 4_400,
        basis: { kind: 'estimate', table: { name: 'quirky-claude-list', version: 'f96dedc47af9' } }
      }
    ],
    unpriced: { requests: 1, tokens: null }
  },
  recentLosses: [
    { id: 'event-1', turn: 2, cache: { lost: 900, explanation: 'system_time' } },
    { id: 'event-2', turn: null, cache: { lost: 90, explanation: { unknown: 'same_start' } } }
  ],
  childrenNotReported: 0,
  turnsPartlyCollected: 0,
  coverage: { refused: 0, removed: 0, missing: 0 }
}

async function words(reply: RpcResponse): Promise<string[]> {
  const source = { client: rpcTestClient([reply]), sessionId: 'session-1' }
  const renderer = await mountTreeAsync(createElement(MobileNativeChatCost, { source }))
  const [title, ...rest] = textIn(renderer.root)
  expect(title).toBe('Cost and prompt reuse')
  return rest
}

it('tells charges, estimates and unknown prices apart, and calls no change a cause', async () => {
  await expect(words(rpcOk({ status: 'report', report: REPORT }))).resolves.toEqual([
    'Model requests: 3',
    'Input: 2,000 tokens',
    'Read from the provider’s cache: 500 tokens, 25% of input',
    'Output: 150 tokens',
    'Charged by the provider: 0.0008 USD',
    'Estimate from quirky-claude-list f96dedc47af9: 0.0044 USD',
    'Requests without a price: 1 (tokens: unknown)',
    'Input that wasn’t read from the cache again:',
    'Turn 2: 900 tokens. Only a date or time in the instructions changed',
    '90 tokens. Unknown: nothing Quirky recorded had changed',
    NOTE
  ])
})

it.each([
  ['a child that reported nothing', { childrenNotReported: 1 }],
  ['a turn collected in part', { turnsPartlyCollected: 1 }],
  ['events past the limits', { coverage: { refused: 0, removed: 1, missing: 0 } }]
])('says that the sums can be too low for %s', async (_name, gap) => {
  const report = { ...REPORT, ...gap }
  await expect(words(rpcOk({ status: 'report', report }))).resolves.toContain(TOO_LOW)
})

it.each([
  [
    'a chat nobody observes',
    rpcOk({ status: 'not-observed', reason: 'off' }),
    'Observe isn’t collecting this chat, so its costs aren’t known.'
  ],
  [
    'a failed read',
    rpcFail('storage_unavailable'),
    'Quirky couldn’t load the costs. Close this and open it again to retry.'
  ]
])('says so for %s, and never that it cost nothing', async (_name, reply, said) => {
  await expect(words(reply)).resolves.toEqual([said])
})
