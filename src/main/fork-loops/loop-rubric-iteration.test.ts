import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import { createAdaptiveIterationDetails } from './adaptive-iteration-details'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'
import type { LoopEvidenceTools } from './loop-driver'
import type { LoopCaller } from './loop-caller'
import type { LoopEvaluatorCli } from './loop-evaluator'
import { budgetOf } from './loop-budget.test-support'
import { createLoopRubricAssessor } from './loop-rubric-assessor'
import { LoopService } from './loop-service'
import { resume } from './loop-planned-driver.test-support'
import {
  OTHER_SCREEN,
  rubricOf,
  SCREEN,
  scored,
  scriptedAssessor,
  SOURCES
} from './loop-rubric.test-support'

afterEach(closeHarnessDatabases)

const REPORT = 'every section of the brief has a source'
const supported = { sources: scored(1, REPORT, 'checks') }
const unsupported = { sources: scored(0, '', 'checks') }

const judged = (overrides: Partial<LoopRubric> = {}): LoopRubric =>
  rubricOf([{ ...SOURCES, evidence: ['test-report'] }], {
    artifacts: [{ id: 'checks', kind: 'test-report' }],
    ...overrides
  })

const adaptive = (
  evidenceScope: AdaptiveLoopConfig['evidenceScope'],
  rubric = judged()
): AdaptiveLoopConfig => ({
  version: 1,
  evidenceScope,
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'quality',
        label: 'A sourced brief',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'rubric', rubric }
      }
    ]
  },
  constraints: [
    { id: 'lint', probe: { kind: 'command', command: 'check-brief', timeoutSeconds: 60 } }
  ]
})

/** A real driver, store and assessor; only the agent, the command and the model are scripted. */
function start(cli: LoopEvaluatorCli, options: Parameters<typeof createHarness>[0] = {}) {
  let edits = 0
  const h = createHarness({
    tree: () => `tree-${edits}`,
    checks: Array.from({ length: 12 }, () => ({ ...PASS, stdoutTail: REPORT })),
    ...options,
    config: {
      done: {},
      adaptive: adaptive('loop'),
      caps: { maxIterations: 2 },
      ...options.config
    }
  })
  h.observeIteration.mockImplementation(async () => {
    edits += 1
    h.state.clock += 1000
    return { kind: 'settled', settledAt: h.state.clock }
  })
  const tools: LoopEvidenceTools = h.tools
  const assessor = createLoopRubricAssessor({ database: h.database, cli })
  tools.assessRubric = assessor.assess
  return { h, assessor }
}

describe('a loop that a rubric judges', () => {
  it('works on until the rubric passes, told only what is missing', async () => {
    const { h, assessor } = start(scriptedAssessor([unsupported, supported]))
    await h.run()

    expect(h.row().state).toBe('completed')
    expect(h.prompts).toHaveLength(2)
    expect(h.prompts[1]?.prompt).toContain('Not passing yet: A sourced brief')
    expect(h.prompts[1]?.prompt).toContain('Met when: Every claim has a source')
    expect(h.prompts[1]?.prompt).not.toContain('SECRET-RATIONALE')
    expect([...assessor.judgments('loop-1').values()].flat().map(({ outcome }) => outcome)).toEqual(
      ['fail', 'pass']
    )
  })

  it("shows the assessor's words to people but not to the loop's own agent", async () => {
    const { h, assessor } = start(scriptedAssessor([unsupported, supported]))
    await h.run()
    const service = new LoopService({
      store: h.store,
      runtime: h.runtime,
      driverDeps: h.deps,
      notify: () => undefined,
      iterationDetails: createAdaptiveIterationDetails({
        store: h.store,
        judgments: assessor.judgments
      })
    })
    const read = (paneKey: string | null): string =>
      JSON.stringify(
        service.listIterations('loop-1', {}, { kind: 'local-cli', paneKey, terminalHandle: null })
      )

    expect(read(null)).toContain('SECRET-RATIONALE')
    const own = read(h.row().paneKey)
    expect(own).toContain('"status":"fail"')
    expect(own).not.toContain('SECRET-RATIONALE')
  })

  it("limits what a Codex loop's separate Claude judge may spend to the cost cap", async () => {
    const cli = scriptedAssessor([supported])
    const { h } = start(cli, {
      paid: true,
      loop: { agent: 'codex' },
      config: {
        adaptive: { ...adaptive('loop'), assessor: 'claude' },
        caps: { maxIterations: 2, maxCostUsd: 2 }
      }
    })
    await h.run()

    expect(h.row()).toMatchObject({ state: 'completed', pauseReason: null, pauseDetail: null })
    const [request] = cli.run.mock.calls[0] ?? []
    expect(request?.binary).toBe('claude')
    expect(request?.args.slice(-2)).toEqual(['--max-budget-usd', '0.25'])
  })

  it('does not complete on an unknown rubric, even with every command passing', async () => {
    const { h } = start({ run: async () => ({ ok: false, error: 'offline' }) })
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
    expect(h.row().pauseDetail).toContain('quality unavailable (assessor_failed)')
  })

  it('does not complete on a pass claim that quotes nothing real', async () => {
    const invented = { sources: scored(1, 'The auditors confirmed every figure.', 'checks') }
    const { h } = start(scriptedAssessor([invented, invented, invented, invented]))
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
    expect(h.row().pauseDetail).toContain('quality unavailable (quote_not_found)')
  })

  it('does not finish a queue on an unknown rubric', async () => {
    const { h } = start(
      { run: async () => ({ ok: false, error: 'offline' }) },
      {
        queue: ['only item'],
        config: {
          adaptive: adaptive('queue-item'),
          promptSource: { kind: 'queue', repeatQueue: false }
        }
      }
    )
    await h.run()

    expect(h.row().state).toBe('paused')
    expect(h.store.listQueue('loop-1').map(({ state }) => state)).not.toContain('done')
  })

  it('does not complete when the rubric would pass but a command fails', async () => {
    const cli = scriptedAssessor([supported, supported])
    const { h } = start(cli, { checks: Array.from({ length: 12 }, () => FAIL) })
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
    expect(cli.run).not.toHaveBeenCalled()
  })

  it('drops a judgment made for an earlier prompt, and keeps what the commands found', () => {
    const { h } = start(scriptedAssessor([]))
    const { config } = h.row()
    h.store.updateLoop('loop-1', {
      config: { ...config, promptSource: { kind: 'repeat', body: 'Write it in French' } }
    })

    expect(h.row().objective).toEqual({ revision: 2, since: { quality: 2, lint: 1 } })
  })

  it('does not accept a judgment of files that changed while it was made', async () => {
    let moved = 0
    const { run } = scriptedAssessor(Array.from({ length: 4 }, () => supported))
    const { h } = start(
      {
        run: async (request) => {
          moved += 1
          return run(request)
        }
      },
      { tree: () => `moved-${moved}`, config: { caps: { maxIterations: 1 } } }
    )
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
    expect(h.row().pauseDetail).toContain('the workspace changed while it was being checked')
  })
})

describe('a rubric that judging cannot settle', () => {
  const thrice = adaptive('loop', judged({ maxSamples: 3 }))

  it('asks a person when the assessors disagree, then works on before it asks again', async () => {
    const split = [{ sources: scored(null) }, supported, unsupported]
    const cli = scriptedAssessor([...split, ...split, supported])
    const { h } = start(cli, {
      paid: true,
      config: { adaptive: thrice, caps: { maxIterations: 5 } }
    })
    await h.run()

    expect(h.row()).toMatchObject({
      state: 'paused',
      pauseReason: 'measurement-unavailable',
      iterationsCompleted: 1
    })
    expect(h.row().pauseDetail).toContain('assessors_disagree')
    const samples = () =>
      Object.values(h.ledger.read(h.row()).state.operations).filter(
        ({ request }) => request.kind === 'evaluator'
      )
    expect(samples().map(({ state }) => state)).toEqual(Array(3).fill('settled'))
    expect(budgetOf(h).costMicros.spent).toBe(30_000)

    await resume(h)
    expect(h.row()).toMatchObject({
      pauseReason: 'measurement-unavailable',
      iterationsCompleted: 2
    })
    // nothing changed until the second iteration, so nobody was asked about the same work again
    expect(samples()).toHaveLength(6)

    await resume(h)
    expect(h.row()).toMatchObject({ state: 'completed', iterationsCompleted: 3 })
    expect(cli.run).toHaveBeenCalledTimes(7)
  })

  it('asks a person about evidence it cannot read, however often the loop is resumed', async () => {
    const cli = scriptedAssessor([])
    const { h } = start(cli, {
      config: { adaptive: adaptive('loop', rubricOf()), caps: { maxIterations: 9 } }
    })
    await h.run()
    for (const iterationsCompleted of [1, 2, 3, 4]) {
      expect(h.row()).toMatchObject({
        pauseReason: 'measurement-unavailable',
        pauseDetail: expect.stringContaining('evidence_missing:text:unreadable'),
        iterationsCompleted
      })
      await resume(h)
    }
    expect(cli.run).not.toHaveBeenCalled()
  })

  it("lets a person resume it, but not the loop's own agent", async () => {
    const cli = scriptedAssessor([])
    const { h } = start(cli, {
      config: { adaptive: adaptive('loop', rubricOf()), caps: { maxIterations: 9 } }
    })
    await h.run()
    const service = new LoopService({
      store: h.store,
      runtime: h.runtime,
      driverDeps: h.deps,
      notify: () => undefined
    })
    const caller = (paneKey: string | null): LoopCaller => ({
      kind: 'local-cli',
      paneKey,
      terminalHandle: null
    })
    await expect(service.resume('loop-1', {}, caller(h.row().paneKey))).rejects.toMatchObject({
      code: 'loop_limit_refused'
    })
    expect(h.row()).toMatchObject({ state: 'paused', iterationsCompleted: 1 })
    await expect(service.resume('loop-1', {}, caller('tab-9:leaf-9'))).resolves.toMatchObject({
      state: 'running'
    })
    await service.shutdown()
  })

  it('works on while a check still fails', async () => {
    const config = adaptive('loop', rubricOf())
    if (config.objective.kind === 'complete') {
      config.objective.signals.push({
        id: 'tests',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
      })
    }
    const { h } = start(scriptedAssessor([]), {
      checks: Array(12).fill(FAIL),
      config: { adaptive: config }
    })
    await h.run()
    expect(h.row()).toMatchObject({ pauseReason: 'cap-iterations', iterationsCompleted: 2 })
  })
})

describe('a rubric for an interface', () => {
  const levels = [
    { score: 0, observable: 'No chart' },
    { score: 5, observable: 'A chart without a legend' },
    { score: 10, observable: 'A chart with a legend' }
  ]
  const optional = { ...SOURCES, role: 'scored' as const, evidence: ['test-report' as const] }
  const rubric: LoopRubric = {
    rubric: {
      version: 1,
      id: 'dashboard',
      revision: 1,
      criteria: [
        {
          id: 'chart',
          name: 'The chart can be read',
          role: 'mandatory',
          anchors: levels,
          passAt: 10,
          evidence: ['screenshot']
        },
        { ...optional, id: 'figures', name: 'Figures have sources' },
        { ...optional, id: 'summary', name: 'There is a summary' },
        { ...optional, id: 'style', name: 'The style is plain', role: 'preference' }
      ],
      minimumScored: 1
    },
    artifacts: [
      { id: 'screen', kind: 'screenshot', path: 'chart.png' },
      { id: 'checks', kind: 'test-report' }
    ],
    maxSamples: 1,
    pairwise: false
  }
  const judging = (chart: number) => ({
    chart: scored(chart, 'the area under the chart', 'screen'),
    figures: scored(1, REPORT, 'checks'),
    summary: scored(0, '', 'checks'),
    style: scored(0, '', 'checks')
  })
  let root = ''

  afterEach(() => rm(root, { recursive: true, force: true }))

  /** The files each iteration leaves are real; only their maker is scripted. */
  async function startWithScreens(cli: LoopEvaluatorCli, screens: (Buffer | null)[]) {
    root = await mkdtemp(join(tmpdir(), 'quirky-rubric-screens-'))
    const started = start(cli, {
      config: { adaptive: adaptive('loop', rubric), caps: { maxIterations: screens.length } }
    })
    const { h } = started
    const { targets } = h.deps
    const observe = h.observeIteration.getMockImplementation()
    h.deps.targets = async (loop) => {
      const resolved = await targets(loop)
      return { ...resolved, workspace: { ...resolved.workspace, workspacePath: root } }
    }
    h.observeIteration.mockImplementation(async (args) => {
      const screen = screens.shift()
      if (screen) {
        await writeFile(join(root, 'chart.png'), screen)
      }
      return observe ? observe(args) : { kind: 'settled', settledAt: h.state.clock }
    })
    await h.run()
    return started
  }

  it('is met by neither a missing nor a poor screenshot, then by one that shows it', async () => {
    const cli = scriptedAssessor([judging(5), judging(10)])
    const { h, assessor } = await startWithScreens(cli, [null, SCREEN, OTHER_SCREEN])

    expect(h.row()).toMatchObject({ state: 'completed', iterationsCompleted: 3 })
    // the round without a screenshot asked the worker for it, and no model
    expect(cli.run).toHaveBeenCalledTimes(2)
    expect(h.prompts[1]?.prompt).toContain('Missing evidence: screenshot chart.png')
    expect(h.prompts[2]?.prompt).toContain('Met when: A chart with a legend')
    const judgments = [...assessor.judgments('loop-1').values()].flat()
    expect(judgments.map(({ outcome }) => outcome)).toEqual(['unknown', 'fail', 'pass'])
    // one of the two scored criteria is enough, and a preference decides nothing
    expect(judgments[2]?.criteria.map(({ status }) => status)).toEqual([
      'pass',
      'pass',
      'fail',
      'fail'
    ])
  })

  it('waits for a person when the picture is damaged', async () => {
    const cli = scriptedAssessor([judging(10)])
    const { h } = await startWithScreens(cli, [SCREEN.subarray(0, -6), OTHER_SCREEN])

    expect(h.row()).toMatchObject({
      state: 'paused',
      pauseReason: 'measurement-unavailable',
      pauseDetail: expect.stringContaining('evidence_missing:screenshot:unreadable'),
      iterationsCompleted: 1
    })
    expect(h.notifications.at(-1)).toEqual({
      event: 'paused',
      detail: expect.stringMatching(/^A screenshot: Quirky couldn't read this evidence\./)
    })
    expect(cli.run).not.toHaveBeenCalled()
  })
})

it('judges again once the rubric of a running loop changes, and forgets the old pass', async () => {
  const testsToo = (rubric: LoopRubric): AdaptiveLoopConfig => {
    const { objective, ...rest } = adaptive('loop', rubric)
    return objective.kind === 'complete'
      ? {
          ...rest,
          objective: {
            ...objective,
            signals: [
              ...objective.signals,
              {
                id: 'tests',
                required: true,
                runWhen: 'every-iteration',
                probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
              }
            ]
          }
        }
      : { objective, ...rest }
  }
  const cli = scriptedAssessor([supported, unsupported, supported])
  const { h } = start(cli, { tree: () => 'same', config: { caps: { maxIterations: 3 } } })
  const isDone = { tests: false }
  h.tools.runCheck.mockImplementation(async ({ done }) =>
    done.check?.command === 'pnpm test' && !isDone.tests ? FAIL : { ...PASS, stdoutTail: REPORT }
  )
  const { config } = h.row()
  h.store.updateLoop('loop-1', { config: { ...config, adaptive: testsToo(judged()) } })
  h.observeIteration.mockImplementation(async () => {
    h.state.clock += 1000
    if (h.prompts.length === 2) {
      isDone.tests = true
      const { rubric } = judged()
      h.store.updateLoop('loop-1', {
        config: { ...config, adaptive: testsToo(judged({ rubric: { ...rubric, revision: 2 } })) }
      })
    }
    return { kind: 'settled', settledAt: h.state.clock }
  })
  await h.run()

  // the files and the checks were ready, and only the old rubric had passed them
  expect(cli.run).toHaveBeenCalledTimes(2)
  expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
})

it.each([
  ['failed', () => unsupported],
  ['is unknown', () => null]
])('no progress advice completes a loop whose rubric %s', async (_name, reply) => {
  const { h } = start(scriptedAssessor(Array.from({ length: 12 }, reply)), {
    paid: true,
    config: { referee: { version: 1, mode: 'act' }, caps: { maxIterations: 3 } }
  })
  if (h.deps.referee) {
    h.deps.referee.provider = async ({ input }) => ({
      costUsd: 0.01,
      recommendation: {
        version: 1,
        basis: {
          subject: input.subject,
          objective: input.objective,
          attempt: input.attempts.at(-1)?.attempt ?? null
        },
        action: 'terminate',
        reason: 'goal_met',
        evidence: [],
        confidence: 1,
        checkpoint: null,
        wake: null,
        issuedAt: input.at,
        expiresAt: input.at + 1000
      }
    })
  }
  await h.run()
  expect(h.deps.referee?.records.list('loop-1')[0]?.record).toMatchObject({
    recommendation: { action: 'terminate' },
    effective: null
  })
  expect(h.row().state).toBe('paused')
  expect(
    h.store
      .listObservations('loop-1')
      .filter(({ signalId, value }) => signalId === 'quality' && value.kind === 'pass')
  ).toEqual([])
})
