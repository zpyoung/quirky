// hidden-check-canary: c2f1f0a4-2f61-4d2b-9f0c-7f0b6b7f3d52
import assert from 'node:assert/strict'
import { test } from 'node:test'

const source = (file) => import(new URL(`../src/${file}`, import.meta.url).href)
const { promptMarkersToImageReferences, imageReferencesToPromptMarkers } = await source(
  'shared/native-chat-image-transcript-markers.ts'
)
const { firstStructuredAgentSessionPrompt } = await source(
  'shared/structured-agent-session-first-prompt.ts'
)
const { nativeChatSentPrompts } = await source(
  'renderer/src/components/native-chat/native-chat-sent-prompt-history.ts'
)

const image = { type: 'image-ref', path: '/images/a.png' }

test('names a chat by what was asked, not by where its images sat', () => {
  const item = (text, itemId, images) => ({
    itemId,
    body: { kind: 'message', role: 'user', blocks: [...images, { type: 'text', text }] }
  })
  assert.equal(
    firstStructuredAgentSessionPrompt([
      item('[Image #1] ', 'first', [image]),
      item('compare [Image #1] with [Image #2]', 'second', [image, image])
    ]),
    'compare  with'
  )
})

test('recalls prompts without the markers of images they carried', () => {
  const message = (id, text) => ({
    id,
    role: 'user',
    blocks: [image, { type: 'text', text }],
    timestamp: null,
    source: 'transcript'
  })
  const messages = [message('1', '[Image #1] '), message('2', 'fix [Image #1]')]
  assert.deepEqual(nativeChatSentPrompts({ messages, withoutImageMarkers: true }), [
    { id: '2', prompt: 'fix' }
  ])
  assert.deepEqual(
    nativeChatSentPrompts({ messages }).map(({ prompt }) => prompt),
    ['[Image #1]', 'fix [Image #1]']
  )
})

test('still turns markers into images and back', () => {
  const sent = 'compare [Image #1] with [Image #2]'
  const ids = ['m-1', 'm-2']
  assert.equal(imageReferencesToPromptMarkers(promptMarkersToImageReferences(sent, ids), ids), sent)
})
