import { clipboard, ClipboardItem } from 'electron'

const DEFAULT_FORMAT_MAX_BYTES = 256 * 1024

/** Electron 44+ reaches OS pasteboard types (public.png, FileNameW) only through this MIME wrapper. */
export function nativeClipboardFormat(format: string): string {
  return `electron application/osclipboard;format="${format}"`
}

/**
 * Bytes of one clipboard format, read through the MIME type first and the raw OS
 * format second. Returns an empty buffer when the format is absent; formats
 * over 256 KiB also come back empty unless the caller supplies its own size gate.
 */
export async function readClipboardBuffer(
  format: string,
  assertByteLength?: (length: number) => void
): Promise<Buffer> {
  return readClipboardItemsBuffer(await clipboard.read(), format, assertByteLength)
}

async function readClipboardItemsBuffer(
  items: readonly Electron.ClipboardItem[],
  format: string,
  assertByteLength?: (length: number) => void
): Promise<Buffer> {
  for (const type of [format, nativeClipboardFormat(format)]) {
    const item = items.find((entry) => entry.types.includes(type))
    if (!item) {
      continue
    }
    const blob = await item.getType(type)
    if (!(blob instanceof Blob)) {
      throw new Error('Clipboard format is not binary data')
    }
    if (assertByteLength) {
      assertByteLength(blob.size)
    } else if (blob.size > DEFAULT_FORMAT_MAX_BYTES) {
      return Buffer.alloc(0)
    }
    return Buffer.from(await blob.arrayBuffer())
  }
  return Buffer.alloc(0)
}

export async function writeClipboardBuffer(format: string, buffer: Buffer): Promise<void> {
  await clipboard.write([
    new ClipboardItem({ [nativeClipboardFormat(format)]: new Blob([new Uint8Array(buffer)]) })
  ])
}

export async function writeClipboardPng(buffer: Buffer): Promise<void> {
  await clipboard.write([
    new ClipboardItem({
      'image/png': new Blob([new Uint8Array(buffer)], { type: 'image/png' })
    })
  ])
}

/** The reader shape the image-source and copied-file probes take, backed by the live clipboard. */
export const clipboardFormatReader = {
  readBuffer: readClipboardBuffer,
  availableFormats: async (): Promise<string[]> =>
    (await clipboard.read()).flatMap((item) => item.types),
  has: (format: string): Promise<boolean> => clipboard.has(nativeClipboardFormat(format))
}

export type ClipboardFormatSnapshot = {
  readBuffer: typeof readClipboardBuffer
  availableFormats: () => Promise<string[]>
  has: (format: string) => Promise<boolean>
}

/** Each format reader is backed by the same pasteboard capture, even across awaited decodes. */
export async function captureClipboardFormats(): Promise<ClipboardFormatSnapshot> {
  const items = await clipboard.read()
  const formats = items.flatMap((item) => item.types)
  return {
    readBuffer: (format, assertByteLength) =>
      readClipboardItemsBuffer(items, format, assertByteLength),
    availableFormats: async () => formats,
    has: async (format) =>
      formats.includes(format) || formats.includes(nativeClipboardFormat(format))
  }
}
