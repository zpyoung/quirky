import { afterEach, describe, expect, it } from 'vitest'
import type { RefereeProvider, RefereeRecommendation } from '../../packages/plugin-sdk/referee'
import { REFEREE_SCENARIOS } from '../../packages/plugin-sdk/referee-fixtures'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopRefereeConfig } from '../../shared/fork-loops/loop-referee'
import type { CheckOutcome, LoopConfig } from '../../shared/fork-loops/loop-types'
import type { NewLoopAgentChange } from './loop-agent-change-store'
import { replaceAgent, RESET } from './loop-agent-change.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { loopBudgetTotals } from './loop-budget-state'
import {
  createCheckpointHarness,
  createWorkspace,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { closeHarnessDatabases, createHarness, FAIL } from './loop-driver.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const testsPass: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'tests',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
      }
    ]
  }
}

type Attempt = { output: string; changed: boolean }

/** One iteration per attempt, then `extra` more like the last, through the real driver and store. */
function createRefereedLoop(
  attempts: readonly Attempt[],
  referee: Omit<LoopRefereeConfig, 'version'> | null,
  {
    extra = 1,
    provider,
    paid = false,
    ...config
  }: Partial<LoopConfig> & {
    extra?: number
    provider?: RefereeProvider
    paid?: boolean
  } = {}
) {
  const last = attempts.at(-1) ?? { output: '', changed: false }
  const all = [...attempts, ...Array.from({ length: extra }, () => last)]
  let tree = 'tree-start'
  const harness = createHarness({
    paid,
    tree: () => tree,
    checks: all.map(({ output }): CheckOutcome => ({ ...FAIL, stdoutTail: output })),
    config: {
      done: {},
      adaptive: testsPass,
      caps: { maxIterations: all.length },
      ...config,
      ...(referee ? { referee: { version: 1, ...referee } } : {})
    }
  })
  harness.steps.push(
    ...all.map(({ changed }, index) => () => {
      tree = changed ? `tree-${index}` : tree
      return { kind: 'settled' as const, settledAt: harness.state.clock }
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a diff that could not be taken is null in the interface; the mock's type is narrower.
  harness.tools.diffTrees.mockResolvedValue(null as never)
  if (provider && harness.deps.referee) {
    harness.deps.referee.provider = provider
  }
  const advice = () => harness.deps.referee?.records.list('loop-1') ?? []
  return {
    ...harness,
    advice,
    records: () => advice().map(({ record }) => record),
    manifests: () => harness.deps.handoffs.records.list('loop-1').map(({ manifest }) => manifest)
  }
}

const stuck = Array.from({ length: 3 }, () => ({ output: 'expected 2 got 3', changed: false }))
const NEW_APPROACH: NewLoopAgentChange = {
  step: 'new-approach',
  toMember: 'main',
  scope: 'loop',
  claim: null,
  trigger: RESET.trigger,
  skipped: [],
  objectiveRevision: 1,
  configRevision: 1,
  restoreEpoch: 0,
  afterN: 3
}
const adaptiveHandoff = { version: 1, policy: 'adaptive' } as const

function answering(patch: Partial<RefereeRecommendation>): RefereeProvider {
  return async ({ input }) => ({
    costUsd: 0.01,
    recommendation: {
      version: 1,
      basis: {
        subject: input.subject,
        objective: input.objective,
        attempt: input.attempts.at(-1)?.attempt ?? null
      },
      action: 'continue',
      reason: 'example',
      evidence: [],
      confidence: 1,
      checkpoint: null,
      wake: null,
      issuedAt: input.at,
      expiresAt: input.at + 1000,
      ...patch
    }
  })
}

describe('loop referee', () => {
  it.each(REFEREE_SCENARIOS)(
    'records advice on $name and changes nothing',
    async ({ attempts, expected }) => {
      const plain = createRefereedLoop(attempts, null)
      await plain.run()
      const advised = createRefereedLoop(attempts, { mode: 'advise' })
      await advised.run()
      const record = advised.records()[attempts.length - 1]
      expect(record).toMatchObject({
        source: 'rules',
        recommendation: {
          action: expected.action,
          reason: expected.reason,
          confidence: expected.confidence,
          evidence: expect.arrayContaining(expected.cites.map((index) => `${index + 1}.0`))
        },
        effective: null,
        cost: { ms: 0, usd: 0 },
        outcome: { attempt: `${attempts.length + 1}.0` }
      })
      expect(advised.prompts).toEqual(plain.prompts)
      expect(advised.row()).toMatchObject({
        state: 'paused',
        pauseReason: 'cap-iterations',
        iterationsCompleted: plain.row().iterationsCompleted
      })
      expect(plain.advice()).toEqual([])
    }
  )

  it('resets once through the handoff, on the allowance that is left', async () => {
    const loop = createRefereedLoop(stuck, { mode: 'act' }, { handoff: adaptiveHandoff })
    await loop.run()
    expect(loop.records().map(({ effective }) => effective?.action ?? null)).toEqual([
      null,
      null,
      'reset'
    ])
    expect(loop.manifests().map(({ policy }) => policy.reason)).toEqual([
      'first_attempt',
      'no_progress',
      'no_progress',
      'recommended'
    ])
    expect(loop.manifests().at(-1)).toMatchObject({
      policy: { requested: 'adaptive', effective: 'evidence-only' },
      allowance: { attempts: { limit: 4, spent: 3 } }
    })
  })

  it.each([
    { what: 'one was started for the same work already', step: 'reset', afterN: 3, resets: 0 },
    { what: 'one was started an iteration ago', step: 'reset', afterN: 2, resets: 1 },
    { what: 'only a new approach was asked for', step: 'new-approach', afterN: 3, resets: 1 }
  ] as const)('gives $resets new sessions when $what', async ({ step, afterN, resets }) => {
    const provider: RefereeProvider = async (request) => {
      if (request.input.attempts.length !== 3) {
        return answering({})(request)
      }
      if (step === 'reset') {
        await replaceAgent(loop, RESET, afterN)
      } else {
        loop.deps.agents?.record('loop-1', { ...NEW_APPROACH, afterN }, 'done')
      }
      return answering({ action: 'reset' })(request)
    }
    const loop = createRefereedLoop(
      stuck,
      { mode: 'act' },
      { handoff: adaptiveHandoff, agents: TWO_AGENTS, provider, paid: true }
    )
    await loop.run()
    expect(loop.records()[2]).toMatchObject(
      resets === 0
        ? { veto: { reason: 'unsupported_action' }, effective: null }
        : { effective: { action: 'reset' } }
    )
    expect(loopBudgetTotals(loop.ledger.read(loop.row()).state).resets.used).toBe(resets)
  })

  it('starts the next queue item clean, whatever was advised about the one before', async () => {
    const loop = createRefereedLoop(
      stuck,
      { mode: 'act' },
      {
        handoff: adaptiveHandoff,
        promptSource: { kind: 'queue', repeatQueue: false },
        provider: answering({ action: 'continue' })
      }
    )
    for (const body of ['one', 'two']) {
      loop.store.applyQueueOp('loop-1', { op: 'add', body })
    }
    await loop.run()
    expect(loop.records()[0]).toMatchObject({ effective: { action: 'continue' } })
    expect(loop.manifests().map(({ policy }) => policy.reason)).toEqual([
      'first_attempt',
      'next_item'
    ])
  })

  it('says a reset is unsupported when the loop leaves sessions to another policy', async () => {
    const loop = createRefereedLoop(stuck, { mode: 'act' })
    await loop.run()
    expect(loop.records().at(-1)).toMatchObject({
      recommendation: { action: 'reset' },
      veto: { reason: 'unsupported_action', subject: 'reset' },
      effective: null
    })
    expect(loop.row().pauseReason).toBe('cap-iterations')
  })

  it('asks for help once a reset has not helped, and goes on when told to', async () => {
    const loop = createRefereedLoop(stuck, { mode: 'act' }, { handoff: adaptiveHandoff, extra: 4 })
    await loop.run()
    expect(loop.row()).toMatchObject({
      state: 'paused',
      pauseReason: 'no-progress',
      iterationsCompleted: 5
    })
    expect(loop.row().pauseDetail).toContain('no gain after reset')
    expect(loop.records().filter(({ effective }) => effective?.action === 'reset')).toHaveLength(1)
    loop.store.updateLoop('loop-1', { state: 'running' })
    loop.driver.resume()
    await loop.driver.whenIdle()
    expect(loop.row()).toMatchObject({ state: 'paused', iterationsCompleted: 6 })
  })

  it('leaves the stall rule of the loop in charge', async () => {
    const loop = createRefereedLoop(
      stuck,
      { mode: 'act' },
      { handoff: adaptiveHandoff, noProgress: true, extra: 4 }
    )
    await loop.run()
    expect(loop.row()).toMatchObject({ pauseReason: 'no-progress', iterationsCompleted: 4 })
    expect(loop.row().pauseDetail).not.toContain('progress advice')
  })

  it('lets a stop that comes in while advice is on its way win', async () => {
    const provider: RefereeProvider = async (request) => {
      loop.driver.requestStop('now')
      return answering({ action: 'reset' })(request)
    }
    const loop = createRefereedLoop(stuck, { mode: 'act' }, { handoff: adaptiveHandoff, provider })
    await loop.run()
    expect(loop.row()).toMatchObject({ state: 'stopped', iterationsCompleted: 1 })
    expect(loop.records()).toMatchObject([
      { veto: { reason: 'decision_overtaken' }, effective: null, cost: { usd: 0.01 } }
    ])
    expect(loop.prompts).toHaveLength(1)
  })

  it.each([
    ['provider_unavailable', () => Promise.reject(new Error('offline'))],
    ['expired_recommendation', answering({ issuedAt: 0, expiresAt: 1 })],
    ['unsupported_action', answering({ action: 'terminate' })]
  ] satisfies [string, RefereeProvider][])(
    'falls back to its own limits on %s, and is never completed by advice',
    async (reason, provider) => {
      const loop = createRefereedLoop(stuck, { mode: 'act' }, { provider })
      await loop.run()
      expect(loop.records().map(({ veto }) => veto?.reason)).toEqual([reason, reason, reason])
      expect(loop.row()).toMatchObject({
        state: 'paused',
        pauseReason: 'cap-iterations',
        iterationsCompleted: 4
      })
    }
  )

  it('waits as advised, then goes on', async () => {
    const asked: number[] = []
    const provider: RefereeProvider = (request) => {
      asked.push(request.input.at)
      const at = request.input.at + 90_000
      return answering(asked.length === 1 ? { action: 'wait', wake: { on: 'review', at } } : {})(
        request
      )
    }
    const loop = createRefereedLoop(stuck, { mode: 'act' }, { provider })
    await loop.run()
    expect((asked[1] ?? 0) - (asked[0] ?? 0)).toBeGreaterThanOrEqual(90_000)
    expect(loop.advice().map(({ n }) => n)).toEqual([1, 2, 3])
    expect(loop.row().iterationsCompleted).toBe(4)
  })

  it('tells a usage limit from a stall', async () => {
    const loop = createRefereedLoop(stuck, { mode: 'advise' }, { resumeAtLimitReset: true })
    const resetsAt = loop.state.clock + 600_000
    loop.tools.readUsageLimit.mockImplementation(() =>
      loop.state.clock < resetsAt ? { provider: 'claude', resetsAt } : null
    )
    await loop.run()
    expect(loop.records()[0]).toMatchObject({
      recommendation: { action: 'wait', reason: 'external_wait', wake: { on: 'usage-limit' } }
    })
    expect(loop.row().iterationsCompleted).toBe(4)
  })

  it('goes back through the checkpoint restore, only where the loop may do so itself', async () => {
    const run = async (recovery: 'ask' | 'automatic') => {
      const workspace = createWorkspace('git', { 'score.txt': '100', 'app.ts': '0' })
      const writes = ['50', '80', '90', '95'].map((score, index) => () => {
        workspace.write('score.txt', score)
        workspace.write('app.ts', String(index))
      })
      const loop = createCheckpointHarness({
        workspace,
        policy: { explorationIterations: 5, recovery },
        work: writes,
        config: { caps: { maxIterations: 5 }, referee: { version: 1, mode: 'act' } }
      })
      await loop.run()
      return {
        score: workspace.read('score.txt'),
        restores: loop.recording.store.listRestores('loop-1'),
        vetoes: loop.deps.referee?.records
          .list('loop-1')
          .filter(({ record }) => record.recommendation?.action === 'backtrack')
          .map(({ record }) => record.veto?.reason ?? null)
      }
    }
    expect(await run('automatic')).toMatchObject({
      score: '50',
      restores: [{ state: 'applied', trigger: 'automatic' }],
      vetoes: [null]
    })
    expect(await run('ask')).toMatchObject({
      score: '95',
      restores: [],
      vetoes: expect.arrayContaining(['unsupported_action'])
    })
  })
})
