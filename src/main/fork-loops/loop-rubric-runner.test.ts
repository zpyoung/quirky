import { describe, expect, it, vi } from 'vitest'
import type { LoopCallUsage } from './loop-call-meter'
import type { LoopEvaluatorCli } from './loop-evaluator'
import { parseRubricAnswers } from './loop-rubric-prompt'
import { askRubricAssessor } from './loop-rubric-runner'
import { scored, scriptedAssessor } from './loop-rubric.test-support'

function ask(cli: LoopEvaluatorCli, signal = new AbortController().signal) {
  const reported: LoopCallUsage[] = []
  const result = askRubricAssessor({
    cli,
    binary: 'claude',
    buildPrompt: (nonce) => `RESULT-${nonce}: {}`,
    readAnswers: parseRubricAnswers,
    grant: { maxCostUsd: 0.25, report: (usage) => reported.push(usage) },
    signal
  })
  return { result, reported }
}

const UNKNOWN: LoopCallUsage = { costUsd: null, quality: 'unavailable' }

describe('askRubricAssessor', () => {
  it('asks without tools, within the granted spend, and reports what it cost', async () => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    const { result, reported } = ask(cli)

    expect(await result).toMatchObject({
      answers: { sources: { score: 1 } },
      failure: null,
      model: 'judge-1'
    })
    expect(reported).toEqual([{ costUsd: 0.01, quality: 'reported' }])
    const { args, jsonResult } = cli.run.mock.calls[0]?.[0] ?? { args: [] }
    expect(jsonResult).toBe(true)
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args[args.indexOf('--max-budget-usd') + 1]).toBe('0.25')
    expect(args).toContain('--no-session-persistence')
  })

  it.each<[string, LoopEvaluatorCli['run'], string]>([
    ['exits with an error', async () => ({ ok: false, error: 'exit 1' }), 'assessor-failed'],
    [
      'cannot start',
      async () => {
        throw new Error('spawn ENOENT')
      },
      'assessor-failed'
    ],
    ['answers something else', async () => ({ ok: true, stdout: 'ok' }), 'assessor-unparseable']
  ])('reports an unknown cost, never none, when the assessor %s', async (_name, run, failure) => {
    const { result, reported } = ask({ run })

    expect(await result).toMatchObject({ answers: null, failure, usage: UNKNOWN })
    expect(reported).toEqual([UNKNOWN])
  })

  it('starts nothing once the loop was interrupted', async () => {
    const controller = new AbortController()
    controller.abort()
    const run = vi.fn<LoopEvaluatorCli['run']>()
    const { result, reported } = ask({ run }, controller.signal)

    expect(await result).toMatchObject({ answers: null, failure: 'assessor-aborted' })
    expect(run).not.toHaveBeenCalled()
    expect(reported).toEqual([{ costUsd: 0, quality: 'reported' }])
  })

  it('drops an answer that arrives after an interruption', async () => {
    const controller = new AbortController()
    const { run } = scriptedAssessor([{ sources: scored(1) }])
    const { result } = ask(
      {
        run: async (request) => {
          controller.abort()
          return run(request)
        }
      },
      controller.signal
    )
    expect(await result).toMatchObject({ answers: null, failure: 'assessor-aborted' })
  })
})
