import { createHash } from 'node:crypto'
import { SOURCE_SNAPSHOT_LIMITS } from '../../shared/plugins/source-snapshots'

const NEWLINE = 0x0a

export type SourceTextRange = {
  text: string
  bytes: number
  cursor: string | null
  startLine: number
  endLine: number
}

function newlinesBefore(bytes: Buffer, end: number): number {
  let count = 0
  for (
    let at = bytes.indexOf(NEWLINE);
    at !== -1 && at < end;
    at = bytes.indexOf(NEWLINE, at + 1)
  ) {
    count += 1
  }
  return count
}

/** Counts lines the way an editor numbers them, without an extra one after a final newline. */
export function sourceLineCount(bytes: Buffer): number {
  return newlinesBefore(bytes, Math.max(0, bytes.length - 1)) + 1
}

function lineOffset(bytes: Buffer, line: number): number {
  let offset = 0
  for (let current = 1; current < line; current += 1) {
    const newline = bytes.indexOf(NEWLINE, offset)
    if (newline === -1) {
      return bytes.length
    }
    offset = newline + 1
  }
  return offset
}

function splitsCharacter(bytes: Buffer, offset: number): boolean {
  return offset < bytes.length && (bytes[offset]! & 0xc0) === 0x80
}

function requestedSpan(
  bytes: Buffer,
  contentDigest: string,
  range: { startLine?: number; endLine?: number; cursor?: string }
): { start: number; end: number } | null {
  if (range.cursor === undefined) {
    if ((range.startLine ?? 1) > sourceLineCount(bytes)) {
      return null
    }
    return {
      start: lineOffset(bytes, range.startLine ?? 1),
      end: range.endLine === undefined ? bytes.length : lineOffset(bytes, range.endLine + 1)
    }
  }
  const [start, end, digest] = range.cursor.split('.')
  const span = { start: Number(start), end: Number(end) }
  return contentDigest.startsWith(digest!) &&
    span.start < span.end &&
    span.end <= bytes.length &&
    !splitsCharacter(bytes, span.start) &&
    !splitsCharacter(bytes, span.end)
    ? span
    : null
}

/** One page of whole characters from a file, or null when it has no such range. */
export function sourceTextRange(
  bytes: Buffer,
  contentDigest: string,
  range: { startLine?: number; endLine?: number; cursor?: string }
): SourceTextRange | null {
  const span = requestedSpan(bytes, contentDigest, range)
  if (!span) {
    return null
  }
  let end = Math.min(span.end, span.start + SOURCE_SNAPSHOT_LIMITS.rangeBytes)
  while (splitsCharacter(bytes, end)) {
    end -= 1
  }
  const startLine = newlinesBefore(bytes, span.start) + 1
  return {
    text: bytes.toString('utf8', span.start, end),
    bytes: end - span.start,
    cursor: end < span.end ? `${end}.${span.end}.${contentDigest.slice(0, 16)}` : null,
    startLine,
    endLine: Math.max(startLine, newlinesBefore(bytes, end - 1) + 1)
  }
}

/** Identifies some whole lines by their bytes, or null when the file ends before them. */
export function sourceLines(
  bytes: Buffer,
  range: { start: number; end: number }
): { start: number; end: number; digest: string } | null {
  const count = sourceLineCount(bytes)
  if (range.start > count) {
    return null
  }
  const end = Math.min(range.end, count)
  const text = bytes.subarray(lineOffset(bytes, range.start), lineOffset(bytes, end + 1))
  // The last line of a file reads the same with or without a final newline.
  const whole = text.at(-1) === NEWLINE ? text.subarray(0, -1) : text
  return { start: range.start, end, digest: createHash('sha256').update(whole).digest('hex') }
}
