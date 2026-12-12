import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
export const options = { sessionAgent: 'claude' }
let sequence = 0

/** Restart journal ordering for an independent projection. */
export function resetSequence(): void {
  sequence = 0
}

/** Create a journal row in fixture order. */
export function row(
  itemId: string,
  body: AgentJournalItemBody,
  extra: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, body, sequence, observedAt: 1000 + sequence, ...extra }
}

export const user = (itemId: string, text = 'fix the date parser') =>
  row(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] })

export const reply = (itemId: string, text: string, state?: 'running' | 'completed') =>
  row(itemId, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    ...(state ? { state } : {})
  })
