import {
  behaviorInput,
  type BehaviorInput,
  type BehaviorResult
} from './behavior/behavior-contract'
import { readBehavior } from './behavior/behavior-queries'
import { grantedIndex, projectOf, questionOf, type OpenIndex } from './flow-provider'
import type { IndexContext } from './refresh/index-context'

export async function answerBehavior(
  context: IndexContext,
  open: OpenIndex,
  input: BehaviorInput
): Promise<BehaviorResult> {
  const { projectKey, index } = questionOf(context, open)
  return readBehavior(projectKey, input, { ...index, context })
}

export async function provideBehavior(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<BehaviorResult> {
  projectOf(context)
  const input = behaviorInput.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  return answerBehavior(context, await grantedIndex(context, open), input.data)
}
