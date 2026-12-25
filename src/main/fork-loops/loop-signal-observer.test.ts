import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopCallMeter } from './loop-call-meter'
import type { StoredIteration } from './loop-database'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'
import type { LoopRubricAssessmentArgs, LoopRubricMeasurement } from './loop-rubric-assessor'
import { rubricOf } from './loop-rubric.test-support'
import { observeSignals, type SignalObservationArgs } from './loop-signal-observer'

afterEach(closeHarnessDatabases)

const command = (id: string) => ({
  id,
  probe: { kind: 'command' as const, command: id, timeoutSeconds: 60 }
})
const ADAPTIVE: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'quality',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'rubric', rubric: rubricOf() }
      }
    ]
  },
  constraints: [
    command('lint'),
    command('build'),
    command('audit'),
    {
      id: 'size',
      probe: {
        kind: 'metric',
        command: 'size',
        timeoutSeconds: 60,
        unit: 'kB',
        bounds: { max: 100 }
      }
    }
  ]
}

async function observe(overrides: Partial<SignalObservationArgs>) {
  const { store, row, tools } = createHarness({
    checks: [PASS, FAIL, { ...FAIL, exitCode: 127 }, { ...PASS, stdoutTail: '140' }]
  })
  store.insertIteration('loop-1', { n: 1, attempt: 0, promptSent: '', startedAt: 0 })
  const iteration: StoredIteration | null = store.listIterations('loop-1')[0] ?? null
  return observeSignals({
    loop: row(),
    adaptive: ADAPTIVE,
    signalIds: ['quality', 'lint', 'build', 'audit', 'size'],
    scope: 'loop',
    objectiveRevision: 3,
    iteration,
    lastAssistantMessage: undefined,
    input: 'tree:a',
    targets: {
      executionHostId: 'local',
      check: { type: 'local', cwd: '/work' },
      workspace: {
        kind: 'folder',
        workspacePath: '/work',
        runGit: null,
        fs: {
          readFile: vi.fn(),
          writeFile: vi.fn(),
          createDir: vi.fn(),
          deletePath: vi.fn(),
          stat: vi.fn()
        }
      }
    },
    tools,
    signal: new AbortController().signal,
    now: () => 5,
    isAsLeftBy: async () => true,
    ...overrides
  })
}

describe('observing a rubric', () => {
  it('measures the commands first and hands their results to the rubric', async () => {
    const seen: LoopRubricAssessmentArgs[] = []
    const { tools } = createHarness({
      checks: [PASS, FAIL, { ...FAIL, exitCode: 127 }, { ...PASS, stdoutTail: '140' }]
    })
    const judged: LoopRubricMeasurement = {
      value: { kind: 'fail', detail: 'mandatory_failed:sources' },
      feedback: 'What is missing',
      judgmentId: 'judgment-1'
    }
    const observations = await observe({
      tools: {
        ...tools,
        assessRubric: async (args) => {
          seen.push(args)
          return judged
        }
      }
    })

    expect(observations?.map(({ signalId }) => signalId)).toEqual([
      'lint',
      'build',
      'audit',
      'size',
      'quality'
    ])
    expect(seen[0]?.constraints.map(({ id, status }) => [id, status])).toEqual([
      ['lint', 'passed'],
      ['build', 'failed'],
      ['audit', 'unknown'],
      ['size', 'failed']
    ])
    expect(seen[0]?.checks[1]).toMatchObject({ signalId: 'build', outputTail: 'expected 2 got 3' })
    expect(observations?.at(-1)).toMatchObject({
      value: judged.value,
      reliability: 'judged',
      source: { kind: 'rubric', subject: 'rubric:brief@1' },
      outputTail: 'What is missing'
    })
    expect(observations?.at(-1)?.evidence).toContain('rubric:judgment-1')
  })

  it('reads a host that cannot judge a rubric as unknown', async () => {
    expect((await observe({}))?.at(-1)).toMatchObject({
      signalId: 'quality',
      value: { kind: 'unknown' },
      reliability: 'unavailable'
    })
  })

  it('reads a check the budget refused as unknown and does not run it', async () => {
    const meter: LoopCallMeter = { run: async () => ({ ok: false, refusal: 'limit-reached' }) }
    const { tools } = createHarness({})
    const observations = await observe({ meter, tools, signalIds: ['lint'] })

    expect(observations).toMatchObject([
      { value: { kind: 'unknown', reason: 'budget-refused: limit-reached' } }
    ])
    expect(tools.runCheck).not.toHaveBeenCalled()
  })
})
