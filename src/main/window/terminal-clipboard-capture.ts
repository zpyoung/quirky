import { textOnlyLabelsCopiedFiles } from '../../shared/clipboard-file-labels'
import { CLIPBOARD_TEXT_TOO_LARGE_ERROR } from '../../shared/clipboard-text'
import type { TerminalClipboardPayload } from '../../shared/terminal-clipboard-payload'
import { TERMINAL_INPUT_MAX_BYTES } from '../../shared/terminal-input'
import { readClipboardCopiedFilePaths } from './clipboard-copied-file-paths'
import { captureClipboardFormats, type ClipboardFormatSnapshot } from './clipboard-formats'
import { readClipboardImageSource, type ClipboardImageSource } from './clipboard-image-source'

export async function captureTerminalClipboard(): Promise<
  | Exclude<TerminalClipboardPayload, { kind: 'image' }>
  | {
      kind: 'image'
      reader: ClipboardFormatSnapshot
      source: ClipboardImageSource
    }
> {
  const reader = await captureClipboardFormats()
  const [bytes, paths] = await Promise.all([
    reader.readBuffer('text/plain', (size) => {
      if (size > TERMINAL_INPUT_MAX_BYTES) {
        throw new Error(CLIPBOARD_TEXT_TOO_LARGE_ERROR)
      }
    }),
    readClipboardCopiedFilePaths(reader)
  ])
  const text = bytes.toString('utf8')
  if (text) {
    return textOnlyLabelsCopiedFiles(text, paths)
      ? { kind: 'files', paths }
      : { kind: 'text', text }
  }
  // A screenshot may have an unlabelled file URL beside its pixels. Prefer its actual image.
  const source = await readClipboardImageSource(reader)
  if (source) {
    return { kind: 'image', reader, source }
  }
  return paths.length > 0 ? { kind: 'files', paths } : { kind: 'empty' }
}
