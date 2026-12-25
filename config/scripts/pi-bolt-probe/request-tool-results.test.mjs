import { expect, it } from 'vitest'
import {
  hasProviderCompaction,
  toolResults,
  withToolResults
} from '../../../plugins/pi-bolt/src/extension/request-tool-results'

const FIRST = 'first output '.repeat(20)
const SECOND = 'second output '.repeat(20)
const PROMPT = { role: 'user', content: 'run both' }

/** Two calls made in one step and their results, as each provider wants them. */
const bothCalls = {
  Anthropic: ([first, second]) => ({
    system: 'be brief',
    messages: [
      PROMPT,
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'a', name: 'bash', input: {} },
          { type: 'tool_use', id: 'b', name: 'read', input: {} }
        ]
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a', content: first, is_error: true },
          { type: 'tool_result', tool_use_id: 'b', content: [{ type: 'text', text: second }] }
        ]
      }
    ]
  }),
  'chat completions': ([first, second]) => ({
    messages: [
      PROMPT,
      {
        role: 'assistant',
        tool_calls: [
          { id: 'a', type: 'function', function: { name: 'bash', arguments: '{}' } },
          { id: 'b', type: 'function', function: { name: 'read', arguments: '{}' } }
        ]
      },
      { role: 'tool', tool_call_id: 'a', content: first },
      { role: 'tool', tool_call_id: 'b', content: [{ type: 'text', text: second }] }
    ]
  }),
  Responses: ([first, second]) => ({
    input: [
      PROMPT,
      { type: 'function_call', call_id: 'a', name: 'bash', arguments: '{}' },
      { type: 'function_call', call_id: 'b', name: 'read', arguments: '{}' },
      { type: 'function_call_output', call_id: 'a', output: first },
      { type: 'function_call_output', call_id: 'b', output: second }
    ]
  }),
  Google: ([first, second]) => ({
    contents: [
      { role: 'user', parts: [{ text: 'run both' }] },
      {
        role: 'model',
        parts: [
          { functionCall: { name: 'bash', args: {} } },
          { functionCall: { name: 'read', args: {} } }
        ]
      },
      {
        role: 'user',
        parts: [
          { functionResponse: { name: 'bash', response: { error: first } } },
          { functionResponse: { name: 'read', response: { output: second } } }
        ]
      }
    ]
  }),
  Bedrock: ([first, second]) => ({
    messages: [
      { role: 'user', content: [{ text: 'run both' }] },
      {
        role: 'assistant',
        content: [
          { toolUse: { toolUseId: 'a', name: 'bash', input: {} } },
          { toolUse: { toolUseId: 'b', name: 'read', input: {} } }
        ]
      },
      {
        role: 'user',
        content: [
          { toolResult: { toolUseId: 'a', content: [{ text: first }], status: 'error' } },
          { toolResult: { toolUseId: 'b', content: [{ text: second }], status: 'success' } }
        ]
      }
    ]
  }),
  'Pi-Bolt’s own': ([first, second]) => ({
    context: {
      messages: [
        PROMPT,
        {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'a', name: 'bash', arguments: {} },
            { type: 'toolCall', id: 'b', name: 'read', arguments: {} }
          ]
        },
        { role: 'toolResult', toolCallId: 'a', content: [{ type: 'text', text: first }] },
        { role: 'toolResult', toolCallId: 'b', content: [{ type: 'text', text: second }] }
      ]
    }
  })
}

it.each(Object.entries(bothCalls))('changes one result of a %s request alone', (_format, body) => {
  const payload = body([FIRST, SECOND])
  expect(toolResults(payload).map(({ name, text }) => [name, text])).toEqual([
    ['bash', FIRST],
    ['read', SECOND]
  ])
  expect(withToolResults(payload, new Map([[1, 'short']]))).toEqual(body([FIRST, 'short']))
  expect(payload).toEqual(body([FIRST, SECOND]))
})

it('keeps what a request holds beside its conversation as it is', () => {
  const { signal } = new AbortController()
  const payload = { ...bothCalls.Google([FIRST, SECOND]), config: { abortSignal: signal } }
  expect(withToolResults(payload, new Map([[0, 'short']])).config.abortSignal).toBe(signal)
})

it.each([
  ['is longer', bothCalls.Responses([FIRST, SECOND]), 0, `${FIRST} and more`],
  ['is empty', bothCalls.Responses([FIRST, SECOND]), 0, ' '],
  ['is for no result', bothCalls.Responses([FIRST, SECOND]), 2, 'short'],
  [
    'answers a call from an earlier request',
    { input: [{ type: 'function_call_output', call_id: 'a', output: FIRST }] },
    0,
    'short'
  ],
  [
    'stands beside an image',
    {
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'a', name: 'read', input: {} }]
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'a',
              content: [{ type: 'text', text: FIRST }, { type: 'image' }]
            }
          ]
        }
      ]
    },
    0,
    'short'
  ]
])('gives no request when a new text %s', (_case, payload, at, text) => {
  expect(withToolResults(payload, new Map([[at, text]]))).toBeNull()
})

it('tells a conversation the provider compacted from one that talks about it', () => {
  const said = [{ role: 'user', content: 'what does "type": "compaction" mean?' }]
  expect(hasProviderCompaction({ messages: said })).toBe(false)
  const compacted = { type: 'compaction', encrypted_content: 'sealed' }
  expect(hasProviderCompaction({ input: [...said, compacted] })).toBe(true)
  expect(hasProviderCompaction({ messages: [{ role: 'assistant', content: [compacted] }] })).toBe(
    true
  )
  expect(hasProviderCompaction({ input: said, previous_response_id: 'resp_1' })).toBe(true)
  expect(hasProviderCompaction({ input: said, previous_response_id: null })).toBe(false)
})
