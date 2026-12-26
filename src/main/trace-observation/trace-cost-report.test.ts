import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readTrajectoryEvent, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { collectedTraceEvents } from './collected-trace-events'
import { attemptSpend, traceCostReport } from './trace-cost-report'
import {
  CHAT,
  costEvent,
  IN_PROGRESS,
  LISTED_MODEL,
  NO_USAGE,
  requestContext,
  usageBody,
  type Prompt
} from './trace-cost-test-fixture'
import { TraceEventStore } from './trace-event-store'

let folder: string
let store: TraceEventStore

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'quirky-trace-cost-'))
  store = TraceEventStore.open(join(folder, 'events.sqlite'))
})

afterEach(() => {
  store.close()
  rmSync(folder, { recursive: true, force: true })
})

/** What the store answers for these deliveries, which the contract must accept first. */
async function reported(deliveries: readonly TrajectoryEvent[], session: string | null = null) {
  for (const event of deliveries) {
    expect(readTrajectoryEvent(event)).toMatchObject({ status: 'read' })
    store.hold('collection', event, Buffer.alloc(16), 1)
  }
  const collected = await collectedTraceEvents(store, 'collection')
  return traceCostReport(collected, session)
}

const none = { tokens: null, unknownRequests: 0 }
const known = (tokens: number) => ({ tokens, unknownRequests: 0 })

const parentOfChild = { host: CHAT.host, session: CHAT.session, run: CHAT.session }
const CHILD = { host: CHAT.host, session: 'child', run: 'child', attempt: 'child-attempt' }
const childPlace = { session: 'child', attempt: 'child-attempt', turn: 'child-turn' }

describe('the ledger', () => {
  it('gives an attempt what its children spent, and another attempt only its own', () => {
    const charge = (micros: string) => ({
      cost: { currency: 'USD', micros, quality: 'reported' as const }
    })
    const spends = attemptSpend(
      [
        costEvent(1, usageBody(1, [100, 10, 0, 0], charge('1000'))),
        costEvent(2, { type: 'child', phase: 'started', child: CHILD }, {}, { span: 'child-span' }),
        costEvent(
          10,
          {
            type: 'launch',
            agent: 'pi-bolt',
            model: LISTED_MODEL,
            origin: {
              kind: 'child',
              parent: { ...parentOfChild, attempt: 'attempt' },
              at: { unknown: 'not_reported' }
            }
          },
          childPlace
        ),
        costEvent(11, usageBody(11, [500, 50, 0, 0], charge('777')), childPlace),
        costEvent(12, usageBody(12, [100, 10, 0, 0], charge('20')), { attempt: 'retry' })
      ],
      CHAT.session
    )
    const sums = [...spends].map(([attempt, { prices }]) => [
      attempt,
      prices.reduce((sum, { micros }) => sum + micros, 0)
    ])
    expect(sums).toEqual([
      ['attempt', 1777],
      ['retry', 20]
    ])
  })

  it('counts a parent, its child and a model switch once, however often their totals came', async () => {
    const childTotal = costEvent(
      4,
      usageBody(4, [500, 50, 100, 0], {
        cost: { currency: 'USD', micros: '777', quality: 'reported' }
      }),
      {},
      { parentSpan: 'child-span' }
    )
    const streamed = (revision: number, output: number) =>
      costEvent(
        2,
        usageBody(2, [100, output, 0, 1000]),
        {},
        { revision, ...(revision < 3 ? IN_PROGRESS : {}) }
      )
    const other = { model: { provider: 'standin', id: 'other' } } as const
    const report = await reported([
      costEvent(1, {
        type: 'launch',
        agent: 'pi-bolt',
        model: LISTED_MODEL,
        origin: { kind: 'new' }
      }),
      // Running totals of one request: a repeat, the final one, and an old one that comes late.
      streamed(1, 5),
      streamed(1, 5),
      streamed(3, 20),
      streamed(2, 11),
      costEvent(3, { type: 'child', phase: 'started', child: CHILD }, {}, { span: 'child-span' }),
      costEvent(
        10,
        {
          type: 'launch',
          agent: 'pi-bolt',
          model: LISTED_MODEL,
          origin: {
            kind: 'child',
            parent: { ...parentOfChild, attempt: 'attempt' },
            at: { unknown: 'not_reported' }
          }
        },
        childPlace
      ),
      costEvent(
        11,
        usageBody(11, [500, 50, 100, 0], {
          cost: { currency: 'USD', micros: '777', quality: 'reported' }
        }),
        childPlace
      ),
      // What the parent says the child spent in all. The child's own request is above.
      childTotal,
      costEvent(12, usageBody(12, [50, 30, 1000, 200], other), { turn: 'turn-2' })
    ])

    // By hand, input as fresh + read + written: 100 + 0 + 1000, 500 + 100 + 0, 50 + 1000 + 200.
    expect(report.total.requests).toBe(3)
    expect(report.total.tokens).toEqual({
      input: known(1100 + 600 + 1250),
      output: known(20 + 50 + 30),
      cacheRead: known(0 + 100 + 1000),
      cacheWrite: known(1000 + 0 + 200),
      reasoning: { tokens: null, unknownRequests: 3 }
    })
    expect(report.total.cacheReadRatio).toBeCloseTo(1100 / 2950)
    // The list price of a million tokens is 3 fresh, 15 back, 3.75 written: 300 + 300 + 3750.
    expect(report.total.prices).toEqual([
      {
        currency: 'USD',
        micros: 4350,
        requests: 1,
        basis: {
          kind: 'estimate',
          table: { name: 'quirky-claude-list', version: expect.stringMatching(/^[0-9a-f]{12}$/) }
        }
      },
      { currency: 'USD', micros: 777, requests: 1, basis: { kind: 'charge' } }
    ])
    expect(report.total.unpriced).toEqual({ requests: 1, tokens: 1250 + 30 })
    expect(report.byActor.map(({ actor, spend }) => [actor, spend.tokens.input.tokens])).toEqual([
      [{ kind: 'main' }, 2350],
      [{ kind: 'child', number: 1 }, 600]
    ])
    expect(report.byModel.map(({ model, spend }) => [model, spend.requests])).toEqual([
      [LISTED_MODEL, 2],
      [other.model, 1]
    ])
    expect(report.byTurn.map(({ spend }) => spend.requests)).toEqual([1, 1, 1])
    expect(report.childTotalsLeftOut).toBe(1)
    expect(report.childrenNotReported).toBe(0)
  })

  it('takes a child’s total when its own requests aren’t here, and says when nothing is', async () => {
    const child = (sequence: number, span: string) =>
      costEvent(
        sequence,
        { type: 'child', phase: 'started', child: { unknown: 'not_reported' } },
        {},
        { span }
      )
    const report = await reported([
      child(1, 'told'),
      costEvent(2, usageBody(2, [300, 30, 0, 0]), {}, { parentSpan: 'told' }),
      child(3, 'silent')
    ])
    expect(report.requests).toMatchObject([
      { purpose: 'child-total', actor: { kind: 'child', number: 1 }, cache: { state: 'first' } }
    ])
    expect(report.childrenNotReported).toBe(1)
  })

  it.each([
    [
      'reported no usage itself',
      { mine: [0, 0, 0, 0], more: { tokens: NO_USAGE } },
      { input: { tokens: 1000, unknownRequests: 1 }, output: { tokens: 95, unknownRequests: 1 } },
      [375, 888]
    ],
    [
      'is held in part, with a charge for that part',
      {
        mine: [500, 40, 0, 0],
        more: { cost: { currency: 'USD', micros: '600', quality: 'reported' } }
      },
      { input: known(1000), output: known(95) },
      [375, 600 + 288]
    ],
    [
      'is held in part, with an estimate that the charge replaces',
      { mine: [500, 40, 0, 0], more: {} },
      { input: known(1000), output: known(95) },
      [375, 888]
    ]
  ] satisfies [
    string,
    { mine: Parameters<typeof usageBody>[1]; more: Parameters<typeof usageBody>[2] },
    unknown,
    number[]
  ][])(
    'adds what a parent’s total says beyond a child that %s',
    async (_name, { mine, more }, tokens, micros) => {
      const { total, byActor, requests, childTotalsLeftOut } = await reported([
        // The list price: 100 * 3 + 5 * 15 = 375.
        costEvent(1, usageBody(1, [100, 5, 0, 0])),
        costEvent(3, { type: 'child', phase: 'started', child: CHILD }, {}, { span: 'child-span' }),
        costEvent(4, usageBody(4, mine, more), childPlace),
        costEvent(
          5,
          usageBody(5, [900, 90, 0, 0], {
            cost: { currency: 'USD', micros: '888', quality: 'reported' }
          }),
          {},
          { parentSpan: 'child-span' }
        )
      ])
      expect(total.tokens).toMatchObject(tokens)
      expect(total.prices.map((price) => price.micros)).toEqual(micros)
      expect(total.unpriced.requests).toBe(0)
      expect(byActor.map(({ spend }) => spend.tokens.input.tokens)).toEqual([100, 900])
      expect(requests[0]?.purpose).toBe('child-rest')
      expect(childTotalsLeftOut).toBe(0)
    }
  )

  it('counts a grandchild inside the total of its parent once', async () => {
    const under = (session: string) => ({ session, attempt: `${session}-attempt`, turn: null })
    const attempt = (name: string) => ({
      host: CHAT.host,
      session: name,
      run: name,
      attempt: `${name}-attempt`
    })
    const { total } = await reported([
      costEvent(
        1,
        { type: 'child', phase: 'started', child: attempt('child') },
        {},
        { span: 'child-span' }
      ),
      costEvent(
        2,
        { type: 'child', phase: 'started', child: attempt('grandchild') },
        under('child'),
        { span: 'grandchild-span' }
      ),
      costEvent(3, usageBody(3, [10, 0, 0, 0]), under('child')),
      costEvent(4, usageBody(4, [200, 0, 0, 0]), under('grandchild')),
      costEvent(5, usageBody(5, [1000, 0, 0, 0]), {}, { parentSpan: 'child-span' }),
      costEvent(6, usageBody(6, [300, 0, 0, 0]), under('child'), { parentSpan: 'grandchild-span' })
    ])
    expect(total.tokens.input).toEqual(known(1000))
  })

  it('reports one chat with its children, and no other chat', async () => {
    const spent = (sequence: number, session: string) =>
      costEvent(sequence, usageBody(sequence, [10 ** sequence, 0, 0, 0]), {
        session,
        attempt: `${session}-attempt`
      })
    const origin = {
      kind: 'child',
      parent: { ...parentOfChild, attempt: 'chat-attempt' },
      at: { unknown: 'not_reported' }
    } as const
    const events = [
      spent(1, 'chat'),
      costEvent(9, { type: 'launch', agent: 'pi-bolt', model: LISTED_MODEL, origin }, childPlace),
      spent(2, 'child'),
      spent(3, 'another-chat')
    ]
    expect((await reported(events, CHAT.session)).total.tokens.input).toEqual(known(110))
    expect((await reported(events)).total.tokens.input).toEqual(known(1110))
  })

  it('bills nothing for a recorded answer that was handed back', async () => {
    const report = await reported([
      costEvent(1, usageBody(1, [10, 1, 0, 0])),
      costEvent(2, usageBody(2, [10, 1, 0, 0], { charge: 'replayed' }))
    ])
    expect([report.total.requests, report.replays]).toEqual([1, 1])
  })
})

describe('what is unknown', () => {
  it('has no ratio, sum or price for a history without requests', async () => {
    const { total, cache, requests, repeatedReads } = await reported([])
    expect(total).toEqual({
      requests: 0,
      tokens: { input: none, output: none, cacheRead: none, cacheWrite: none, reasoning: none },
      prices: [],
      unpriced: { requests: 0, tokens: null },
      cacheReadRatio: { unknown: 'no_input' }
    })
    expect(cache).toEqual({ compared: 0, losses: 0, lostTokens: 0, unknown: 0, explanations: [] })
    expect([requests, repeatedReads.avoidable.reads]).toEqual([[], 0])
  })

  it('has no ratio for requests that all report zero input', async () => {
    const { total } = await reported([costEvent(1, usageBody(1, [0, 4, 0, 0]))])
    expect(total.tokens.input).toEqual(known(0))
    expect(total.cacheReadRatio).toEqual({ unknown: 'no_input' })
  })

  it('counts a request without usage, keeps it out of the ratio, and doesn’t price it', async () => {
    const report = await reported([
      costEvent(1, usageBody(1, [10, 5, 30, 0])),
      costEvent(2, usageBody(2, [0, 0, 0, 0], { tokens: NO_USAGE }))
    ])
    expect(report.total.tokens.input).toEqual({ tokens: 40, unknownRequests: 1 })
    expect(report.total.cacheReadRatio).toBe(0.75)
    expect(report.total.unpriced).toEqual({ requests: 1, tokens: null })
    expect(report.requests[0]).toMatchObject({
      price: { unknown: 'usage_not_reported' },
      inputGrowth: { unknown: 'usage_not_reported' },
      cache: { state: 'unknown', reason: 'usage_not_reported' }
    })
  })

  it('takes a running total that never ended as the least it was, without a price', async () => {
    const running = costEvent(2, usageBody(2, [1000, 1, 0, 0]), {}, IN_PROGRESS)
    const { total, requests } = await reported([
      costEvent(1, usageBody(1, [10, 5, 0, 990])),
      running,
      costEvent(3, usageBody(3, [10, 5, 990, 0]))
    ])
    expect(total.tokens).toMatchObject({
      input: { tokens: 3000, unknownRequests: 1 },
      output: { tokens: 11, unknownRequests: 1 }
    })
    expect(total.unpriced).toEqual({ requests: 1, tokens: 1001 })
    expect(total.cacheReadRatio).toBe(990 / 2000)
    expect(requests).toMatchObject([
      { isFinished: true, cache: { state: 'kept', held: 990 } },
      {
        isFinished: false,
        price: { unknown: 'request_in_progress' },
        inputGrowth: { unknown: 'request_in_progress' },
        cache: { state: 'unknown', reason: 'request_in_progress' }
      },
      { isFinished: true }
    ])
  })

  it('doesn’t call the input zero when only the cache reads are missing', async () => {
    const { tokens, ...usage } = usageBody(1, [500, 50, 0, 0])
    const { total } = await reported([
      costEvent(1, { ...usage, tokens: { ...tokens, cacheRead: { unknown: 'not_reported' } } })
    ])
    expect(total.tokens.input).toEqual(known(500))
    expect(total.cacheReadRatio).toEqual({ unknown: 'usage_not_reported' })
  })

  it.each([
    [
      'the agent’s own estimate, by its version',
      { currency: 'EUR', micros: '42', quality: 'estimated' } as const,
      {
        currency: 'EUR',
        micros: 42,
        basis: { kind: 'estimate', table: { name: 'pi-bolt', version: '1.7.2' } }
      }
    ],
    [
      'no price for a charge that covers only part',
      { currency: 'USD', micros: '42', quality: 'partial' } as const,
      { unknown: 'partial_charge' }
    ]
  ])('takes %s where Quirky has no list price', async (_name, cost, price) => {
    const model = { provider: 'standin', id: 'other' }
    const { requests } = await reported([
      costEvent(1, usageBody(1, [10, 5, 0, 0], { model, cost }))
    ])
    expect(requests[0]?.price).toEqual(price)
  })
})

describe('a cache read that was lost', () => {
  const before = { said: ['one'] }
  const now = { said: ['one', 'two', 'three'] }
  const first = costEvent(1, usageBody(1, [20, 5, 0, 900]), {}, requestContext(before))

  it.each([
    [
      'the time in the system prompt',
      { system: ['system-2', 'system-undated'] },
      'system_time',
      []
    ],
    ['the system prompt', { system: ['system-2', 'undated-2'] }, 'system', []],
    ['the order of the tools', { tools: ['tools-2', 'tool-set'] }, 'tool_order', []],
    ['the tools', { tools: ['tools-2', 'tool-set-2'] }, 'tools', []],
    ['the pins', { pins: 'pins' }, 'pins', []],
    [
      'the first part a provider reads, before the others',
      { system: ['system-2', 'undated-2'], tools: ['tools-2', 'tool-set'], pins: 'pins' },
      'tool_order',
      ['system', 'pins']
    ],
    ['a compaction', { compaction: 'summary', said: ['kept'] }, 'compaction', ['conversation']],
    ['an earlier message', { said: ['one again', 'two'] }, 'conversation', []],
    ['nothing, which leaves it unknown', {}, { unknown: 'same_start' }, []]
  ] satisfies [string, Partial<Prompt>, unknown, string[]][])(
    'coincides with a change of %s',
    async (_name, change, explanation, alsoChanged) => {
      const { requests, cache } = await reported([
        first,
        costEvent(
          2,
          usageBody(2, [1000, 5, 0, 0]),
          { turn: 'turn-2' },
          requestContext({ ...now, ...change }, before)
        )
      ])
      expect(requests[0]?.cache).toMatchObject({
        state: 'lost',
        held: 900,
        lost: 900,
        explanation,
        alsoChanged,
        elapsedMs: 1000
      })
      expect(cache).toMatchObject({ compared: 1, losses: 1, lostTokens: 900, unknown: 0 })
      expect(cache.explanations).toEqual([
        { change: typeof explanation === 'string' ? explanation : null, losses: 1, lostTokens: 900 }
      ])
    }
  )

  it('is no loss when the provider read it all, and keeps the estimate apart from the count', async () => {
    const { requests } = await reported([
      first,
      costEvent(2, usageBody(2, [40, 5, 900, 60]), {}, requestContext(now, before))
    ])
    expect(requests[0]?.cache).toEqual({ state: 'kept', held: 900 })
    // 4000 + 2000 characters of tools and instructions and 100 of the conversation, by four.
    expect(requests[0]?.sameStartTokens).toBe(1525)
  })

  it('names the model first, and stays unknown when nobody recorded the prompt', async () => {
    const model = { provider: 'anthropic', id: 'claude-haiku-4-5' }
    const { requests } = await reported([
      costEvent(1, usageBody(1, [20, 5, 0, 900])),
      costEvent(2, usageBody(2, [20, 5, 0, 900])),
      costEvent(3, usageBody(3, [20, 5, 0, 900], { model }))
    ])
    expect(requests.map(({ cache }) => cache)).toMatchObject([
      { state: 'lost', explanation: 'model' },
      { state: 'lost', explanation: { unknown: 'context_not_recorded' } },
      { state: 'first' }
    ])
    expect(requests[0]?.sameStartTokens).toEqual({ unknown: 'context_not_recorded' })
  })

  it('is measured from the last request that reported, past one that failed', async () => {
    const failed = { said: ['one', 'two'] }
    const { requests } = await reported([
      first,
      costEvent(
        2,
        usageBody(2, [0, 0, 0, 0], { tokens: NO_USAGE }),
        {},
        {
          ...requestContext({ ...failed, tools: ['tools-2', 'tool-set-2'] }, before)
        }
      ),
      costEvent(
        3,
        usageBody(3, [1000, 5, 100, 0], { retryOf: 'request-2' }),
        {},
        {
          ...requestContext({ ...now, tools: ['tools', 'tool-set'] }, failed)
        }
      )
    ])
    expect(requests[0]).toMatchObject({
      retry: true,
      cache: { state: 'lost', held: 900, lost: 800, explanation: { unknown: 'same_start' } }
    })
  })

  it('estimates the same start from the request before when nobody reports usage', async () => {
    const prompts = [1, 3, 5, 7].map((count) => ({
      said: Array.from({ length: count }, (_, at) => `message-${at}`)
    }))
    const { requests } = await reported(
      prompts.map((prompt, at) =>
        costEvent(
          at + 1,
          usageBody(at + 1, [0, 0, 0, 0], { tokens: NO_USAGE }),
          {},
          requestContext(prompt, prompts[at - 1])
        )
      )
    )
    // 6000 characters of tools and instructions and 100 for each message before, by four.
    expect(requests.map(({ sameStartTokens }) => sameStartTokens)).toEqual([1625, 1575, 1525, null])
  })

  it('says what ran since the request before, and where input grew most', async () => {
    const tool = (sequence: number, name: string) =>
      costEvent(sequence, {
        type: 'tool',
        phase: 'ended',
        call: `call-${sequence}`,
        name,
        outcome: 'success',
        durationMs: 1
      })
    const { largestIncreases, recentLosses } = await reported([
      costEvent(1, usageBody(1, [100, 5, 0, 0])),
      tool(2, 'read'),
      tool(3, 'read'),
      tool(4, 'fp:private'),
      costEvent(5, usageBody(5, [5000, 5, 0, 0])),
      costEvent(6, usageBody(6, [5010, 5, 0, 0])),
      costEvent(7, usageBody(7, [90, 5, 0, 0]))
    ])
    expect(largestIncreases.map(({ inputGrowth }) => inputGrowth)).toEqual([4900, 10])
    expect(largestIncreases[0]?.after).toEqual([
      { kind: 'tool', name: 'read', count: 2 },
      { kind: 'tool', name: null, count: 1 }
    ])
    expect(recentLosses).toEqual([])
  })
})
