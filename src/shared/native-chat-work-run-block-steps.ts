import { nativeChatBlockSource } from './native-chat-work-run-sources'
import { pairNativeChatToolResults } from './native-chat-tool-pairing'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolCallBlock,
  type NativeChatToolResultBlock
} from './native-chat-types'
import {
  nativeChatWorkRunTestVerdict,
  nativeChatWorkRunToolOutcome,
  type NativeChatTestVerdict,
  type NativeChatWorkRunStep
} from './native-chat-work-run-steps'

const NO_PAIRS: ReadonlyMap<NativeChatBlock, NativeChatToolResultBlock> = new Map()

/** The call steps a row's blocks hold, each under the key `keyOf` gives it, with a call's paired
 *  result deciding whether it reported an error and its test verdict whether its tests failed. */
export function nativeChatWorkRunBlockSteps(
  blocks: readonly NativeChatBlock[],
  {
    turnEnded,
    observedAt,
    keyOf,
    pairResults = true,
    testVerdictOf
  }: {
    turnEnded: boolean
    /** The row's own observation, for a block whose source row is unknown. */
    observedAt: number | null
    keyOf: (block: NativeChatBlock, index: number) => string
    /** False skips pairing results to calls, for a caller that must stay cheap on a long run;
     *  a failed result then counts only through its call's own state. */
    pairResults?: boolean
    /** The test result the host derived from a call, when the journal holds one. */
    testVerdictOf?: (block: NativeChatToolCallBlock) => NativeChatTestVerdict | undefined
  }
): { steps: NativeChatWorkRunStep[]; blockSteps: Map<NativeChatBlock, string> } {
  const resultByCall = pairResults ? pairNativeChatToolResults(blocks).resultByCall : NO_PAIRS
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
      ...(result?.isError ? { resultError: true } : {}),
      ...nativeChatWorkRunTestVerdict(testVerdictOf?.(block))
    })
  }
  return { steps, blockSteps }
}
