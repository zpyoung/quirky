import { nativeChatBlockSource } from './native-chat-work-run-sources'
import { pairNativeChatToolResults } from './native-chat-tool-pairing'
import { isToolCallBlock, type NativeChatBlock } from './native-chat-types'
import {
  nativeChatWorkRunToolOutcome,
  type NativeChatWorkRunStep
} from './native-chat-work-run-steps'

/** The call steps a row's blocks hold, each under the key `keyOf` gives it, with a call's paired
 *  result deciding whether it reported an error. */
export function nativeChatWorkRunBlockSteps(
  blocks: readonly NativeChatBlock[],
  {
    turnEnded,
    observedAt,
    keyOf
  }: {
    turnEnded: boolean
    /** The row's own observation, for a block whose source row is unknown. */
    observedAt: number | null
    keyOf: (block: NativeChatBlock, index: number) => string
  }
): { steps: NativeChatWorkRunStep[]; blockSteps: Map<NativeChatBlock, string> } {
  const resultByCall = pairNativeChatToolResults(blocks).resultByCall
  const steps: NativeChatWorkRunStep[] = []
  const blockSteps = new Map<NativeChatBlock, string>()
  for (const [index, block] of blocks.entries()) {
    if (!isToolCallBlock(block)) {
      continue
    }
    const key = keyOf(block, index)
    const seenAt = nativeChatBlockSource(block)?.observedAt ?? observedAt ?? undefined
    blockSteps.set(block, key)
    const result = resultByCall.get(block)
    if (result) {
      blockSteps.set(result, key)
    }
    steps.push({
      key,
      kind: 'tool',
      name: block.name,
      input: block.input,
      outcome: nativeChatWorkRunToolOutcome(block, turnEnded),
      ...(seenAt === undefined ? {} : { observedAt: seenAt }),
      ...(block.timing ? { timing: block.timing } : {}),
      ...(block.durationMs === undefined ? {} : { durationMs: block.durationMs }),
      ...(block.exitCode === undefined ? {} : { exitCode: block.exitCode }),
      ...(result?.isError ? { resultError: true } : {})
    })
  }
  return { steps, blockSteps }
}
