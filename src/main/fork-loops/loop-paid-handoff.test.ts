import { afterEach, describe, expect, it } from 'vitest'
import { HANDOFF_SCENARIO } from '../../packages/plugin-sdk/handoff-fixtures'
import type { ProgressInput } from '../../packages/plugin-sdk/referee'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { approachHistory } from './loop-approach-history'
import { adaptiveLoop, budgetOf, scriptTurns } from './loop-budget.test-support'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'
import { ATTEMPT_CLAIMS_REQUEST } from './loop-paid-iteration'

afterEach(closeHarnessDatabases)

/** A loop with a budget whose checks never pass and whose files never change. */
function payingLoop(config: Partial<LoopConfig>): Harness {
  return createHarness({
    paid: true,
    checks: Array(8).fill(FAIL),
    tree: () => 'same',
    config: adaptiveLoop(config)
  })
}

const clean = { version: 1, policy: 'clean' } as const

async function resume(h: Harness): Promise<void> {
  h.store.updateLoop('loop-1', { state: 'running', pauseReason: null, pauseDetail: null })
  h.driver.resume()
  await h.driver.whenIdle()
}

describe('a handoff in a loop with a budget', () => {
  it('spends one allowance across its sessions and asks each what it tried', async () => {
    const h = payingLoop({ handoff: clean, caps: { maxIterations: 2, maxCostUsd: 5 } })
    scriptTurns(h, [{ costUsd: 1 }, { costUsd: 0.5 }])
    await h.run()

    expect(h.prompts.map(({ handle }) => handle)).toEqual(['term-0', 'term-1'])
    for (const { prompt } of h.prompts) {
      expect(prompt.split(ATTEMPT_CLAIMS_REQUEST)).toHaveLength(2)
    }
    expect(budgetOf(h)).toMatchObject({
      costMicros: { spent: 1_500_000, held: 0 },
      iterations: { used: 2 },
      resets: { used: 0 }
    })
  })

  it('gives the budget back when a handoff is held, and pays once it can go on', async () => {
    const [required] = HANDOFF_SCENARIO.resources
    const h = payingLoop({
      handoff: { ...clean, resources: required ? [required.ref] : [] },
      caps: { maxIterations: 1, maxCostUsd: 5 }
    })
    scriptTurns(h, [{ costUsd: 1 }])
    const unspent = budgetOf(h).costMicros
    await h.run()

    expect(h.prompts).toEqual([])
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'handoff' })
    expect(budgetOf(h)).toMatchObject({
      costMicros: unspent,
      iterations: { used: 0 },
      concurrency: { used: 0 }
    })
    expect(h.attempts.report(h.row()).attempts).toMatchObject([
      { disposition: 'interrupted', cost: { micros: 0 } }
    ])

    h.deps.handoffs.readResource = async () => required?.found ?? null
    await resume(h)
    expect(h.prompts).toHaveLength(1)
    expect(budgetOf(h)).toMatchObject({ costMicros: { spent: 1_000_000 }, iterations: { used: 1 } })
  })

  it('keeps the new session and the steering notes when the budget refuses the prompt', async () => {
    const caps = { maxIterations: 2, maxActiveMinutes: 30 }
    const h = payingLoop({ handoff: clean, caps, budget: { required: ['time'] } })
    const { waitForTerminal } = h.runtime
    h.runtime.waitForTerminal = async (handle) => {
      if (handle === 'term-1') {
        h.runtime.waitForTerminal = waitForTerminal
        h.store.addSteerNote('loop-1', 'steer once')
        h.ledger.chargeSharedTime('loop-1', 60 * 60_000)
      }
      return waitForTerminal(handle)
    }
    await h.run()
    expect(h.prompts).toHaveLength(1)
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-time' })

    h.store.updateLoop('loop-1', {
      config: { ...h.row().config, caps: { ...caps, maxActiveMinutes: 120 } }
    })
    await resume(h)
    expect(h.state.launches).toBe(1)
    expect(h.prompts).toHaveLength(2)
    expect(h.prompts[1]).toMatchObject({ handle: 'term-1' })
    expect(h.prompts[1]?.prompt).toContain('steer once')
  })
})

describe('an iteration cap lowered while an iteration runs', () => {
  it.each([true, false])('still lets that iteration be tried again (budget: %s)', async (paid) => {
    const config = { handoff: clean, caps: { maxIterations: 9 } }
    const h = createHarness({
      paid,
      checks: Array(4).fill(FAIL),
      tree: () => 'same',
      config: paid ? adaptiveLoop(config) : config
    })
    h.steps.push({ kind: 'settled', settledAt: 1 }, { kind: 'settled', settledAt: 2 }, () => {
      h.store.updateLoop('loop-1', { config: { ...h.row().config, caps: { maxIterations: 1 } } })
      return { kind: 'crashed', exitCode: 1 }
    })
    await h.run()
    expect(h.prompts).toHaveLength(4)
    expect(h.deps.handoffs.records.list('loop-1').at(-1)?.manifest.allowance.attempts).toEqual({
      limit: 3,
      spent: 2
    })
    expect(h.row()).toMatchObject({ pauseReason: 'cap-iterations', iterationsCompleted: 3 })
  })
})

describe('fresh starts that progress advice asks for', () => {
  const advised = (maxResets: number, maxIterations = 4) =>
    payingLoop({
      handoff: { version: 1, policy: 'adaptive' },
      referee: { version: 1, mode: 'act' },
      caps: { maxIterations },
      budget: { maxResets }
    })
  const advice = (h: Harness) => h.deps.referee?.records.list('loop-1') ?? []

  it('counts each one against the limit', async () => {
    const h = advised(1)
    await h.run()
    expect(advice(h).map(({ record }) => record.effective?.action ?? null)).toContain('reset')
    expect(budgetOf(h).resets).toEqual({ used: 1, limit: 1 })
  })

  it('asks for help instead when the limit allows none', async () => {
    const h = advised(0, 8)
    await h.run()
    expect(advice(h).at(-1)?.record).toMatchObject({
      recommendation: { action: 'reset' },
      veto: { reason: 'hard_cap' },
      effective: null
    })
    expect(budgetOf(h).resets).toEqual({ used: 0, limit: 0 })
    expect(h.row()).toMatchObject({
      state: 'paused',
      pauseReason: 'no-progress',
      pauseDetail: expect.stringContaining('no fresh starts are left'),
      iterationsCompleted: 3
    })
  })

  it('asks for help at a second stall when an earlier one used the limit', async () => {
    const improve = { command: 'bench', timeoutSeconds: 60, unit: 'ms', confirmReadings: 1 }
    const readings = [100, 100, 100, 100, 50]
    const h = createHarness({
      paid: true,
      tree: () => `tree-${h.prompts.length}`,
      checks: Array.from({ length: 13 }, (_, index) => ({
        ...PASS,
        stdoutTail: String(readings[index] ?? 50)
      })),
      config: adaptiveLoop({
        adaptive: {
          version: 1,
          evidenceScope: 'loop',
          objective: {
            kind: 'improve',
            metric: improve,
            direction: 'decrease',
            minimumChange: 5
          }
        },
        handoff: { version: 1, policy: 'adaptive' },
        referee: { version: 1, mode: 'act' },
        caps: { maxIterations: 12 },
        budget: { maxResets: 1 }
      })
    })
    await h.run()
    expect(budgetOf(h).resets).toEqual({ used: 1, limit: 1 })
    expect(h.row()).toMatchObject({
      pauseReason: 'no-progress',
      pauseDetail: expect.stringContaining('no fresh starts are left')
    })
    expect(h.row().iterationsCompleted).toBeLessThan(12)
  })
})

describe('the approaches progress advice reads', () => {
  const said = ['Rewrite the parser.', 'rewrite the PARSER', 'Cache the tokens']

  async function approachesRead(mode: 'advise' | 'act'): Promise<ProgressInput['approaches'][]> {
    const h = payingLoop({
      referee: { version: 1, mode },
      caps: { maxIterations: said.length + 1 }
    })
    scriptTurns(
      h,
      said.map((approach) => ({
        ending: {
          kind: 'settled',
          settledAt: h.state.clock,
          lastAssistantMessage: `LOOP_APPROACH: ${approach}\nLOOP_HYPOTHESIS: it is slow`
        }
      }))
    )
    const read: ProgressInput['approaches'][] = []
    if (h.deps.referee) {
      h.deps.referee.provider = async ({ input }) => {
        read.push(input.approaches)
        return { recommendation: null, costUsd: 0 }
      }
    }
    await h.run()
    return read
  }

  it('come from what each attempt said it tried', async () => {
    const read = await approachesRead('advise')
    const [first, second, third] = read[2] ?? []
    expect([first?.attempt, second?.attempt, third?.attempt]).toEqual(['1.0', '2.0', '3.0'])
    expect(second?.approach).toBe(first?.approach)
    expect(third?.approach).not.toBe(first?.approach)
    expect(JSON.stringify(read)).not.toMatch(/parser/i)
  })

  it('are left out when the loop follows the advice', async () => {
    expect(new Set(await approachesRead('act'))).toEqual(new Set([null]))
  })

  const history = (files: (string | null)[], claims: (string | null)[]) => {
    const approaches = approachHistory(
      files.map((approach, index) => ({
        attempt: `${index + 1}.0`,
        input: null,
        changed: null,
        approach,
        progress: 'none',
        failure: null,
        checks: null,
        checkpoint: null
      })),
      claims.map((approach, index) => ({
        n: index + 1,
        attempt: 0,
        claimed: { approach, hypothesis: null }
      }))
    )
    const order = [...new Set(approaches?.map(({ approach }) => approach))]
    return approaches?.map(({ attempt, approach }) => [attempt, order.indexOf(approach)]) ?? null
  }

  it('stay one approach when a worker rewords what changed the same files', () => {
    expect(history(['a', 'a', 'b'], ['Fix it', 'Something new', 'something NEW!'])).toEqual([
      ['1.0', 0],
      ['2.0', 0],
      ['3.0', 0]
    ])
  })

  it('name only attempts with something to compare, and nothing when no worker spoke', () => {
    expect(history(['a', null, null], ['Fix it', null, 'Other'])).toEqual([
      ['1.0', 0],
      ['3.0', 1]
    ])
    expect(history(['a', 'b'], [null, null])).toBeNull()
  })
})
