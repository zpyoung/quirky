import { clipboard, ClipboardItem } from 'electron'

const DEFAULT_FORMAT_MAX_BYTES = 256 * 1024

/** Electron 44+ reaches OS pasteboard types (such as public.png) through this MIME wrapper. */
function nativeClipboardFormat(format: string): string {
  return `electron application/osclipboard;format="${format}"`
}

/**
 * Bytes of one clipboard format, read through the MIME type first and the raw OS
 * format second. Returns an empty buffer when the format is absent; formats
 * over 256 KiB also come back empty unless the caller supplies its own size gate.
 */
async function readClipboardBuffer(
  items: readonly ClipboardItem[],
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

export type ClipboardFormatSnapshot = {
  readBuffer: (format: string, assertByteLength?: (length: number) => void) => Promise<Buffer>
  availableFormats: () => Promise<string[]>
  has: (format: string) => Promise<boolean>
}

/** Keep format probes and bounded payload reads on the same pasteboard enumeration. */
export function createClipboardFormatSnapshot(): ClipboardFormatSnapshot {
  let items: Promise<readonly ClipboardItem[]> | undefined
  let formats: Promise<string[]> | undefined
  const readItems = () => (items ??= clipboard.read())
  const availableFormats = () =>
    (formats ??= readItems().then((entries) => entries.flatMap((item) => item.types)))
  return {
    readBuffer: async (format: string, assertByteLength?: (length: number) => void) =>
      readClipboardBuffer(await readItems(), format, assertByteLength),
    availableFormats,
    has: async (format: string) => {
      const nativeFormat = nativeClipboardFormat(format)
      const types = await availableFormats()
      return types.includes(format) || types.includes(nativeFormat)
    }
  }
}
