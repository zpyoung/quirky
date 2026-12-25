import assert from 'node:assert/strict'
import { test } from 'node:test'

const source = (file) => import(new URL(`../src/${file}`, import.meta.url).href)
const { stripSentImagePromptMarkers } = await source(
  'shared/native-chat-image-transcript-markers.ts'
)

test('strips the markers of the images that were sent', () => {
  assert.equal(stripSentImagePromptMarkers('fix [Image #1]', 1), 'fix')
})

test('keeps a typed marker past the images that were sent', () => {
  assert.equal(
    stripSentImagePromptMarkers('[Image #1] then [Image #2], not [Image #3]', 2),
    'then , not [Image #3]'
  )
})
