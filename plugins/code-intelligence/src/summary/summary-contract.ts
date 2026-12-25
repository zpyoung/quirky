import { z } from 'zod'
import { behaviorInput, type BehaviorInput } from '../behavior/behavior-contract'
import { digestSchema } from '../content-digest'
import { flowInput, flowResult, type FlowInput } from '../flow/flow-contract'
import type { FlowOperation } from '../flow/flow-queries'

const count = z.int().nonnegative()
const flowQuestion = flowInput.omit({ cursor: true })

/** One question for a tool, with the input that tool takes. Quotes and pages stay with the tool. */
const question = z.discriminatedUnion('ask', [
  flowQuestion.extend({ ask: z.literal('trace_flow') }),
  flowQuestion.extend({ ask: z.literal('change_impact') }),
  behaviorInput.omit({ cursor: true, quotes: true }).extend({ ask: z.literal('compare_behavior') })
])

export const summaryInput = z
  .strictObject({
    question,
    /** UTF-8 bytes of `text`. */
    maxBytes: z.int().min(1024).max(8000).default(3000),
    /** Names this request, so that `cancel` can stop it. */
    requestId: z.string().min(1).max(128).optional(),
    cancel: z.literal(true).optional()
  })
  .refine(({ requestId, cancel }) => !cancel || requestId !== undefined)

export const summaryResult = z.strictObject({
  /** The tool that has the rest of the answer. */
  ask: z.enum(['trace_flow', 'change_impact', 'compare_behavior']),
  status: flowResult.shape.status,
  reason: z.string().optional(),
  /** The indexes that were read, a baseline first. */
  generations: z.array(digestSchema).max(2),
  /** Lines for a prompt, in the order of the full answer. */
  text: z.string(),
  /** Where each line comes from. `id` is the step or the change of the full answer. */
  citations: z.array(
    z.strictObject({
      id: digestSchema,
      side: z.enum(['before', 'after']).optional(),
      path: z.string(),
      range: z.tuple([count, count, count, count]),
      contentDigest: z.string()
    })
  ),
  shown: count,
  total: count,
  limits: z.array(z.string()),
  /** Goes on after the last line, in the tool `ask` names with the same input. */
  cursor: z.string().nullable()
})

export type SummaryInput = z.output<typeof summaryInput>
export type SummaryQuestion = SummaryInput['question']
export type SummaryResult = z.infer<typeof summaryResult>
export type SummaryCitation = SummaryResult['citations'][number]

/** The input exactly as the tool reads it, since a cursor holds only for an equal one. */
export type ToolQuery =
  | { ask: FlowOperation; query: FlowInput }
  | { ask: 'compare_behavior'; query: BehaviorInput }

export function toolQuery(asked: SummaryQuestion): ToolQuery {
  const { ask, ...input } = asked
  return ask === 'compare_behavior'
    ? { ask, query: behaviorInput.parse(input) }
    : { ask, query: flowInput.parse(input) }
}
