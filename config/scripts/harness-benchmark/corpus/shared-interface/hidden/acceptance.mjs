// hidden-check-canary: c2f1f0a4-2f61-4d2b-9f0c-7f0b6b7f3d52
import assert from 'node:assert/strict'
import { test } from 'node:test'

const source = (file) => import(new URL(`../src/${file}`, import.meta.url).href)
const { stripSentImagePromptMarkers } = await source(
  'shared/native-chat-image-transcript-markers.ts'
)
const { firstStructuredAgentSessionPrompt } = await source(
  'shared/structured-agent-session-first-prompt.ts'
)
const { nativeChatSentPrompts } = await source(
  'renderer/src/components/native-chat/native-chat-sent-prompt-history.ts'
)

const image = { type: 'image-ref', path: '/images/a.png' }
const blocks = (text, images) => [
  ...Array.from({ length: images }, () => image),
  { type: 'text', text }
]
const chatItem = (text, images) => ({
  itemId: `item-${text}`,
  body: { kind: 'message', role: 'user', blocks: blocks(text, images) }
})
const recalled = (text, images) =>
  nativeChatSentPrompts({
    messages: [
      {
        id: '1',
        role: 'user',
        blocks: blocks(text, images),
        timestamp: null,
        source: 'transcript'
      }
    ],
    withoutImageMarkers: true
  }).map(({ prompt }) => prompt)

test('removes nothing when no image was sent', () => {
  assert.equal(stripSentImagePromptMarkers('Explain [Image #1]', 0), 'Explain [Image #1]')
  assert.equal(stripSentImagePromptMarkers('Explain [Image #0]', 3), 'Explain [Image #0]')
})

test('names a chat by a marker its author typed', () => {
  assert.equal(
    firstStructuredAgentSessionPrompt([chatItem('Explain [Image #1]', 0)]),
    'Explain [Image #1]'
  )
  assert.equal(
    firstStructuredAgentSessionPrompt([chatItem('Compare [Image #1] with [Image #2]', 1)]),
    'Compare  with [Image #2]'
  )
})

test('recalls a prompt with the marker its author typed', () => {
  assert.deepEqual(recalled('Explain [Image #1]', 0), ['Explain [Image #1]'])
  assert.deepEqual(recalled('Compare [Image #1] with [Image #2]', 1), ['Compare  with [Image #2]'])
})
