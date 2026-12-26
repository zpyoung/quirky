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

  const success = {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'VERDICT: met',
    total_cost_usd: 0.02
  }

  it.each<[string, Record<string, unknown>]>([
    ['stops at its cost limit', { subtype: 'error_max_budget_usd', result: undefined, errors: [] }],
    ['stops at its cost limit but calls it no error', { subtype: 'error_max_budget_usd' }],
    ['names no subtype', { subtype: undefined }],
    ['does not say whether it failed', { is_error: undefined }],
    ['says it failed', { is_error: true }],
    ['gives no reply', { result: undefined }],
    ['gives a reply that is no text', { result: { text: 'VERDICT: met' } }]
  ])('keeps the cost only as a minimum, and no reply, when the result %s', (_name, changes) => {
    expect(parseClaudeResult(JSON.stringify({ ...success, ...changes }))).toEqual({
      reply: null,
      usage: { costUsd: 0.02, quality: 'partial' },
      model: null
    })
  })

  it('trusts neither the reply nor the total of a process that failed', () => {
    expect(parseClaudeResult(JSON.stringify(success), false)).toMatchObject({
      reply: null,
      usage: { costUsd: 0.02, quality: 'partial' }
    })
  })

  it.each([
    ['a cost written as text', JSON.stringify({ ...success, total_cost_usd: '0.02' })],
    ['a negative cost', JSON.stringify({ ...success, total_cost_usd: -1 })]
  ])('has no usage to report for %s', (_name, stdout) => {
    expect(parseClaudeResult(stdout)?.usage).toBeNull()
  })

  it('finds the result after the other frames of a stream, the first of them cut off', () => {
    const frames = [
      '-code","tools":[]}',
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] } }),
      JSON.stringify(success)
    ]
    expect(parseClaudeResult(`${frames.join('\n')}\n`)).toMatchObject({
      reply: 'VERDICT: met',
      usage: { costUsd: 0.02 }
    })
  })

  // as Claude Code 2.1.358 prints them with --replay-user-messages
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }
  const dropped = { type: 'text', text: '[Image could not be processed: Unable to resize image]' }
  const replay = (...content: unknown[]) => ({
    type: 'user',
    isReplay: true,
    message: { role: 'user', content: [...content, { type: 'text', text: 'Judge it.' }] }
  })
  const removed = {
    type: 'assistant',
    message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: an image …' }] }
  }
  it.each<[string, unknown[], number | undefined]>([
    ['every picture', [replay(image, image)], 2],
    ['one that the CLI dropped', [replay(dropped, image)], 1],
    ['one that the API refused later', [replay(image, image), removed], undefined],
    ['nothing about the input', [], undefined],
    ['the input twice', [replay(image), replay(image)], undefined]
  ])('says how many pictures the model saw when the stream shows %s', (_name, frames, shown) => {
    const stdout = [...frames, success].map((frame) => JSON.stringify(frame)).join('\n')
    expect(parseClaudeResult(stdout)).toMatchObject({ reply: 'VERDICT: met' })
    expect(parseClaudeResult(stdout)?.picturesShown).toBe(shown)
  })

  it.each([
    ['prose', 'Error: Exceeded USD budget (0.25)'],
    ['two results', `${JSON.stringify(success)}\n${JSON.stringify(success)}`],
    ['a cut-off result', JSON.stringify(success).slice(0, -5)]
  ])('reads nothing from %s', (_name, stdout) => {
    expect(parseClaudeResult(stdout)).toBeNull()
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
