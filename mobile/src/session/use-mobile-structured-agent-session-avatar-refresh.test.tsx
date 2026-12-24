import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../src/shared/agent-session-journal-types'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { journalSnapshot, structuredSessionHost } from './mobile-structured-session.test-fixture'

function row(sequence: number, body: AgentJournalItemBody): AgentJournalRenderItem {
  return { itemId: `row-${sequence}`, sequence, revision: 1, observedAt: 1000 + sequence, body }
}

function message(
  sequence: number,
  role: 'user' | 'assistant',
  text: string
): AgentJournalRenderItem {
  return row(sequence, { kind: 'message', role, blocks: [{ type: 'text', text }] })
}

function turn(sequence: number, userSequence: number): AgentJournalRenderItem {
  return row(sequence, {
    kind: 'turn',
    turnId: `turn-${sequence}`,
    userItemId: `row-${userSequence}`,
    state: 'completed',
    outcome: 'success'
  })
}

// the seed's opening as round 14 drew it on the Mac under "Your message"
const SEED =
  "You are the user's avatar: their one way into everything running in Quirky. Your earlier context was cleared. Rebuild from the state and conversation records below, not from memory. The inbox lists pending items, not all work underway or promises still to keep."
const QUESTION = 'Has Pi-Bolt started, and what is waiting?'
const ANSWER =
  'I started Pi-Bolt now. I cannot answer Runewright because its terminal has no message route.'

const refreshed = [
  message(1, 'user', 'Keep watching today'),
  message(2, 'assistant', 'I will watch the open jobs.'),
  turn(3, 1),
  message(4, 'user', QUESTION),
  message(5, 'assistant', ANSWER),
  turn(6, 4),
  row(7, {
    kind: 'status',
    text: 'Context cleared',
    presentation: 'context-cleared',
    contextClear: { operationId: 'refresh', afterFence: 1, clearedAt: 1007 }
  }),
  message(8, 'user', SEED),
  message(9, 'assistant', 'Pi-Bolt is working. Runewright is waiting.'),
  turn(10, 8)
]

function texts(messages: readonly NativeChatMessage[]): string[] {
  return messages.flatMap((entry) =>
    entry.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  )
}

function snapshotWithOlder(items: AgentJournalRenderItem[]) {
  const event = journalSnapshot(items, items.length)
  event.page.hasOlder = true
  return event
}

describe('the avatar thread across a refresh', () => {
  it('keeps everything said before the refresh above one Avatar refreshed divider', async () => {
    const host = structuredSessionHost()
    const hook = await host.mount({ avatarThread: true }, snapshotWithOlder(refreshed))
    const { messages, hasMore } = hook.current.session
    expect(texts(messages)).toEqual([
      'Keep watching today',
      'I will watch the open jobs.',
      QUESTION,
      ANSWER,
      'Avatar refreshed',
      'Pi-Bolt is working. Runewright is waiting.'
    ])
    expect(messages.filter((entry) => entry.role === 'user')).toHaveLength(2)
    expect(hasMore).toBe(true)
  })

  it('offers Edit and resend only on messages since the refresh, which the host can rewind', async () => {
    const host = structuredSessionHost()
    const since = [...refreshed, message(11, 'user', 'Anything new on Runewright?'), turn(12, 11)]
    const hook = await host.mount(
      { avatarThread: true, draftKey: 'avatar-draft' },
      snapshotWithOlder(since)
    )
    const targets = hook.current.rewind?.targets
    expect(targets?.has('row-11')).toBe(true)
    expect(targets?.has('row-1')).toBe(false)
    expect(targets?.has('row-4')).toBe(false)
  })

  it('leaves an ordinary chat starting at its latest clear', async () => {
    const host = structuredSessionHost()
    const hook = await host.mount({}, snapshotWithOlder(refreshed))
    const { messages, hasMore } = hook.current.session
    expect(texts(messages)).toEqual([
      'Context cleared',
      SEED,
      'Pi-Bolt is working. Runewright is waiting.'
    ])
    expect(hasMore).toBe(false)
  })
})
