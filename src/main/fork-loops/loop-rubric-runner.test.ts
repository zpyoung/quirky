import { describe, expect, it, vi } from 'vitest'
import type { LoopCallUsage } from './loop-call-meter'
import type { LoopEvaluatorCli } from './loop-evaluator'
import { parseRubricAnswers } from './loop-rubric-prompt'
import type { RubricPicture } from './loop-rubric-picture'
import { askRubricAssessor } from './loop-rubric-runner'
import {
  OTHER_SCREEN,
  readAssessorInput,
  SCREEN,
  scored,
  scriptedAssessor
} from './loop-rubric.test-support'

const pictureOf = (bytes: Buffer): RubricPicture => ({
  mediaType: 'image/png',
  data: bytes.toString('base64')
})

function ask(
  cli: LoopEvaluatorCli,
  signal = new AbortController().signal,
  pictures: RubricPicture[] = [],
  model?: string
) {
  const reported: LoopCallUsage[] = []
  const result = askRubricAssessor({
    cli,
    binary: 'claude',
    buildPrompt: (nonce) => `RESULT-${nonce}: {}`,
    readAnswers: parseRubricAnswers,
    pictures,
    grant: { maxCostUsd: 0.25, report: (usage) => reported.push(usage) },
    signal,
    ...(model === undefined ? {} : { model })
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
    const request = cli.run.mock.calls[0]?.[0]
    expect(request?.input).toMatch(/^RESULT-[0-9a-f]+: \{\}$/)
    expect(request?.jsonResult).toBe(true)
    expect(request).not.toHaveProperty('sendsPictures')
    expect(request?.args).toEqual([
      '-p',
      '--model',
      'haiku',
      '--output-format',
      'json',
      '--permission-mode',
      'dontAsk',
      '--tools',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--max-budget-usd',
      '0.25'
    ])
  })

  it.each([
    ['haiku', 'dontAsk'],
    ['opus', 'plan'],
    ['opusplan', 'plan']
  ])('runs %s on the model it names', async (model, mode) => {
    const cli = scriptedAssessor([{ sources: scored(1) }])
    await ask(cli, undefined, [], model).result

    const { args = [] } = cli.run.mock.calls[0]?.[0] ?? {}
    expect(args.slice(0, 7)).toEqual([
      '-p',
      '--model',
      model,
      '--output-format',
      'json',
      '--permission-mode',
      mode
    ])
  })

  it('sends pictures in order, then its control picture, and still allows no tools', async () => {
    const cli = scriptedAssessor([{ screen: scored(1) }])
    const { result } = ask(cli, undefined, [pictureOf(SCREEN), pictureOf(OTHER_SCREEN)])

    expect(await result).toMatchObject({ answers: { screen: { score: 1 } }, failure: null })
    const { args = [], input = '', sendsPictures } = cli.run.mock.calls[0]?.[0] ?? {}
    const { pictures, prompt } = readAssessorInput(input)
    expect(input.trimEnd()).not.toContain('\n')
    expect(pictures).toHaveLength(3)
    expect(pictures.slice(0, 2)).toEqual([SCREEN, OTHER_SCREEN])
    expect(prompt).toContain('"_control"')
    expect(args.slice(3, 9)).toEqual([
      '--input-format',
      'stream-json',
      '--verbose',
      '--replay-user-messages',
      '--output-format',
      'stream-json'
    ])
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args).toContain('--no-session-persistence')
    expect(sendsPictures).toBe(true)
  })

  it.each([
    ['left one out', { picturesShown: 1 }],
    ["doesn't say what it showed", { picturesShown: undefined }]
  ])('drops an answer about pictures when the CLI %s', async (_name, shown) => {
    const { run } = scriptedAssessor([{ screen: scored(1) }])
    const { result, reported } = ask(
      { run: async (request) => ({ ...(await run(request)), ...shown }) },
      undefined,
      [pictureOf(SCREEN)]
    )

    expect(await result).toMatchObject({ answers: null, failure: 'assessor-missed-pictures' })
    expect(reported).toEqual([{ costUsd: 0.01, quality: 'reported' }])
  })

  it.each([
    ['names other colours', { _control: ['red', 'red', 'red', 'red', 'red'] }],
    ['says nothing about it', { _control: undefined }]
  ])('drops an answer, and keeps its cost, when the assessor %s', async (_name, control) => {
    const cli = scriptedAssessor([{ screen: scored(1), ...control }])
    const { result, reported } = ask(cli, undefined, [pictureOf(SCREEN)])

    expect(await result).toMatchObject({ answers: null, failure: 'assessor-missed-pictures' })
    expect(reported).toEqual([{ costUsd: 0.01, quality: 'reported' }])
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
