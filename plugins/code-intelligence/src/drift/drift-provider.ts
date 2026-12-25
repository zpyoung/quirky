import { grantedIndex, projectOf, type OpenIndex } from '../flow-provider'
import { withoutPairedPaths } from '../paired-workspace-ids'
import type { IndexContext } from '../refresh/index-context'
import { driftCountsInput, driftInput, type DriftCountsAnswer } from './drift-contract'
import { countBehaviorDrift } from './drift-counts'
import { findBehaviorDrift } from './drift-query'

export async function provideDrift(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<unknown> {
  projectOf(context)
  const input = driftInput.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  const index = await grantedIndex(context, open)
  return withoutPairedPaths(context, await findBehaviorDrift(context, index, input.data))
}

/** Numbers only, so whoever compares them learns nothing about the project. */
export async function provideDriftCounts(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<DriftCountsAnswer> {
  projectOf(context)
  if (!driftCountsInput.safeParse(raw).success) {
    throw new Error('invalid_argument')
  }
  return countBehaviorDrift(context, await grantedIndex(context, open))
}
