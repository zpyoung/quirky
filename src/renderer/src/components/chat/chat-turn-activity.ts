import { isAskUserQuestionTool } from '../../../../shared/agent-question-answered-intent'
import { parseAskFromToolInput } from '../../../../shared/native-chat-ask'
import { structuredQuestionKey } from '../../../../shared/structured-agent-question-projection'
import type { ChatBlock, RenderItemOf } from './chat-turn-types'

/** A turn's blocks less one AskUserQuestion call per question prompt that asks the same, since the
 *  prompt's receipt already says what was asked and answered. */
export function withoutPromptedAskCalls(blocks: ChatBlock[]): ChatBlock[] {
  const prompted = new Map<string, number>()
  for (const block of blocks) {
    if (block.type !== 'ask' || block.item.body.kind !== 'question') {
      continue
    }
    const { body } = block.item
    const key = structuredQuestionKey(body.questions?.length ? body.questions : [body])
    if (key !== null) {
      prompted.set(key, (prompted.get(key) ?? 0) + 1)
    }
  }
  if (prompted.size === 0) {
    return blocks
  }
  const asked = (call: RenderItemOf<'tool-call'>): boolean => {
    if (call.body.state === 'failed' || !isAskUserQuestionTool(call.body.name)) {
      return false
    }
    const prompt = parseAskFromToolInput(call.body.name, call.body.input)
    const key = prompt ? structuredQuestionKey(prompt.questions) : null
    const left = key === null ? 0 : (prompted.get(key) ?? 0)
    if (key === null || left === 0) {
      return false
    }
    prompted.set(key, left - 1)
    return true
  }
  return blocks.flatMap((block): ChatBlock[] => {
    if (block.type !== 'activity') {
      return [block]
    }
    const calls = block.calls.filter((call) => !asked(call))
    return calls.length === block.calls.length
      ? [block]
      : calls.length > 0
        ? [{ ...block, calls }]
        : []
  })
}

/** The journal item a call's step is keyed by: its first revision's, so a revision written as a
 *  separate item keeps the step, its run and any choice made on them. */
export function chatCallStepItemId(
  block: Extract<ChatBlock, { type: 'activity' }>,
  call: RenderItemOf<'tool-call'>
): string {
  return block.firstItemIds?.get(call.itemId) ?? call.itemId
}

/** Adjacent activity blocks (a hidden row between two runs of calls) read as one folded run. */
export function foldMarkers(blocks: ChatBlock[]): ChatBlock[] {
  const folded: ChatBlock[] = []
  for (const block of blocks) {
    const last = folded.at(-1)
    if (block.type === 'activity' && last?.type === 'activity') {
      const firstItemIds =
        last.firstItemIds || block.firstItemIds
          ? new Map([...(last.firstItemIds ?? []), ...(block.firstItemIds ?? [])])
          : undefined
      folded[folded.length - 1] = {
        type: 'activity',
        calls: [...last.calls, ...block.calls],
        ...(firstItemIds ? { firstItemIds } : {}),
        callKeys: new Map([...last.callKeys, ...block.callKeys])
      }
    } else {
      folded.push(block)
    }
  }
  return folded
}
