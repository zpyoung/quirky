import { expect, it } from 'vitest'
import { requestParts } from '../../../plugins/pi-bolt/src/extension/request-parts'

const SYSTEM = 'instructions '.repeat(100)
const SAID = 'conversation '.repeat(10)
const TOOL = { name: 'read', description: 'Reads a file' }

// The formats that need an account, so the checks on the real program can't reach them.
it.each([
  [
    'Bedrock',
    {
      messages: [{ role: 'user', content: [{ text: SAID }] }],
      system: [{ text: SYSTEM }],
      toolConfig: { tools: [{ toolSpec: TOOL }, { toolSpec: TOOL }] }
    }
  ],
  [
    'Codex',
    {
      instructions: SYSTEM,
      input: [{ role: 'user', content: [{ type: 'input_text', text: SAID }] }],
      tools: [TOOL, TOOL]
    }
  ],
  [
    'Pi-Bolt’s own',
    {
      context: {
        messages: [
          { role: 'system', content: '', sections: { rules: SYSTEM }, toolsAdded: [TOOL, TOOL] },
          { role: 'user', content: [{ type: 'text', text: SAID }] }
        ]
      }
    }
  ]
])('tells the parts of a request in %s format apart', (_format, body) => {
  const { system, tools, toolCount, conversation } = requestParts(body)
  expect(toolCount).toBe(2)
  for (const [length, text] of [
    [system, SYSTEM],
    [tools, JSON.stringify([TOOL, TOOL])],
    [conversation, SAID]
  ]) {
    expect(length).toBeGreaterThanOrEqual(text.length - 5)
    expect(length).toBeLessThan(text.length + 100)
  }
})

it('says a part wasn’t found rather than that it was empty', () => {
  const nothing = { system: null, tools: null, toolCount: null, conversation: null }
  expect(requestParts({ prompt: SAID, preamble: SYSTEM })).toEqual(nothing)
  expect(requestParts(null)).toEqual(nothing)
})
