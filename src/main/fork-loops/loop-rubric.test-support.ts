import { inflateSync } from 'node:zlib'
import { vi } from 'vitest'
import { z } from 'zod'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import type { RubricCriterion } from '../../shared/fork-loops/rubric-assessment'
import type { LoopCallUsage } from './loop-call-meter'
import type { LoopEvaluatorReply, LoopEvaluatorRequest } from './loop-evaluator'

export const BRIEF = 'Usage rose 12% in May, according to the finance report [1].'

export const SOURCES: RubricCriterion = {
  id: 'sources',
  name: 'Every claim names a source',
  role: 'mandatory',
  anchors: [
    { score: 0, observable: 'A claim has no source' },
    { score: 1, observable: 'Every claim has a source' }
  ],
  passAt: 1,
  evidence: ['text']
}

export function rubricOf(
  criteria: RubricCriterion[] = [SOURCES],
  overrides: Partial<LoopRubric> = {}
): LoopRubric {
  return {
    rubric: { version: 1, id: 'brief', revision: 1, criteria, minimumScored: 0 },
    artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
    maxSamples: 1,
    pairwise: false,
    ...overrides
  }
}

export function scored(score: number | null, quote = BRIEF, artifactId = 'brief') {
  return { score, evidence: [{ artifactId, quote }], rationale: 'SECRET-RATIONALE' }
}

/** Two real PNG pictures of one pixel each. */
export const SCREEN = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)
export const OTHER_SCREEN = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const PictureMessageSchema = z.object({
  type: z.literal('user'),
  message: z.object({
    role: z.literal('user'),
    content: z.array(
      z.union([
        z.object({
          type: z.literal('image'),
          source: z.object({ type: z.literal('base64'), media_type: z.string(), data: z.string() })
        }),
        z.object({ type: z.literal('text'), text: z.string() })
      ])
    )
  }),
  parent_tool_use_id: z.null()
})

/** What a judge is sent: the prompt, and each picture's bytes in order. */
export function readAssessorInput(input: string): { prompt: string; pictures: Buffer[] } {
  if (!input.startsWith('{')) {
    return { prompt: input, pictures: [] }
  }
  const { content } = PictureMessageSchema.parse(JSON.parse(input)).message
  const last = content.at(-1)
  if (last?.type !== 'text') {
    throw new Error('The prompt must come last')
  }
  return {
    prompt: last.text,
    pictures: content.slice(0, -1).map((block) => {
      if (block.type !== 'image') {
        throw new Error('Only pictures may come before the prompt')
      }
      return Buffer.from(block.source.data, 'base64')
    })
  }
}

/** Names the squares of a control picture from its pixels, as a judge that sees it would. */
export function squaresShown(png: Buffer): string[] {
  const width = png.readUInt32BE(16)
  const data = png.indexOf('IDAT')
  const rows = inflateSync(png.subarray(data + 4, data + 4 + png.readUInt32BE(data - 4)))
  const side = png.readUInt32BE(20)
  return Array.from({ length: width / side }, (_, square) => {
    const at = 1 + (square * side + side / 2) * 3
    const [red, green, blue] = [...rows.subarray(at, at + 3)].map((value) => value > 128)
    return red
      ? green
        ? blue
          ? 'white'
          : 'yellow'
        : 'red'
      : green
        ? 'green'
        : blue
          ? 'blue'
          : 'black'
  })
}

/**
 * Answers in turn, on the result line each prompt asks for. A null reply is an outage. It also names
 * the control picture's colours, unless the reply says something else about it.
 */
export function scriptedAssessor(replies: (Record<string, unknown> | null)[]) {
  const usage: LoopCallUsage = { costUsd: 0.01, quality: 'reported' }
  const prompts: string[] = []
  return {
    prompts,
    run: vi.fn(async ({ input }: LoopEvaluatorRequest): Promise<LoopEvaluatorReply> => {
      const { prompt, pictures } = readAssessorInput(input)
      prompts.push(prompt)
      const reply = replies.shift()
      const nonce = /RESULT-([0-9a-f]+):/.exec(prompt)?.[1]
      const control = pictures.at(-1)
      const answers = { ...(control ? { _control: squaresShown(control) } : {}), ...reply }
      return reply
        ? {
            ok: true,
            stdout: `RESULT-${nonce}: ${JSON.stringify(answers)}`,
            usage,
            model: 'judge-1',
            ...(control ? { picturesShown: pictures.length } : {})
          }
        : { ok: false, error: 'exited with code 1' }
    })
  }
}
