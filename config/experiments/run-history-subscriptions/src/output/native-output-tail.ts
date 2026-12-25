import { RecentPtyOutputBuffer } from '../../../../../src/main/runtime/recent-pty-output-buffer'
import { stripAnsiEscapeSequences } from '../../../../../src/shared/ansi-escape-sequences'
import { TAIL_LIMITS, type OutputTail } from './output-tail.ts'

const NEWLINE = 0x0a

function countNewlines(text: string): number {
  let count = 0
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    count += 1
  }
  return count
}

function windowStart(bytes: Buffer): number {
  // A trailing newline ends the last line instead of starting another.
  let newline = bytes.lastIndexOf(NEWLINE, -2)
  for (let line = 1; line < TAIL_LIMITS.maxLines && newline > 0; line += 1) {
    newline = bytes.lastIndexOf(NEWLINE, newline - 1)
  }
  const lineStart = newline + 1
  if (bytes.length - lineStart <= TAIL_LIMITS.maxBytes) {
    return lineStart
  }
  let start = bytes.length - TAIL_LIMITS.maxBytes
  const nextLine = bytes.indexOf(NEWLINE, start - 1) + 1
  if (nextLine > 0 && nextLine < bytes.length) {
    return nextLine
  }
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) {
    start += 1
  }
  return start
}

export function nativeOutputTail(): OutputTail {
  // One more than the window, so a line that starts exactly on its edge is recognised.
  const recent = new RecentPtyOutputBuffer({ limit: TAIL_LIMITS.maxBytes + 1 })
  let totalBytes = 0
  let newlines = 0
  let terminated = true
  return {
    push(chunk) {
      recent.append(chunk)
      totalBytes += Buffer.byteLength(chunk)
      newlines += countNewlines(chunk)
      terminated = chunk.endsWith('\n')
    },
    snapshot() {
      const retained = Buffer.from(recent.read())
      const kept = retained.subarray(windowStart(retained))
      const text = kept.toString()
      const unterminated = terminated ? 0 : 1
      return {
        text: stripAnsiEscapeSequences(text),
        droppedBytes: totalBytes - kept.length,
        droppedLines: newlines + unterminated - (countNewlines(text) + unterminated)
      }
    }
  }
}
