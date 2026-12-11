import { describe, expect, it, vi } from 'vitest'
import { hasClipboardImage } from './clipboard-image-source'

function clipboardReader(formats: string[], pasteboardTypes: string[] = []) {
  return {
    availableFormats: vi.fn(() => formats),
    has: vi.fn((format: string) => pasteboardTypes.includes(format))
  }
}

describe('hasClipboardImage', () => {
  it('recognizes MIME image formats without probing native types', async () => {
    const clipboard = clipboardReader(['text/plain', 'image/png'])
    expect(await hasClipboardImage(clipboard)).toBe(true)
    expect(clipboard.has).not.toHaveBeenCalled()
  })

  it.each(['public.png', 'public.tiff'])(
    'recognizes macOS image data copied beside its file URL (%s)',
    async (type) => {
      expect(await hasClipboardImage(clipboardReader(['text/uri-list'], [type]))).toBe(true)
    }
  )

  it('ignores a copied file URL with no image data', async () => {
    expect(await hasClipboardImage(clipboardReader(['text/uri-list'], ['public.file-url']))).toBe(
      false
    )
  })
})
