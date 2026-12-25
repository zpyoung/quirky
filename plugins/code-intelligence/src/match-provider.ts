import { grantedIndex, projectOf, questionOf, type OpenIndex } from './flow-provider'
import { matchInput, type MatchInput, type MatchResult } from './observed-flow/match-contract'
import { matchObservations } from './observed-flow/match-queries'
import type { IndexContext } from './refresh/index-context'

export async function answerMatch(
  context: IndexContext,
  open: OpenIndex,
  input: MatchInput
): Promise<MatchResult> {
  const { projectKey, index } = questionOf(context, open)
  return matchObservations(projectKey, input, {
    ...index,
    context,
    observations: open.observations
  })
}

export async function provideMatch(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<MatchResult> {
  projectOf(context)
  const input = matchInput.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  return answerMatch(context, await grantedIndex(context, open), input.data)
}
