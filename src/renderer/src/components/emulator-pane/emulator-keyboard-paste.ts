import { measureClipboardTextByteLength } from '../../../../shared/clipboard-text'

import { EMULATOR_KEYBOARD_PASTE_MAX_BYTES } from '../../../../shared/emulator-scrcpy-keyboard'

export type EmulatorKeyboardPasteResult =
  | {
      byteLength: number
      status: 'sent'
    }
  | {
      byteLength: number
      reason: 'empty' | 'too-large' | 'target-unavailable'
      status: 'rejected'
    }

/** Sends the whole text to main for one pasteboard paste into the simulator. */
export async function pasteTextIntoEmulator({
  maxBytes,
  send,
  text
}: {
  maxBytes?: number
  send: (text: string) => Promise<boolean>
  text: string
}): Promise<EmulatorKeyboardPasteResult> {
  const byteLimit = getPositiveIntegerLimit(maxBytes, EMULATOR_KEYBOARD_PASTE_MAX_BYTES)
  const measurement = measureClipboardTextByteLength(text, { stopAfterBytes: byteLimit })
  const { byteLength } = measurement
  if (measurement.exceededLimit) {
    return { byteLength, reason: 'too-large', status: 'rejected' }
  }
  if (text.replaceAll('\r', '') === '') {
    return { byteLength, reason: 'empty', status: 'rejected' }
  }
  if (!(await send(text))) {
    return { byteLength, reason: 'target-unavailable', status: 'rejected' }
  }
  return { byteLength, status: 'sent' }
}

function getPositiveIntegerLimit(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value ?? 0) > 0 ? Math.floor(value ?? fallback) : fallback
}
