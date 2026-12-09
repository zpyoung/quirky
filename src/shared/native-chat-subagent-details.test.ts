import { expect, it } from 'vitest'
import {
  indexNativeChatSubagentDetails,
  nativeChatSubagentPreview
} from './native-chat-subagent-details'
import type { NativeChatMessage, NativeChatSubagentEntry } from './native-chat-types'

const child: NativeChatSubagentEntry = {
  id: 'child',
  label: 'Investigate',
  state: 'working',
  startedAt: 100
}
const assistant = (
  id: string,
  blocks: NativeChatMessage['blocks'],
  fields?: Partial<NativeChatMessage>
): NativeChatMessage => ({
  id,
  role: 'assistant',
  timestamp: 120,
  source: 'transcript',
  blocks,
  agentId: 'child',
  ...fields
})

function preview(messages: NativeChatMessage[], entry = child) {
  return nativeChatSubagentPreview(entry, indexNativeChatSubagentDetails(messages).get(entry.id))
}

it('uses only the child’s latest run and names its unresolved tool', () => {
  const messages = [
    assistant(
      'old-call',
      [{ type: 'tool-call', name: 'Old tool', state: 'running', input: null }],
      { timestamp: 99 }
    ),
    assistant(
      'child-answer',
      [{ type: 'text', text: '**Found** [the parser](https://example.com).' }],
      { model: 'claude-opus-4-8' }
    ),
    assistant('parent', [{ type: 'text', text: 'Parent result' }], {
      agentId: undefined,
      model: 'gpt-5.5'
    }),
    assistant('call', [
      { type: 'tool-call', name: 'Read', callId: 'read', state: 'running', input: null }
    ])
  ]
  expect(preview(messages)).toMatchObject({
    model: 'Opus 4.8',
    reply: 'Found the parser.',
    tool: 'Read'
  })
  messages.push(assistant('result', [{ type: 'tool-result', callId: 'read', output: 'done' }]))
  expect(preview(messages).tool).toBeUndefined()
})

it('does not present a tool as active once the host settles the child', () => {
  const messages = [
    assistant('call', [{ type: 'tool-call', name: 'Read', state: 'running', input: null }])
  ]
  expect(preview(messages, { ...child, state: 'unverifiable' }).tool).toBeUndefined()
})
