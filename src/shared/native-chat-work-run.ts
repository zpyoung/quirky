// An unbroken stretch of tool calls and thoughts between what the agent says reads as one
// collapsible row. Thoughts sit inside it rather than splitting it, so a model that thinks
// before every call still shows one "Ran 5 commands" row, not ten alternating rows.

import { isNativeChatAskCall } from './native-chat-ask-row'
import { deriveNativeChatRowContent } from './native-chat-row-content'
import { isStoppedBeforeStartBlock } from './native-chat-stopped-before-start'
import type { NativeChatBlock, NativeChatMessage } from './native-chat-types'

/** `lead`: the agent's words with calls already folded under them, which may head a run but
 *  never join one. */
export type NativeChatWorkRunMember = 'lead' | 'tool' | 'thought'

/** What a drawn row contributes to a work run, or null when it ends one. Rows that carry
 *  anything besides words and plain tool activity (a roster, a background task, a question,
 *  an approval's receipt) keep their own row. `scopeIsWorking`: the row's turn or subagent is
 *  still running. */
export function nativeChatWorkRunMember(
  message: NativeChatMessage,
  hasReceipt: boolean,
  scopeIsWorking: boolean
): NativeChatWorkRunMember | null {
  if (hasReceipt) {
    return null
  }
  if (message.role === 'reasoning') {
    // A thought still being thought stays in view on its own row; it joins once it ends. Any
    // other drawn thought joins, and one with no visible text draws nothing inside the run.
    return scopeIsWorking && message.state === 'running' ? null : 'thought'
  }
  const content = deriveNativeChatRowContent(message.blocks)
  if (
    message.role !== 'assistant' ||
    content.tools.length === 0 ||
    content.subagentGroups.length > 0 ||
    content.backgroundTasks.length > 0 ||
    message.blocks.some(
      (block) => isStoppedBeforeStartBlock(block) || (block.type === 'text' && block.providerFrame)
    ) ||
    content.tools.some(isNativeChatAskCall)
  ) {
    return null
  }
  return content.markdown.length > 0 || content.hasImages ? 'lead' : 'tool'
}

export type NativeChatWorkRunEntries = {
  /** Every member's tool blocks, in order: the run's one block list. */
  blocks: NativeChatBlock[]
  /** Members with no calls of their own (thoughts, skill uses, answered approvals) drawn just
   *  before a block, keyed by that block. */
  thoughtsBefore: Map<NativeChatBlock, NativeChatMessage[]>
  /** Such members after the run's last block. */
  thoughtsAfter: NativeChatMessage[]
}

export function nativeChatWorkRunEntries(
  members: readonly NativeChatMessage[]
): NativeChatWorkRunEntries {
  const blocks: NativeChatBlock[] = []
  const thoughtsBefore = new Map<NativeChatBlock, NativeChatMessage[]>()
  let waiting: NativeChatMessage[] = []
  for (const message of members) {
    const { tools } = deriveNativeChatRowContent(message.blocks)
    if (message.role === 'reasoning' || tools.length === 0) {
      waiting.push(message)
      continue
    }
    if (waiting.length > 0) {
      thoughtsBefore.set(tools[0]!, waiting)
      waiting = []
    }
    blocks.push(...tools)
  }
  return { blocks, thoughtsBefore, thoughtsAfter: waiting }
}
