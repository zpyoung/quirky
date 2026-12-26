import {
  assessProgress,
  type ProgressInput,
  type RefereeProvider,
  type RefereeRecord
} from '@quirky/plugin-sdk/referee'
import { REFEREE_SCENARIOS } from '@quirky/plugin-sdk/referee-fixtures'
import { afterEach, describe, expect, it } from 'vitest'
import { syncScopeEvents } from '../../plugins/pipelines/src/worker-scope-events'
import { stageAdviceSummary } from '../../plugins/pipelines/src/engine/stage-referee'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL
} from '../../src/main/fork-loops/loop-driver.test-support'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate
} from './helpers/one-off-pipeline-run'

afterEach(() => {
  closeHarnessDatabases()
  closeOneOffPipelineRuns()
})

type Scenario = (typeof REFEREE_SCENARIOS)[number]
type Stage = Parameters<OneOffPipelineRun['start']>[0]

const adaptive = { policy: 'adaptive' } as const
const stuck: Scenario['attempts'] = Array.from({ length: 3 }, () => ({
  output: 'FAIL parser.test.ts: expected 2 got 3',
  changed: false
}))

/** Fails each attempt in turn and lets the run start whatever comes next. */
async function failStage(
  attempts: Scenario['attempts'],
  stage: Stage,
  provider?: RefereeProvider
): Promise<OneOffPipelineRun> {
  const run = new OneOffPipelineRun(provider)
  await run.start({ gate: { ...shellGate, attempts: 9 }, ...stage })
  for (const { output, changed } of attempts) {
    run.commit += changed ? 1 : 0
    run.output = output
    await run.handOver(run.starts.length - 1)
    await run.tick()
  }
  return run
}

const records = (run: OneOffPipelineRun): RefereeRecord[] => run.stage.referee ?? []

function askTheOwner(input: ProgressInput) {
  return {
    costUsd: 0.01,
    recommendation: {
      version: 1,
      basis: {
        subject: input.subject,
        objective: input.objective,
        attempt: input.attempts.at(-1)?.attempt ?? null
      },
      action: 'escalate',
      reason: 'looks_done',
      evidence: [],
      confidence: 1,
      checkpoint: null,
      wake: null,
      issuedAt: input.at,
      expiresAt: input.at + 60_000
    }
  } as const
}

/** The advice without what each engine calls its attempts. */
function explained({ recommendation }: RefereeRecord, attempts: string[]) {
  return (
    recommendation && {
      action: recommendation.action,
      reason: recommendation.reason,
      confidence: recommendation.confidence,
      cites: recommendation.evidence.map((name) => attempts.indexOf(name))
    }
  )
}

async function adviceInLoop({ attempts }: Scenario) {
  let tree = 'start'
  const loop = createHarness({
    tree: () => tree,
    checks: attempts.map(({ output }) => ({ ...FAIL, stdoutTail: output })),
    config: {
      done: {},
      caps: { maxIterations: attempts.length + 1 },
      referee: { version: 1, mode: 'advise' },
      adaptive: {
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
    }
  })
  loop.steps.push(
    ...[...attempts, { changed: false }].map(({ changed }, index) => () => {
      tree = changed ? `after-${index}` : tree
      return { kind: 'settled' as const, settledAt: loop.state.clock }
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a diff that could not be taken is null in the interface; the mock's type is narrower.
  loop.tools.diffTrees.mockResolvedValue(null as never)
  await loop.run()
  const record = loop.deps.referee?.records.list('loop-1')[attempts.length - 1]?.record
  return (
    record &&
    explained(
      record,
      attempts.map((_, index) => `${index + 1}.0`)
    )
  )
}

describe('progress referee', () => {
  it.each(REFEREE_SCENARIOS)(
    'explains $name the same way in a loop and in a pipeline',
    async (scenario) => {
      const names = scenario.attempts.map((_, index) => String(index + 1))
      const run = await failStage(scenario.attempts, { referee: { mode: 'advise' } })
      const [record] = records(run).slice(-1)
      const inPipeline = record && explained(record, names)
      expect(inPipeline).toEqual(scenario.expected)
      expect(await adviceInLoop(scenario)).toEqual(inPipeline)
      expect(run.starts).toHaveLength(1)
      expect(run.pendingDecision).toBeUndefined()
    }
  )
})

describe('pipeline referee', () => {
  it('leaves the stage as it was without the setting, and with advice that is only recorded', async () => {
    const plain = await failStage(stuck, { handoff: adaptive })
    const advised = await failStage(stuck, { handoff: adaptive, referee: { mode: 'advise' } })
    expect(plain.stage).not.toHaveProperty('referee')
    expect(plain.run.definition.stages[0]).not.toHaveProperty('referee')
    const choices = (run: OneOffPipelineRun) =>
      run.attempts.map(({ policy }) => [policy.effective, policy.reason])
    expect(choices(advised)).toEqual(choices(plain))
    expect(advised.stage).toMatchObject({
      attempts: 3,
      status: plain.stage.status,
      relaunches: plain.stage.relaunches
    })
    expect(records(advised).map(({ veto }) => veto?.reason)).toEqual([
      'low_confidence',
      'low_confidence',
      'advisory_only'
    ])
    expect(stageAdviceSummary(advised.run, 'build')).toMatchObject([
      { attempt: '1', outcome: 'none' },
      { attempt: '2', outcome: 'none' },
      { attempt: '3', action: 'reset', evidence: ['1', '2', '3'], outcome: null }
    ])
  })

  it.each(['act', 'experiment'] as const)(
    'resets once through the handoff in %s mode, on the attempts that are left',
    async (mode) => {
      const run = await failStage(stuck, { handoff: adaptive, referee: { mode } })
      const advised = run.attempts.filter(({ policy }) => policy.reason === 'recommended')
      expect(advised).toHaveLength(1)
      expect(advised[0]).toMatchObject({
        policy: { effective: 'evidence-only' },
        handoff: { allowance: { attempts: { limit: 9, spent: 3 } } }
      })
      run.loseSession()
      await run.tick()
      expect(run.attempts.at(-1)?.policy.reason).toBe('attempt_unfinished')
    }
  )

  it('asks the owner once a reset has not helped, except in an experiment', async () => {
    const attempts = [...stuck, ...stuck.slice(1)]
    const run = await failStage(attempts, { handoff: adaptive, referee: { mode: 'act' } })
    expect(records(run).at(-1)).toMatchObject({
      recommendation: { action: 'escalate', reason: 'no_gain_after_reset' },
      veto: null
    })
    expect(run.pendingDecision?.kind).toBe('progress-stalled')
    const started = run.starts.length
    await run.answer('go-on')
    expect(run.starts).toHaveLength(started + 1)
    expect(run.stage).toMatchObject({ attempts: 5, extraAttempts: 0 })

    const paired = await failStage(attempts, { handoff: adaptive, referee: { mode: 'experiment' } })
    expect(records(paired).at(-1)?.veto).toEqual({
      reason: 'not_in_experiment',
      subject: 'escalate'
    })
    expect(paired.pendingDecision).toBeUndefined()
  })

  it.each([{ handoff: { policy: 'continue' } }, {}] as const)(
    'starts one agent that is told what the owner wrote with "Let it go on", with %o',
    async (stage) => {
      const run = await failStage(
        stuck.slice(0, 1),
        { ...stage, referee: { mode: 'act' } },
        async ({ input }) => askTheOwner(input)
      )
      expect(run.pendingDecision?.kind).toBe('progress-stalled')
      await run.answer('go-on', 'Try the lexer first')
      await run.tick()
      expect(run.starts).toHaveLength(2)
      expect(run.starts[1]?.prompt).toContain('Try the lexer first')
    }
  )

  it('reports a reset as unsupported on a stage without an adaptive handoff', async () => {
    const run = await failStage(stuck, { referee: { mode: 'act' } })
    expect(records(run).at(-1)).toMatchObject({
      veto: { reason: 'unsupported_action', subject: 'reset' },
      effective: null
    })
    expect(run.starts).toHaveLength(1)
  })

  it('keeps the attempt cap in charge', async () => {
    const run = await failStage(stuck, {
      handoff: adaptive,
      gate: { ...shellGate, attempts: 3 },
      referee: { mode: 'act' }
    })
    expect(run.pendingDecision?.kind).toBe('attempts-exhausted')
    expect(records(run).at(-1)).toMatchObject({ veto: { reason: 'hard_cap' }, effective: null })
  })

  it('compares review findings by name, so a different wording is not a change', async () => {
    const run = new OneOffPipelineRun()
    await run.start({
      handoff: adaptive,
      gate: { kind: 'reviewer' },
      referee: { mode: 'advise' }
    })
    for (const [summary, ...findingKeys] of [
      ['Two things are wrong.', 'empty-input', 'trailing-comma'],
      ['One is fixed.', 'empty-input'],
      ['Empty input still fails.', 'empty-input']
    ]) {
      await run.engine.recordReviewerVerdict(projectKey, {
        runId: run.runId,
        stageId: 'build',
        bySessionId: 'tool:cli',
        status: 'fail',
        summary: summary ?? '',
        findingKeys
      })
      await run.handOver(run.starts.length - 1)
      if (run.pendingDecision) {
        await run.answer('keep-trying')
      }
    }
    expect(records(run).map(({ outcome }) => outcome?.progress ?? null)).toEqual([
      'gain',
      'none',
      null
    ])
    expect(JSON.stringify(records(run))).not.toMatch(/wrong|fixed|empty-input/)
  })

  it('does nothing about advice that comes back after the run was stopped, and never passes a stage', async () => {
    let calls = 0
    const provider: RefereeProvider = async ({ input }) => {
      calls += 1
      await run.engine.stopRun(projectKey, run.runId)
      return askTheOwner(input)
    }
    const run = new OneOffPipelineRun(provider)
    await run.start({
      handoff: adaptive,
      gate: { ...shellGate, attempts: 9 },
      referee: { mode: 'act' }
    })
    run.output = 'one failure'
    expect((await run.handOver(0)).outcome).toBe('failed')
    await run.tick()
    expect(calls).toBe(1)
    expect(run.run.status).toBe('stopped')
    expect(records(run)).toMatchObject([
      { veto: { reason: 'stop_requested' }, effective: null, cost: { usd: 0.01 } }
    ])
    expect(run.pendingDecision).toBeUndefined()
    expect(run.starts).toHaveLength(1)
    expect(run.stage.passedBy).toBeNull()
  })

  it('does not disturb a check that started while advice was on its way', async () => {
    let startChecking = (): void => undefined
    let finishCheck = (): void => undefined
    const checking = new Promise<void>((resolve) => {
      startChecking = resolve
    })
    const advised = new Promise<void>((resolve) => {
      finishCheck = resolve
    })
    let second: ReturnType<OneOffPipelineRun['handOver']> | null = null
    const provider: RefereeProvider = async () => {
      if (!second) {
        run.beforeCheck = () => {
          startChecking()
          return advised
        }
        second = run.handOver(0)
        await checking
      }
      return { recommendation: null, costUsd: 0 }
    }
    const run = new OneOffPipelineRun(provider)
    await run.start({ gate: { ...shellGate, attempts: 9 }, referee: { mode: 'act' } })
    run.output = 'one failure'
    await run.handOver(0)
    finishCheck()
    expect(await second).toMatchObject({ outcome: 'failed' })
    expect(run.stage).toMatchObject({ attempts: 2, status: 'open' })
    expect(records(run)).toHaveLength(2)
  })

  it('goes on by its own limits when the card about a stall is refused', async () => {
    const run = await failStage([...stuck, ...stuck.slice(2)], {
      handoff: adaptive,
      referee: { mode: 'act' }
    })
    run.scope.requestDecision = async (_, { operationId }) => ({
      status: 'refused',
      operationId,
      code: 'scope_inactive',
      reason: 'The scope is closed.'
    })
    expect((await run.handOver(run.starts.length - 1)).outcome).toBe('failed')
    expect(run.pendingDecision).toBeUndefined()
    expect(run.stage.status).toBe('open')
    expect(records(run).at(-1)).toMatchObject({
      recommendation: { action: 'escalate' },
      veto: { reason: 'resource_unavailable' },
      effective: null
    })
  })

  it('asks again about a stall when the first request got no reply', async () => {
    const run = await failStage([...stuck, ...stuck.slice(2)], {
      handoff: adaptive,
      referee: { mode: 'act' }
    })
    const { requestDecision } = run.scope
    run.scope.requestDecision = async () => {
      throw new Error('unreachable')
    }
    expect((await run.handOver(run.starts.length - 1)).outcome).toBe('failed')
    const escalated = { veto: null, effective: { action: 'escalate' } }
    expect(records(run).at(-1)).toMatchObject(escalated)

    run.scope.requestDecision = requestDecision
    const { attempts } = run.stage
    expect((await run.handOver(run.starts.length - 1)).outcome).toBe('needs-approval')
    expect(run.pendingDecision?.kind).toBe('progress-stalled')
    expect(run.stage.attempts).toBe(attempts)
    expect(records(run).at(-1)).toMatchObject(escalated)
  })

  it('does not say it asked the owner when the repeated request is refused', async () => {
    const run = await failStage([...stuck, ...stuck.slice(2)], {
      handoff: adaptive,
      referee: { mode: 'act' }
    })
    run.scope.requestDecision = async () => {
      throw new Error('unreachable')
    }
    await run.handOver(run.starts.length - 1)
    run.scope.requestDecision = async (_, { operationId }) => ({
      status: 'refused',
      operationId,
      code: 'scope_inactive',
      reason: 'The scope is closed.'
    })
    await run.tick()
    expect(run.stage).toMatchObject({ status: 'open', filing: null })
    expect(records(run).at(-1)).toMatchObject({
      veto: { reason: 'resource_unavailable' },
      effective: null
    })
  })

  it.each(['first', 'repeated'] as const)(
    'still says it asked when the owner answers before the %s request is refused',
    async (request) => {
      const run = await failStage([...stuck, ...stuck.slice(2)], {
        handoff: adaptive,
        referee: { mode: 'act' }
      })
      const { scopeId } = run.run
      const { requestDecision } = run.scope
      let lost = request === 'first'
      run.scope.requestDecision = async (project, asked) => {
        const filed = await requestDecision(project, asked)
        if (!lost) {
          lost = true
          throw new Error('unreachable')
        }
        const decisionId = filed.status === 'filed' ? filed.decisionId : ''
        const answer = { optionId: 'keep-trying', text: null, settledBy: 'owner' } as const
        run.workstreams.settleDecision({ scopeId, decisionId, ...answer })
        await syncScopeEvents(projectKey, run, Date.now() + 60_000)
        const { operationId } = asked
        return {
          status: 'refused',
          operationId,
          code: 'epoch_mismatch',
          reason: 'The epoch moved.'
        }
      }
      await run.handOver(run.starts.length - 1)
      if (request === 'repeated') {
        await run.tick()
      }
      expect(run.stage.decisions.at(-1)?.optionId).toBe('keep-trying')
      expect(records(run).at(-1)).toMatchObject({ veto: null, effective: { action: 'escalate' } })
    }
  )
})

/** The loop inputs a provider saw, for the same settled attempts `adviceInLoop` drives. */
async function captureLoopInputs(attempts: Scenario['attempts']) {
  let tree = 'start'
  const inputs: ProgressInput[] = []
  const loop = createHarness({
    paid: true,
    tree: () => tree,
    checks: attempts.map(({ output }) => ({ ...FAIL, stdoutTail: output })),
    config: {
      done: {},
      caps: { maxIterations: attempts.length + 1 },
      referee: { version: 1, mode: 'advise' },
      adaptive: {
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
    }
  })
  loop.steps.push(
    ...[...attempts, { changed: false }].map(({ changed }, index) => () => {
      tree = changed ? `after-${index}` : tree
      return { kind: 'settled' as const, settledAt: loop.state.clock }
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a diff that could not be taken is null in the interface; the mock's type is narrower.
  loop.tools.diffTrees.mockResolvedValue(null as never)
  if (loop.deps.referee) {
    loop.deps.referee.provider = async ({ input }) => {
      inputs.push(input)
      return { recommendation: assessProgress(input), costUsd: 0 }
    }
  }
  await loop.run()
  return inputs
}

describe('matcher signals carried to the referee', () => {
  it('carries a verified identical-failure signal from a pipeline stage', async () => {
    const inputs: ProgressInput[] = []
    await failStage(stuck, { referee: { mode: 'advise' } }, async ({ input }) => {
      inputs.push(input)
      return { recommendation: assessProgress(input), costUsd: 0 }
    })
    expect(inputs.at(-1)?.signals).toEqual([
      expect.objectContaining({
        pattern: 'identical-failure-retry',
        status: 'open',
        attempts: ['1', '2', '3'],
        count: 3
      })
    ])
    expect(inputs.at(-1)?.signals?.[0]?.subject).toBe(inputs.at(-1)?.subject)
    expect(inputs.at(-1)?.signals?.[0]?.objective).toBe(inputs.at(-1)?.objective)
  })

  it('carries the same verified signal from a loop', async () => {
    const inputs = await captureLoopInputs(stuck)
    expect(inputs.at(-1)?.signals).toEqual([
      expect.objectContaining({
        pattern: 'identical-failure-retry',
        status: 'open',
        attempts: ['1.0', '2.0', '3.0'],
        count: 3
      })
    ])
    expect(inputs.at(-1)?.signals?.[0]?.subject).toBe(inputs.at(-1)?.subject)
    expect(inputs.at(-1)?.signals?.[0]?.objective).toBe(inputs.at(-1)?.objective)
  })

  it('carries no identical-failure signal while failures keep changing', async () => {
    const inputs: ProgressInput[] = []
    await failStage(
      [
        { output: '4 failed: lexer, parser', changed: true },
        { output: '3 failed: parser, cli', changed: true },
        { output: '5 failed: cli, types', changed: true }
      ],
      { referee: { mode: 'advise' } },
      async ({ input }) => {
        inputs.push(input)
        return { recommendation: assessProgress(input), costUsd: 0 }
      }
    )
    expect((inputs.at(-1)?.signals ?? []).map(({ pattern }) => pattern)).not.toContain(
      'identical-failure-retry'
    )
  })
})
