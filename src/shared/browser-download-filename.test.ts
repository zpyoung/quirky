import { expect, it } from 'vitest'
import { buildBrowserDownloadCollisionCandidate } from './browser-download-filename'

it('keeps numbered copies of a 255-byte download name within 255 bytes', () => {
  expect(buildBrowserDownloadCollisionCandidate(`${'a'.repeat(251)}.txt`, 1)).toBe(
    `${'a'.repeat(247)} (1).txt`
  )
  expect(buildBrowserDownloadCollisionCandidate(`${'学'.repeat(82)}.tar.gz`, 999)).toBe(
    `${'学'.repeat(80)} (999).tar.gz`
  )
})
