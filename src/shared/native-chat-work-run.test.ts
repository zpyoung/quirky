import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from './agent-session-journal-types'
import { buildEditCards } from './native-chat-edit-cards'
import { foldToolMessages, pairToolBlocks } from './native-chat-tool-fold'
import type { NativeChatMessage } from './native-chat-types'
import { nativeChatWorkRunEntries } from './native-chat-work-run'
import { projectStructuredAgentSessionMessages } from './structured-agent-session-message-projection'

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalRenderItem['body']
): AgentJournalRenderItem {
  return { itemId, sequence, revision: 1, observedAt: sequence, body }
}

const prompt = item('u', 1, {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'go' }]
})
// A command that printed nothing leaves no result, so it stays unanswered.
const quiet = item('cmd', 2, {
  kind: 'tool-call',
  name: 'shell',
  callId: 'item_1',
  input: { command: 'mkdir -p src' },
  state: 'completed'
})
const thoughtItem = (id: string, sequence: number) =>
  item(id, sequence, {
    kind: 'message',
    role: 'reasoning',
    blocks: [{ type: 'text', text: `thinking ${id}` }],
    state: 'completed',
    completedAt: sequence
  })
const diff = (id: string, sequence: number, file: string) =>
  item(id, sequence, {
    kind: 'diff',
    path: `src/${file}`,
    patch: {
      head: `@@ -1 +1 @@\n-${file} old\n+${file} new`,
      digest: id,
      byteLength: 20,
      truncated: false
    }
  })

/** As a transcript gets them: projected, then adjacent tool rows folded. */
function messagesOf(items: AgentJournalRenderItem[]): NativeChatMessage[] {
  return foldToolMessages(projectStructuredAgentSessionMessages(items, [], []))
}

/** Each edit card's call input and the files it draws. */
function cards(blocks: NativeChatMessage['blocks']): [unknown, string[]][] {
  return [...buildEditCards(blocks).editCards].map(([call, card]) => [
    call.type === 'tool-call' ? call.input : undefined,
    card.files.map((file) => file.path)
  ])
}

function thought(id: string): NativeChatMessage {
  return {
    id,
    role: 'reasoning',
    state: 'completed',
    blocks: [{ type: 'text', text: `thinking ${id}` }],
    timestamp: 1,
    source: 'transcript'
  }
}

function call(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [
      { type: 'tool-call', name: 'shell', input: { command: id }, state: 'completed', callId: id }
    ],
    timestamp: 1,
    source: 'transcript'
  }
}

describe('work run entries', () => {
  it('places each thought before the call after it, and keeps trailing ones last', () => {
    const members = [thought('r1'), call('a'), thought('r2'), call('b'), thought('r3')]
    const { blocks, thoughtsBefore, thoughtsAfter } = nativeChatWorkRunEntries(members)
    expect(blocks).toEqual([...members[1]!.blocks, ...members[3]!.blocks])
    expect(thoughtsBefore.get(blocks[0]!)?.map((m) => m.id)).toEqual(['r1'])
    expect(thoughtsBefore.get(blocks[1]!)?.map((m) => m.id)).toEqual(['r2'])
    expect(thoughtsAfter.map((m) => m.id)).toEqual(['r3'])
  })

  // Diff results carry no provider call id; across rows they once went to the quiet command.
  it("keeps each member row's result with its own call", () => {
    const members = messagesOf([
      prompt,
      quiet,
      thoughtItem('r1', 3),
      diff('da', 4, 'a.ts'),
      thoughtItem('r2', 5),
      diff('db', 6, 'b.ts')
    ]).slice(1)
    expect(members.map((member) => member.id)).toEqual(['cmd', 'r1', 'da', 'r2', 'db'])
    const { blocks } = nativeChatWorkRunEntries(members)
    expect(pairToolBlocks(blocks)[0]?.result).toBeUndefined()
    expect(cards(blocks)).toEqual([
      [{ path: 'src/a.ts' }, ['src/a.ts']],
      [{ path: 'src/b.ts' }, ['src/b.ts']]
    ])
  })

  it('keeps a result with its own call when rows fold into one message', () => {
    const messages = messagesOf([prompt, quiet, diff('da', 3, 'a.ts')])
    expect(messages.map((message) => message.id)).toEqual(['u', 'cmd'])
    expect(cards(messages[1]!.blocks)).toEqual([[{ path: 'src/a.ts' }, ['src/a.ts']]])
  })
})
