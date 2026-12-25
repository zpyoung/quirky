import { describe, expect, it } from 'vitest'
import { PiRpcContextUsage } from './rpc-context-usage'

const priced = { input: 9, output: 3, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } }
const costOf = (context: PiRpcContextUsage, stats: unknown) =>
  context
    .stats(stats, 5)
    .flatMap((event) => (event.type === 'context.usage' ? [event.usage.sessionCost] : []))

describe('the cost of a Pi session', () => {
  it('is an estimate of the whole session', () => {
    const context = new PiRpcContextUsage()
    context.finished(priced)
    expect(costOf(context, { cost: 0.02, tokens: { total: 24 } })).toEqual([
      { usd: 0.02, capturedAt: 5, quality: 'estimated' }
    ])
  })

  it('is unknown, not free, when tokens were used at no price', () => {
    expect(costOf(new PiRpcContextUsage(), { cost: 0, tokens: { total: 24 } })).toEqual([undefined])
  })

  it('stays unknown after one message without a price, whatever was priced later', () => {
    const context = new PiRpcContextUsage()
    context.finished({ ...priced, cost: undefined })
    context.finished(priced)
    expect(costOf(context, { cost: 0.01, tokens: { total: 24 } })).toEqual([undefined])
  })

  it('is not doubted because a request failed before it used a token', () => {
    const context = new PiRpcContextUsage()
    context.finished({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } })
    context.finished(priced)
    expect(costOf(context, { cost: 0.01, tokens: { total: 12 } })).toMatchObject([{ usd: 0.01 }])
  })

  it('says nothing for a Pi that reports no totals', () => {
    expect(costOf(new PiRpcContextUsage(), {})).toEqual([])
  })
})
