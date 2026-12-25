import { z } from 'zod'
import { sha256 } from '../content-digest'
import { matchedSpan, observedStep, type MatchedSpan } from '../observed-flow/match-contract'
import { LOOP_STEPS } from './interrupted-loop'
import { LOOP_START, LOOP_WORKSPACE } from './interrupted-loop-workspace'
import { observedWorkspace } from './observed-workspace'
import { exportOf, recordedBy } from './recorded-spans'

const answered = z.looseObject({ steps: z.array(observedStep), spans: z.array(matchedSpan) })
type Answered = z.infer<typeof answered>

const STEPS_DIGEST = sha256(LOOP_STEPS)

/** A workspace with an index of the commit its runs recorded. */
export async function matchedWorkspace(options: Parameters<typeof observedWorkspace>[0] = {}) {
  const workspace = observedWorkspace({ files: LOOP_WORKSPACE, ...options })
  const { approve, call, refresh } = workspace
  const index = {
    // A folder has no commit, so only its files as they are can be the build of a run.
    generationId: await refresh(options.kind === 'folder' ? {} : { tree: 'head' })
  }
  /** Whatever the tool says, also when it refuses. */
  const ask = (approvalId: string, input: Record<string, unknown> = {}) =>
    call('match_observations', {
      approvalId,
      index,
      start: LOOP_START,
      files: [{ text: LOOP_STEPS }],
      ...input
    })
  return {
    ...workspace,
    index,
    ask,
    match: async (approvalId: string, input?: Record<string, unknown>): Promise<Answered> =>
      answered.parse(await ask(approvalId, input)),
    async imported(text: string, input?: Record<string, unknown>) {
      const approvalId = await approve(input)
      await call('import_observations', { approvalId, export: { text } })
      return approvalId
    },
    /** One program that says which manifest its step names come from. */
    recorded: (spans: readonly unknown[], attributes: Record<string, unknown> = {}) =>
      exportOf(recordedBy(spans, { 'quirky.steps.digest': STEPS_DIGEST, ...attributes }))
  }
}

const numberOf = ({ spans }: Answered, id: string): MatchedSpan['sequence'] | undefined =>
  spans.find((span) => span.id === id)?.sequence

/** Each step as the function it leads to, with the sequences of its spans or why it has none. */
export const stepRows = (answer: Answered) =>
  answer.steps.map(({ direction, from, to, observation: { status, reason, spans } }) => [
    (direction === 'upstream' ? from : to)?.symbol,
    status,
    reason ?? spans.map((id) => numberOf(answer, id))
  ])

/** Each span by its sequence, with the sequences of the spans that started before it for sure. */
export const orderRows = (answer: Answered) =>
  answer.spans.map(({ sequence, startedAfter }) => [
    sequence,
    startedAfter.map(({ span, basis }) => [numberOf(answer, span), basis])
  ])
