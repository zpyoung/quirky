import { afterEach, describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import { createAdaptiveIterationDetails } from './adaptive-iteration-details'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'
import type { LoopEvidenceTools } from './loop-driver'
import type { LoopEvaluatorCli } from './loop-evaluator'
import { createLoopRubricAssessor } from './loop-rubric-assessor'
import { LoopService } from './loop-service'
import { rubricOf, scored, scriptedAssessor, SOURCES } from './loop-rubric.test-support'

afterEach(closeHarnessDatabases)

const REPORT = 'every section of the brief has a source'
const supported = { sources: scored(1, REPORT, 'checks') }
const unsupported = { sources: scored(0, '', 'checks') }

const adaptive = (evidenceScope: AdaptiveLoopConfig['evidenceScope']): AdaptiveLoopConfig => ({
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
        probe: {
          kind: 'rubric',
          rubric: rubricOf([{ ...SOURCES, evidence: ['test-report'] }], {
            artifacts: [{ id: 'checks', kind: 'test-report' }]
          })
        }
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

  it('does not complete on an unknown rubric, even with every command passing', async () => {
    const { h } = start({ run: async () => ({ ok: false, error: 'offline' }) })
    await h.run()

    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-iterations' })
    expect(h.row().pauseDetail).toContain('quality unavailable (assessor_failed)')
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
