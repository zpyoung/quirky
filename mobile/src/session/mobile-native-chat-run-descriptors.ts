import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatResolvedPrompt } from '../../../src/shared/native-chat-resolution-receipt'
import { splitNativeChatBlocks } from '../../../src/shared/native-chat-tool-fold'
import { nativeChatAskRunBlocks } from '../../../src/shared/native-chat-ask-row'
import type { MobileNativeChatWorkRuns } from './use-mobile-native-chat-transcript-rows'
import type { MobileNativeChatRowSources } from './mobile-native-chat-row-keys'

export type MobileNativeChatRunPresentation = {
  rows: readonly NativeChatMessage[]
  workRuns: MobileNativeChatWorkRuns
  turnKeys: readonly (string | undefined)[]
  receipts?: ReadonlyMap<string, NativeChatResolvedPrompt> | null
}

/** Describe the runs the existing presentation draws, sharing physical-row source attribution. */
export function mobileNativeChatRunDescriptors(
  { rows, workRuns, turnKeys, receipts }: MobileNativeChatRunPresentation,
  sourceOf: (row: NativeChatMessage) => MobileNativeChatRowSources
) {
  return rows.flatMap((row, index) => {
    if (workRuns.joined.has(index)) {
      return []
    }
    const members = workRuns.heads.get(index)
    if (!members?.length) {
      // A planned run draws at its first member even with no calls; without a plan, only a
      // row's own calls earn a run owner (a thought or a receipt alone draws on its own).
      if (row.role === 'reasoning' || receipts?.has(row.id)) {
        return []
      }
      if (nativeChatAskRunBlocks(splitNativeChatBlocks(row.blocks).tools).work.length === 0) {
        return []
      }
    }
    const content = [
      ...new Set((members?.length ? members : [row]).flatMap((member) => sourceOf(member).content))
    ]
    const own = content.filter((source) => !source.startsWith('result:'))
    const scoped = (source: string) => `${source}\0${turnKeys[index] ?? ''}`
    return [
      {
        row,
        sources: {
          identity: (own.length ? own : content).map(scoped),
          content: content.map(scoped)
        }
      }
    ]
  })
}
