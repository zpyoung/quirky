import { clipboard } from 'electron'
import {
  assertClipboardTextWriteWithinLimitWithYield,
  CLIPBOARD_TEXT_WRITE_MAX_BYTES,
  CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR
} from '../../shared/clipboard-text'

let pendingWrite: Promise<void> = Promise.resolve()

/**
 * Writes renderer-supplied text to the system clipboard after the size gate.
 * Rejects non-string or oversized input before Electron sees it. Writes land in
 * request order even when a large copy yields during validation.
 */
export function publishClipboardText(text: unknown): Promise<void> {
  if (typeof text !== 'string') {
    return Promise.reject(new Error('Clipboard text must be a string'))
  }
  if (text.length > CLIPBOARD_TEXT_WRITE_MAX_BYTES) {
    return Promise.reject(new Error(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))
  }
  // No read-back: it only guarded a Windows silent-write bug, and on macOS readText can block main on a promised pasteboard item.
  const next = pendingWrite
    .then(() => assertClipboardTextWriteWithinLimitWithYield(text))
    .then((safeText) => clipboard.writeText(safeText))
  pendingWrite = next.catch(() => undefined)
  return next
}
