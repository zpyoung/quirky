import { expect, it } from 'vitest'
import { mobileDiffImageDataUri } from './mobile-diff-image-preview'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l8sm7wAAAABJRU5ErkJggg=='

const PNG_URI = `data:image/png;base64,${PNG_BASE64}`
const png = { isImage: true, mimeType: 'image/png' }

// An empty modified side only means "deleted" when the host proves it; anything else would show
// the stale pre-change image after a failed or over-cap read.
it.each([
  [
    'renders a modified image diff from the post-change bytes',
    { originalContent: PNG_BASE64, modifiedContent: PNG_BASE64, ...png },
    PNG_URI
  ],
  [
    'renders an added image diff (no original) from the modified bytes',
    { originalContent: '', modifiedContent: PNG_BASE64, ...png },
    PNG_URI
  ],
  [
    'falls back to the original bytes for a proven deletion (modifiedDeleted)',
    {
      originalContent: PNG_BASE64,
      originalIsBinary: true,
      modifiedContent: '',
      modifiedIsBinary: false,
      modifiedDeleted: true,
      ...png
    },
    PNG_URI
  ],
  [
    'returns null on a read failure (empty modified, no modifiedDeleted flag)',
    {
      originalContent: 'b2xk',
      originalIsBinary: true,
      modifiedContent: '',
      modifiedIsBinary: false,
      ...png
    },
    null
  ],
  [
    'returns null for a modify whose binary modified side is empty (no stale fallback)',
    {
      originalContent: 'b2xk',
      originalIsBinary: true,
      modifiedContent: '',
      modifiedIsBinary: true,
      ...png
    },
    null
  ],
  [
    'returns null for a non-previewable binary (no isImage/mimeType)',
    { originalContent: '', modifiedContent: 'AAAA' },
    null
  ],
  [
    'returns null when flagged as image but carrying no bytes',
    { originalContent: '', modifiedContent: '', ...png },
    null
  ],
  [
    'returns null for application/pdf even when flagged as previewable',
    { originalContent: '', modifiedContent: 'JVBER', isImage: true, mimeType: 'application/pdf' },
    null
  ],
  [
    'returns null when flagged as image but mimeType is missing',
    { originalContent: '', modifiedContent: 'bmV3', isImage: true },
    null
  ]
])('%s', (_name, diff, expected) => {
  expect(mobileDiffImageDataUri({ kind: 'binary', ...diff })).toBe(expected)
})
