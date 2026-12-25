import { grantedIndex, projectOf, type OpenIndex } from './flow-provider'
import { answerObservations } from './observation-tools'
import type { IndexContext } from './refresh/index-context'

/** Only reads. A window or a paired device imports, stops and erases through the project tools. */
export async function provideObservations(
  operation: 'observation_status' | 'read_observations',
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<object> {
  const projectKey = projectOf(context)
  const index = await grantedIndex(context, open)
  const answer = await answerObservations(operation, context, projectKey, index, raw)
  if (!answer) {
    throw new Error('invalid_argument')
  }
  return answer
}
