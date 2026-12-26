import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  makeAdaptiveLoop
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import { createLoopAttempt } from '../../shared/fork-loops/loop-attempt'
import type { LoopAttemptReport } from '../../shared/fork-loops/loop-attempt-report'
import type { LoopBudgetReport } from '../../shared/fork-loops/loop-budget-report'
import {
  LOOPS_ATTEMPTS_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { HandlerContext } from '../dispatch'
import { LOOP_BUDGET_HANDLERS } from './budget-commands'
import { readBudgetOptions } from './budget-options'

const callMock = vi.fn()

const BUDGET: LoopBudgetReport = {
  version: 1,
  summary: {
    costMicros: {
      spent: 1_250_000,
      held: null,
      limit: 5_000_000,
      remaining: null,
      remainingIsUpperBound: true
    },
    activeMs: {
      spent: 600_000,
      held: 0,
      limit: 3_600_000,
      remaining: 3_000_000,
      remainingIsUpperBound: false
    },
    externalWaitMs: 0,
    iterations: { used: 2, limit: 10 },
    resets: { used: 0, limit: null },
    concurrency: { used: 0, limit: 1 },
    quality: 'partial',
    counts: { reported: 0, estimated: 1, partial: 0, unavailable: 1 },
    assumedMicros: 0,
    enforcement: [{ limit: 'cost', when: 'between-turns' }],
    unmeasured: [{ operationId: 'loop:loop-1:i2:a0:worker:r0', kind: 'worker', n: 2, attempt: 0 }]
  },
  operations: [
    {
      operationId: 'loop:loop-1:i2:a0:worker:r0',
      kind: 'worker',
      state: 'uncertain',
      n: 2,
      attempt: 0,
      costMicros: null,
      quality: 'unavailable',
      activeMs: null,
      heldMicros: null,
      explanation: null,
      at: 0
    }
  ],
  omittedOperations: 0,
  events: [
    { at: 0, kind: 'granted', detail: 'raised the cost limit from $1.00 to $5.00', by: 'desktop' },
    { at: 1, kind: 'refused', detail: 'refused the next attempt: cap-cost', by: 'host' },
    { at: 2, kind: 'refused', detail: 'refused a race of 3 workers: iterations-limit', by: 'host' }
  ]
}

const ATTEMPTS: LoopAttemptReport = {
  version: 1,
  omitted: 4,
  findings: [],
  attempts: [
    createLoopAttempt({
      loopId: 'loop-1',
      n: 5,
      attempt: 1,
      scope: { objectiveRevision: '1', queueItemId: null, measureDefinition: null },
      input: { identity: null, parentCheckpoint: null, restored: false, steered: false },
      claimed: { approach: 'clear the cache', hypothesis: null },
      verified: {
        observations: [
          {
            id: 'check-1',
            source: 'check',
            outcome: 'failed',
            reliability: 'stable',
            summary: null
          },
          {
            id: 'rubric',
            source: 'evaluator',
            outcome: 'unknown',
            reliability: 'noisy',
            summary: 'person_needed:assessors_disagree'
          }
        ],
        measurement: null,
        delta: null,
        failureSignature: null,
        treeAfter: null,
        changedPaths: null,
        inScope: null
      },
      activity: 'work',
      time: { startedAt: 0, endedAt: 1, activeMs: 0, activeMsUnknown: true, externalWaitMs: 0 },
      cost: { micros: null, quality: 'unavailable', operationIds: [] },
      disposition: 'unchanged',
      actionTaken: 'started another attempt',
      evidence: [{ kind: 'check', ref: 'observation:7' }]
    })
  ]
}

function respond(result: unknown, loop?: LoopSnapshot): void {
  callMock.mockImplementation(async (method: string) => ({
    id: 'rpc-1',
    ok: true,
    result:
      method === 'status.get'
        ? { capabilities: [LOOPS_BUDGET_RUNTIME_CAPABILITY, LOOPS_ATTEMPTS_RUNTIME_CAPABILITY] }
        : method === 'loops:get'
          ? loop
          : result
  }))
}

async function run(command: string, flags: [string, string][], json = false): Promise<string> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  const context: HandlerContext = {
    flags: new Map([['loop-id', 'loop-1'], ...flags]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd: '/repo',
    json
  }
  await LOOP_BUDGET_HANDLERS[command]?.(context)
  return String(log.mock.calls.at(-1)?.[0])
}

beforeEach(() => {
  callMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('quirky loop budget', () => {
  it('shows what is spent, held and left, and never an unknown cost as zero', async () => {
    respond(BUDGET)
    const text = await run('loop budget', [])
    expect(text).toContain('Cost: at least $1.25 of $5.00  held: unknown  remaining: unknown')
    expect(text).toContain('Active time: 10m of 60m  remaining: 50m')
    expect(text).toContain('  Resets: 0  Running now')
    expect(text).toContain('worker  uncertain  cost unknown  time unknown')
    expect(text).toContain('raised the cost limit from $1.00 to $5.00  (desktop)')
    expect(text).toContain('refused  the next attempt · Cost cap reached  (host)')
    expect(text).toContain(
      'a race of 3 workers · The loop has fewer iterations left than the race has workers.'
    )
    expect(text).not.toContain('$0.00')

    expect(
      JSON.parse(await run('loop budget', [], true)).result.operations[0].costMicros
    ).toBeNull()
  })

  it('names the agents the loop pays for, and what it does not count', async () => {
    const operationId = 'loop:loop-1:i2:a0:worker:r0'
    respond({
      ...BUDGET,
      operations: BUDGET.operations.map((operation) => ({ ...operation, kind: 'nested-run' })),
      nestedWork: {
        working: 1,
        unverified: 0,
        agents: { [operationId]: { agent: 'claude', startedAs: 'pipeline-stage' } }
      }
    })
    const text = await run('loop budget', [])
    expect(text).toContain('1 agent this loop started is still working')
    expect(text).toContain("A time limit covers the loop's own turns only.")
    expect(text).toContain('work in another agent  uncertain  cost unknown  pipeline stage: Claude')

    respond({
      ...BUDGET,
      nestedWork: {
        working: 0,
        unverified: 0,
        agents: { [operationId]: { agent: 'claude', startedAs: 'from-a-newer-host' } }
      }
    })
    expect(await run('loop budget', [])).toContain('from a newer host: Claude')

    respond(BUDGET)
    expect(await run('loop budget', [])).not.toContain('this loop')
  })

  it('refuses a host that cannot answer instead of showing nothing', async () => {
    callMock.mockResolvedValue({ id: 'rpc-1', ok: true, result: { capabilities: [] } })
    await expect(run('loop budget', [])).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(callMock.mock.calls.map(([method]) => method)).toEqual(['status.get'])
  })
})

it('shows the evidence of an attempt and what the loop did next', async () => {
  respond(ATTEMPTS, makeAdaptiveLoop(completeObjective, null))
  const text = await run('loop attempts', [['limit', '1']])
  expect(text).toContain('4 older attempts not shown')
  expect(text).toContain('#5.1  unchanged  cost unknown  time unknown')
  expect(text).toContain('Verified: Parser tests failed')
  expect(text).toContain('gave different answers')
  expect(text).not.toContain('person_needed')
  expect(text).toContain('Agent says it tried: clear the cache')
  expect(text).toContain('Evidence: check observation:7')
  expect(text).toContain('Then: started another attempt')
  expect(callMock).toHaveBeenCalledWith('loops:attempts', { loopId: 'loop-1', limit: 1 })
})

it('sends no assumed amount the user did not enter', async () => {
  respond({})
  await expect(run('loop accept-usage', [])).rejects.toThrow()
  await expect(
    run('loop accept-usage', [
      ['operation', 'op-1'],
      ['assume-cost', '-1']
    ])
  ).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(callMock.mock.calls.map(([method]) => method)).not.toContain('loops:acceptUnmeasured')
})

it('leaves a budget alone unless a flag names it', () => {
  expect(readBudgetOptions(new Map(), { maxResets: 1 })).toBeUndefined()
  expect(readBudgetOptions(new Map([['no-budget', true]]), { maxResets: 1 })).toBeNull()
})
