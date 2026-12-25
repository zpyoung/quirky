import { grantedIndex, projectOf, type OpenIndex } from './flow-provider'
import { withoutPairedPaths } from './paired-workspace-ids'
import type { IndexContext } from './refresh/index-context'
import { gapsInput } from './verification/verification-contract'
import { findVerificationGaps } from './verification/verification-gaps'

export async function provideGaps(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<unknown> {
  projectOf(context)
  const input = gapsInput.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  const index = await grantedIndex(context, open)
  return withoutPairedPaths(context, await findVerificationGaps(context, index, input.data))
}
