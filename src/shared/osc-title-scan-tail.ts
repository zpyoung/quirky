import { ownRetainedString } from './own-retained-string'

const OSC_TITLE_SCAN_TAIL_LIMIT = 4096
const OSC_TITLE_PREFIX_LENGTH = 4
const OSC_TITLE_CODES = new Set(['0', '1', '2'])
// oxlint-disable-next-line no-control-regex -- BEL, CAN, SUB and ST are the bytes that end or cancel an OSC title
const OSC_TITLE_END_OR_CANCEL = /[\x07\x18\x1a]|\x1b\\/

export function extractOscTitleScanTail(input: string): string {
  const lastOsc = input.lastIndexOf('\x1b]')
  if (lastOsc !== -1) {
    const suffix = input.slice(lastOsc)
    if (!OSC_TITLE_END_OR_CANCEL.test(suffix)) {
      // Own the tail so it stops pinning the consumed chunk it was sliced from.
      return ownRetainedString(extractIncompleteTitleOscTail(suffix))
    }
  }
  return input.endsWith('\x1b') ? '\x1b' : ''
}

// Bounded variant for title-only carries: an open title holds no ESC, so search back only to the
// last ESC within the cap; titles longer than the cap are dropped.
export function extractOpenOscTitleTail(input: string): string {
  const window =
    input.length > OSC_TITLE_SCAN_TAIL_LIMIT ? input.slice(-OSC_TITLE_SCAN_TAIL_LIMIT) : input
  const endsWithEsc = window.endsWith('\x1b')
  const start = window.lastIndexOf('\x1b', endsWithEsc ? window.length - 2 : window.length - 1)
  if (start === -1) {
    return endsWithEsc ? '\x1b' : ''
  }
  return extractOscTitleScanTail(window.slice(start))
}

function extractIncompleteTitleOscTail(suffix: string): string {
  const parameterEnd = suffix.indexOf(';', 2)
  if (parameterEnd === -1) {
    const partialParameter = suffix.slice(2)
    return ['', '0', '1', '2'].includes(partialParameter) ? trimOscTitleScanTail(suffix) : ''
  }
  const parameter = suffix.slice(2, parameterEnd)
  return OSC_TITLE_CODES.has(parameter) ? trimOscTitleScanTail(suffix) : ''
}

function trimOscTitleScanTail(value: string): string {
  if (value.length <= OSC_TITLE_SCAN_TAIL_LIMIT) {
    return value
  }
  // Preserve the OSC introducer while keeping the newest payload bytes, so
  // bounded tails can still reconstruct a split title terminator.
  const prefix = value.slice(0, Math.min(OSC_TITLE_PREFIX_LENGTH, value.length))
  const suffixBudget = Math.max(0, OSC_TITLE_SCAN_TAIL_LIMIT - prefix.length)
  return `${prefix}${value.slice(-suffixBudget)}`
}
