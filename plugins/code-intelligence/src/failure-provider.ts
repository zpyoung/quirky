import { failureInput, type FailureInput, type FailureResult } from './failure/failure-contract'
import { readFailure } from './failure/failure-queries'
import { grantedIndex, projectOf, questionOf, type OpenIndex } from './flow-provider'
import type { IndexContext } from './refresh/index-context'

export async function answerFailure(
  context: IndexContext,
  open: OpenIndex,
  input: FailureInput
): Promise<FailureResult> {
  const { projectKey, index } = questionOf(context, open)
  return readFailure(projectKey, input, index)
}

export async function provideFailure(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<FailureResult> {
  projectOf(context)
  const input = failureInput.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  return answerFailure(context, await grantedIndex(context, open), input.data)
}
