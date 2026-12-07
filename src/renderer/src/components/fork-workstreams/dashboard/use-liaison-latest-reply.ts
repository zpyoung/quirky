import { useStructuredAgentSessionRead } from '@/components/native-chat/use-structured-agent-session-read'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

function assistantText(item: AgentJournalRenderItem): string {
  const { body } = item
  if (body.kind !== 'message' || body.role !== 'assistant') {
    return ''
  }
  return body.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
}

/** The text of the newest assistant message in the journal, or null while it has none. */
export function latestAssistantReply(items: readonly AgentJournalRenderItem[]): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const text = assistantText(items[index])
    if (text !== '') {
      return text
    }
  }
  return null
}

/**
 * The session's newest assistant message, read from the same journal owner `ChatSession` uses, so
 * the dashboard shows the latest reply without mounting a second chat. Reading it here never marks
 * the chat as viewed.
 */
export function useLiaisonLatestReply(
  sessionId: string,
  target: RuntimeClientTarget
): string | null {
  const { state } = useStructuredAgentSessionRead({
    sessionId,
    target,
    isVisible: true,
    isViewed: false
  })
  return latestAssistantReply(state.items)
}
