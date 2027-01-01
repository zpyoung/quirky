import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { PiRpcContextUsage } from './rpc-context-usage'

const statsFrame = z.looseObject({ command: z.literal('get_session_stats'), data: z.unknown() })

/** What Pi last answered about the session in a recorded chat. */
function recordedStats(capture: string): unknown {
  const lines = readFileSync(join(import.meta.dirname, '__fixtures__', `${capture}.jsonl`), 'utf8')
  return lines
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      const { raw } = z.object({ raw: z.string() }).parse(JSON.parse(line))
      const { data } = statsFrame.safeParse(JSON.parse(raw))
      return data?.data === undefined ? [] : [data.data]
    })
    .at(-1)
}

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

it('reports what a session cost as the estimate it is', () => {
  expect(costOf(new PiRpcContextUsage(), recordedStats('compaction'))).toEqual([
    { usd: 0.018085, capturedAt: 5, quality: 'estimated' }
  ])
})

it('doesn’t report a session Pi has no price for as free', () => {
  const events = new PiRpcContextUsage().stats(recordedStats('provider-fetch-error'), 7)
  expect(
    events.filter((event) => event.type === 'context.usage' && event.usage.sessionCost)
  ).toEqual([])
})

it('gives the inspector the context the chat shows', () => {
  const context = new PiRpcContextUsage()
  const used = () => context.snapshot().context.usedTokens
  context.setModel({ id: 'model', provider: 'provider', contextWindow: 1000 }, 1)
  expect(context.snapshot().context).toMatchObject({ windowTokens: 1000, usedTokens: null })
  context.live({ input: 10, output: 5, cacheRead: 200, cacheWrite: 30 }, 2)
  expect(used()).toBe(240)
  context.stats({ contextUsage: { tokens: 300, contextWindow: 800 } }, 3)
  expect(context.snapshot().context).toMatchObject({ windowTokens: 800, usedTokens: 300 })
  context.live({ input: 20, output: 5, cacheRead: 400, cacheWrite: 0 }, 4)
  expect(used()).toBe(420)
  context.compacting()
  expect(used()).toBeNull()
})
