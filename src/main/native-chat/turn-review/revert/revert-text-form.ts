// A file's text as a revert merges it: what counts as text, and matching one side's byte order
// mark and line endings to the text being changed.

import { isUtf8 } from 'node:buffer'

const BOM = '\uFEFF'

/** Null for binary content and for anything UTF-8 cannot write back byte for byte. */
export function decodeRevertText(bytes: Buffer): string | null {
  return bytes.includes(0) || !isUtf8(bytes) ? null : bytes.toString('utf8')
}

export function withoutByteOrderMark(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text
}

type LineEnding = 'crlf' | 'lf' | 'mixed' | 'none'

function lineEnding(text: string): LineEnding {
  const total = text.split('\n').length - 1
  const crlf = text.split('\r\n').length - 1
  if (total === 0) {
    return 'none'
  }
  return crlf === total ? 'crlf' : crlf === 0 ? 'lf' : 'mixed'
}

/**
 * `base` and `theirs` rewritten to `ours`'s byte order mark and line endings, so an editor's or a
 * checkout's form of a file does not read as a change to every line. A form the reverted change
 * itself altered is left as it is.
 */
export function inFormOf(
  ours: string,
  base: string,
  theirs: string
): { base: string; theirs: string } {
  let sides = [base, theirs]
  const from = lineEnding(base)
  const to = lineEnding(ours)
  const kept = lineEnding(theirs)
  if ((kept === from || kept === 'none') && from === 'lf' && to === 'crlf') {
    sides = sides.map((text) => text.replaceAll('\n', '\r\n'))
  } else if ((kept === from || kept === 'none') && from === 'crlf' && to === 'lf') {
    sides = sides.map((text) => text.replaceAll('\r\n', '\n'))
  }
  const marked = ours.startsWith(BOM)
  if (base.startsWith(BOM) === theirs.startsWith(BOM) && base.startsWith(BOM) !== marked) {
    sides = sides.map((text) => (marked ? `${BOM}${text}` : withoutByteOrderMark(text)))
  }
  return { base: sides[0]!, theirs: sides[1]! }
}
