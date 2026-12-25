import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { parseClaudeResult } from './loop-claude-result'
import { evaluateIteration, type LoopEvaluatorCli, type LoopEvaluatorReply } from './loop-evaluator'

const LineSchema = z.object({ frame: z.looseObject({ type: z.string() }).optional() })

function capturedResult(name: string): Record<string, unknown> {
  const text = readFileSync(join(__dirname, '../claude/__fixtures__', name), 'utf8')
  const frames = text
    .trim()
    .split('\n')
    .map((line) => LineSchema.parse(JSON.parse(line)).frame)
  const result = frames.find((frame) => frame?.type === 'result')
  if (!result) {
    throw new Error(`${name} holds no result frame`)
  }
  return result
}

describe('parseClaudeResult', () => {
  it('reads the reply, cost and model of a captured result', () => {
    const captured = capturedResult('claude-lifecycle-capture-batch-lead.jsonl')
    expect(parseClaudeResult(JSON.stringify(captured))).toMatchObject({
      reply: captured.result,
      usage: { costUsd: captured.total_cost_usd, quality: 'estimated' }
    })
  })

  it.each([
    ['nothing was counted', { total_cost_usd: 0 }],
    ['the cost is missing', {}]
  ])('never reads a call as free when %s', (_name, cost) => {
    const result = { type: 'result', subtype: 'error_during_execution', is_error: true, ...cost }
    expect(parseClaudeResult(JSON.stringify(result))).toEqual({
      reply: null,
      usage: null,
      model: null
    })
  })
})

describe('an evaluator call with a grant', () => {
  const evaluate = async (reply: LoopEvaluatorReply) => {
    const cli: LoopEvaluatorCli = { run: async () => reply }
    const reports: unknown[] = []
    const verdict = await evaluateIteration(
      {
        condition: 'the tests pass',
        agent: 'claude',
        checkOutcome: null,
        outputTail: '',
        grant: { maxCostUsd: 0.25, report: (usage) => reports.push(usage) }
      },
      cli
    )
    return { verdict, reports }
  }

  it('reports what a failed call cost, and unknown when it did not say', async () => {
    const usage = { costUsd: 0.03, quality: 'estimated' as const }
    const failed = await evaluate({ ok: false, error: 'claude timed out', usage })
    expect(failed).toMatchObject({ verdict: { verdict: 'not-met' }, reports: [usage] })
    const silent = await evaluate({ ok: false, error: 'claude timed out' })
    expect(silent.reports).toEqual([{ costUsd: null, quality: 'unavailable' }])
  })
})
