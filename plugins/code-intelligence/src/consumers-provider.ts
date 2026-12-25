import { z } from 'zod'
import { digestSchema } from './content-digest'
import { grantedIndex, projectOf, questionOf, type OpenIndex } from './flow-provider'
import { flowInput, flowResult, stepStatus, type FlowResult } from './flow/flow-contract'
import { readFlow } from './flow/flow-queries'
import type { IndexContext } from './refresh/index-context'

const MAX_CONSUMERS = 60
const ELAPSED_MS = 8000
const count = z.int().nonnegative()

const consumersInput = z.strictObject({
  index: flowInput.shape.index,
  requireCurrent: flowInput.shape.requireCurrent,
  depth: flowInput.shape.depth.default(2),
  /** The behaviors an owner is asked about. */
  starts: z.array(flowInput.shape.start).min(1).max(10)
})

/** IDs and citations only: no names, no source text and no opinion about who owns what. */
export const consumersResult = z.strictObject({
  status: flowResult.shape.status,
  reason: z.string().optional(),
  generation: digestSchema.nullable(),
  consumers: z.array(
    z.strictObject({
      /** The step of `change_impact` for the same start. */
      id: digestSchema,
      /** Position of the start in the request. */
      start: count,
      status: stepStatus,
      test: z.literal(true).optional(),
      citation: z.strictObject({
        path: z.string(),
        range: z.tuple([count, count, count, count]),
        contentDigest: z.string()
      })
    })
  ),
  /** Positions of the starts the index doesn't have. */
  notFound: z.array(count),
  /** False when a limit or the room for consumers cut the list short. */
  complete: z.boolean()
})
export type ConsumersResult = z.infer<typeof consumersResult>

function consumersOf({ steps }: FlowResult, start: number): ConsumersResult['consumers'] {
  const places = new Set<string>()
  return steps.flatMap(({ id, direction, status, from, citations }) => {
    const cited = citations.find(({ role }) => role === 'site') ?? citations[0]
    const place = `${from?.path}#${from?.symbol ?? ''}`
    if (direction !== 'upstream' || !from || !cited || places.has(place)) {
      return []
    }
    places.add(place)
    const { path, range, contentDigest } = cited
    return [
      {
        id,
        start,
        status,
        ...(from.test ? { test: true as const } : {}),
        citation: { path, range, contentDigest }
      }
    ]
  })
}

/** Who depends on some behaviors, as evidence for a question to the owner of a domain. */
export async function provideConsumers(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<ConsumersResult> {
  projectOf(context)
  const input = consumersInput.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  const { index, requireCurrent, depth, starts } = input.data
  const granted = await grantedIndex(context, open)
  const { projectKey, index: source } = questionOf(context, granted)
  const budget = { ...source.budget, elapsedMs: Math.floor(ELAPSED_MS / starts.length) }
  const answers: FlowResult[] = []
  for (const [at, start] of starts.entries()) {
    const query = flowInput.parse({
      index,
      start,
      depth,
      nodes: MAX_CONSUMERS,
      // The first answer already compared the index with the workspace.
      requireCurrent: requireCurrent && at === 0
    })
    const answer = await readFlow('change_impact', projectKey, query, { ...source, budget })
    if (answer.status === 'stale' || answer.status === 'unavailable') {
      const { status, reason, generation } = answer
      return {
        status,
        reason: reason ?? 'unknown',
        generation: generation?.id ?? null,
        consumers: [],
        notFound: [],
        complete: false
      }
    }
    answers.push(answer)
  }
  const all = answers.flatMap(consumersOf)
  const notFound = answers.flatMap(({ steps }, at) =>
    steps.some(({ direction, to }) => direction === 'start' && to !== null) ? [] : [at]
  )
  const complete =
    notFound.length === 0 &&
    all.length <= MAX_CONSUMERS &&
    answers.every(({ status, cursor }) => status !== 'partial' && cursor === null)
  return {
    status: !complete ? 'partial' : all.length === 0 ? 'empty' : 'ok',
    generation: answers[0]?.generation?.id ?? null,
    consumers: all.slice(0, MAX_CONSUMERS),
    notFound,
    complete
  }
}
