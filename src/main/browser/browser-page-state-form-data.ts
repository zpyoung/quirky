export type BrowserPageStateFormData = 'form-data' | 'none' | 'unknown'

// Chromium uses a pickle header around Mojo frame state. Match the request body's content type
// field, not an identical string in the URL or in a saved form control's value.
const HEADER_BYTES = 8
const BODY_PREFIX_BYTES = 56
const FORM_CONTENT_TYPES = [
  { type: Buffer.from('application/x-www-form-urlencoded', 'utf16le'), prefix: false },
  { type: Buffer.from('text/plain', 'utf16le'), prefix: false },
  { type: Buffer.from('multipart/form-data', 'utf16le'), prefix: true }
]

function isBodyContentTypeField(bytes: Buffer, at: number, length: number): boolean {
  const body = at - BODY_PREFIX_BYTES
  const text = at - 24
  return (
    bytes.readUInt32LE(body) === 32 &&
    bytes.readUInt32LE(body + 4) === 0 &&
    bytes.readBigUInt64LE(body + 8) === 24n &&
    bytes.readUInt32LE(text) === 16 &&
    bytes.readUInt32LE(text + 4) === 0 &&
    bytes.readBigUInt64LE(text + 8) === 8n &&
    bytes.readUInt32LE(at - 8) === 8 + length
  )
}

export function readBrowserPageStateFormData(
  pageState: string | undefined
): BrowserPageStateFormData {
  if (!pageState) {
    return 'unknown'
  }
  const bytes = Buffer.from(pageState, 'base64')
  if (bytes.length < HEADER_BYTES || bytes.readUInt32LE(0) !== bytes.length - 4) {
    return 'unknown'
  }
  const version = bytes.readInt32LE(4)
  if (version < 26 || version > 40) {
    return 'unknown'
  }
  for (const { type, prefix } of FORM_CONTENT_TYPES) {
    for (
      let at = bytes.indexOf(type, HEADER_BYTES + BODY_PREFIX_BYTES);
      at !== -1;
      at = bytes.indexOf(type, at + 2)
    ) {
      const length = bytes.readUInt32LE(at - 4) * 2
      if (
        (prefix ? length >= type.length && at + length <= bytes.length : length === type.length) &&
        isBodyContentTypeField(bytes, at, length)
      ) {
        return 'form-data'
      }
    }
  }
  return 'none'
}

export function readBrowserGuestCurrentFormData(
  guest: Electron.WebContents
): BrowserPageStateFormData {
  try {
    const history = guest.navigationHistory
    return readBrowserPageStateFormData(
      history.getEntryAtIndex(history.getActiveIndex())?.pageState
    )
  } catch {
    // Electron can invalidate a guest's history before teardown events run.
    return 'unknown'
  }
}
