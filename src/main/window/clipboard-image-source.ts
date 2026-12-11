import { clipboardFormatsIncludeImage } from '../../shared/clipboard-image'

type ClipboardImageReader = {
  availableFormats: () => string[] | Promise<string[]>
  has: (format: string) => boolean | Promise<boolean>
}

// A macOS pasteboard can expose raw image data beside its file URL instead of an image MIME type.
const MAC_PASTEBOARD_IMAGE_TYPES = ['public.png', 'public.tiff'] as const

/** Probe for image data without decoding pixels or opening a copied file. */
export async function hasClipboardImage(clipboard: ClipboardImageReader): Promise<boolean> {
  if (clipboardFormatsIncludeImage(await clipboard.availableFormats())) {
    return true
  }
  for (const type of MAC_PASTEBOARD_IMAGE_TYPES) {
    if (await clipboard.has(type)) {
      return true
    }
  }
  return false
}
